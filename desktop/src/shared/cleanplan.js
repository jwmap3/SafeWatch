'use strict';
// How to make a clean copy, as in the phone app (core/.../CleanPlan.kt, Removals.kt and Ranges.fromSamples): which
// parts to keep (skipped scenes are cut out), and within them which stretches play silent and which are blurred.
// Then the list a viewer reads of what the copy left out. All times are milliseconds of the original video.

const LEVELS = { OFF: Infinity, LOW: 3, MEDIUM: 2, HIGH: 1 };
const SHORTEST_PIECE_MS = 300;

/** Whether a tag is acted on with these settings, and what it does. */
function active(tags, settings) {
  return tags.filter((t) => {
    if (!(t.end > t.start)) return false;
    const strict = t.category === 'LANGUAGE' ? settings.language : t.category === 'NUDITY' ? settings.nudity : 'HIGH';
    return t.level >= LEVELS[strict || 'HIGH'];
  }).map((t) => {
    // Nudity that was found (not marked by hand) follows the "hide or skip" setting; a Superclean's scenes keep what was chosen.
    if (t.category === 'NUDITY' && (t.source === 'scan' || t.source === 'claude')) {
      return { ...t, action: settings.nudityAction === 'SKIP' ? 'SKIP' : 'BLUR' };
    }
    return t;
  });
}

function join(ranges) {
  const out = [];
  for (const r of ranges.slice().sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push([r[0], r[1]]);
  }
  return out;
}

function without(ranges, cuts) {
  let out = ranges;
  for (const c of cuts) {
    out = out.flatMap((r) => {
      if (c[1] <= r[0] || c[0] >= r[1]) return [r];
      const parts = [];
      if (c[0] > r[0]) parts.push([r[0], c[0]]);
      if (c[1] < r[1]) parts.push([c[1], r[1]]);
      return parts;
    });
  }
  return out;
}

/** { durationMs, keep, mute, blur } for a video [durationMs] long. */
function plan(durationMs, tags, settings) {
  const on = active(tags, settings);
  const ranges = (action) => on.filter((t) => t.action === action).map((t) => [t.start, t.end]);
  return fromRanges(durationMs, ranges('SKIP'), ranges('MUTE'), ranges('BLUR'));
}

/** A plan from stretches of the original to cut, mute and blur, as the review leaves them. */
function fromRanges(durationMs, cut, mute, blur) {
  const tidy = (list) => join(list.map((r) => [Math.min(Math.max(r[0], 0), durationMs), Math.min(Math.max(r[1], 0), durationMs)]).filter((r) => r[1] > r[0]));
  const skip = tidy(cut);
  const keep = [];
  let at = 0;
  for (const s of skip) {
    if (s[0] - at >= SHORTEST_PIECE_MS) keep.push([at, s[0]]);
    at = Math.max(at, s[1]);
  }
  if (durationMs - at >= SHORTEST_PIECE_MS || !keep.length) keep.push([at, durationMs]);
  return { durationMs, keep, mute: without(tidy(mute), skip), blur: without(tidy(blur), skip) };
}

function cutMs(p) { return p.durationMs - p.keep.reduce((n, r) => n + r[1] - r[0], 0); }

/** A line for the viewer saying what was done. */
function summary(p) {
  const parts = [];
  if (p.mute.length) parts.push(p.mute.length + ' ' + (p.mute.length === 1 ? 'word' : 'words') + ' muted');
  if (p.blur.length) parts.push(p.blur.length + ' ' + (p.blur.length === 1 ? 'scene' : 'scenes') + ' blurred');
  const cut = cutMs(p);
  if (cut > 0) {
    const first = p.keep[0];
    const last = p.keep[p.keep.length - 1];
    const cuts = Math.max(1, p.keep.length - 1 + (first && first[0] > 0 ? 1 : 0) + (last && last[1] < p.durationMs ? 1 : 0));
    parts.push(cuts + ' ' + (cuts === 1 ? 'scene' : 'scenes') + ' cut (' + Math.round(cut / 1000) + ' s)');
  }
  return parts.length ? parts.join(', ') : 'Nothing needed filtering';
}

/**
 * Turns the detector's samples ([time, level], 0 for nothing) into tags. Each level gets its own stretches, so a long
 * stretch of underwear with one bare moment in it is, at a strictness that hides only bare skin, hidden only there.
 */
function fromSamples(samples, stepMs) {
  const sorted = samples.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (let level = 1; level <= 3; level++) {
    let start = -1;
    let end = -1;
    const flush = () => { if (start >= 0) out.push({ start: Math.max(0, start - stepMs), end: end + stepMs, category: 'NUDITY', action: 'BLUR', level, source: 'scan' }); start = -1; };
    for (const [t, found] of sorted) {
      if (found < level) continue;
      if (start >= 0 && t - end > 2 * stepMs) flush();
      if (start < 0) start = t;
      end = t;
    }
    flush();
  }
  return out.filter((t) => !out.some((o) => o.level > t.level && o.start <= t.start && o.end >= t.end))
    .sort((a, b) => a.start - b.start || b.level - a.level);
}

// ---- What was taken out ----

function copyTime(p, original) { return p.keep.reduce((n, r) => n + Math.max(0, Math.min(r[1], original) - r[0]), 0); }

function gapAround(p, ms) {
  if (p.keep.some((r) => ms >= r[0] && ms < r[1])) return null;
  const before = p.keep.filter((r) => r[1] <= ms).pop();
  const after = p.keep.find((r) => r[0] > ms);
  return [before ? before[1] : 0, after ? after[0] : p.durationMs];
}

/** One entry per scene and per word that the copy really leaves out, on the copy's own timeline. */
function removedList(p, found) {
  const items = [];
  const overlaps = (range, r) => range[0] < r.end && range[1] > r.start;
  const place = (r, done, from, length) => ({ at: copyTime(p, from), orig: from, kind: r.kind, what: r.what, detail: r.detail || '',
    done, len: length, src: r.source || '' });
  for (const r of found.slice().sort((a, b) => a.start - b.start)) {
    const mid = (r.start + r.end) / 2;
    const cut = gapAround(p, mid);
    let item = null;
    if (cut) item = place(r, 'CUT', cut[0], cut[1] - cut[0]);
    else if (r.kind === 'SCENE') { const b = p.blur.find((x) => overlaps(x, r)); if (b) item = place(r, 'BLURRED', Math.max(b[0], r.start), b[1] - b[0]); }
    else { const m = p.mute.find((x) => overlaps(x, r)); if (m) item = place(r, 'MUTED', Math.max(m[0], r.start), m[1] - m[0]); }
    if (item) items.push(item);
  }
  // Neighbours that are the same thing become one entry.
  const out = [];
  for (const item of items.sort((a, b) => a.orig - b.orig)) {
    let i = -1;
    for (let k = out.length - 1; k >= 0; k--) if (out[k].kind === item.kind && out[k].done === item.done) { i = k; break; }
    const last = out[i];
    const same = last && (item.kind === 'SCENE'
      ? last.what === item.what && (item.orig <= last.orig + last.len + 1500 || (item.done === 'CUT' && item.orig === last.orig))
      : last.what.toLowerCase() === item.what.toLowerCase() && item.orig - last.orig < 2500);
    if (same) {
      const notes = [...new Set([last.detail, item.detail].filter((d) => d))];
      out[i] = { ...last, len: Math.max(last.len, item.orig + item.len - last.orig),
        detail: item.kind === 'SCENE' ? notes.slice(0, 2).join('; ') : (last.detail || item.detail),
        src: [...new Set([last.src, item.src].filter((s) => s))].join(' and ') };
    } else out.push(item);
  }
  return out.sort((a, b) => a.at - b.at);
}

function removedCount(items) {
  const cut = items.filter((i) => i.kind === 'SCENE' && i.done === 'CUT').length;
  const blurred = items.filter((i) => i.done === 'BLURRED').length;
  const words = items.filter((i) => i.kind !== 'SCENE' && i.done === 'MUTED').length;
  const parts = [];
  if (cut) parts.push(cut + ' ' + (cut === 1 ? 'scene' : 'scenes') + ' cut');
  if (blurred) parts.push(blurred + ' blurred');
  if (words) parts.push(words + ' ' + (words === 1 ? 'word' : 'words') + ' muted');
  return parts.length ? parts.join(' · ') : 'Nothing was taken out';
}

module.exports = { plan, fromRanges, summary, fromSamples, removedList, removedCount, copyTime, join, cutMs };
