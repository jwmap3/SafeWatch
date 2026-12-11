'use strict';
// The review before a Superclean's copy is written, as on the phone (core/.../Review.kt): what was found becomes a
// list of edits (a stretch of the original to blur, cut or mute, and what it is), which the viewer checks, moves,
// changes, deletes or adds to; the edits as they are left become the plan the copy is written from.

const P = require('./cleanplan');

const SHORTEST_MS = 200;

/** The stretches of the original a plan leaves out. */
function cuts(plan) {
  const out = [];
  let at = 0;
  for (const k of plan.keep) { if (k[0] > at) out.push([at, k[0]]); at = k[1]; }
  if (at < plan.durationMs) out.push([at, plan.durationMs]);
  return out;
}

/** The edits for a first look: each stretch the plan would blur, cut or mute, named by what was found in it. */
function edits(plan, found) {
  const out = [];
  let id = 1;
  const scenesIn = (r) => found.filter((f) => f.kind === 'SCENE' && f.start < r[1] && f.end > r[0]);
  const uniq = (list) => [...new Set(list.filter((x) => x))];
  const named = (r, act) => {
    const scenes = scenesIn(r);
    return { id: id++, start: r[0], end: r[1], act, what: uniq(scenes.map((s) => s.what)).slice(0, 2).join(' and ') || 'A scene',
      detail: uniq(scenes.map((s) => s.detail)).slice(0, 2).join('; '), source: uniq(scenes.map((s) => s.source)).join(' and '), checked: false };
  };
  for (const r of cuts(plan)) out.push(named(r, 'CUT'));
  for (const r of plan.blur) out.push(named(r, 'BLUR'));
  for (const r of plan.mute) {
    const words = found.filter((f) => f.kind !== 'SCENE' && f.start < r[1] && f.end > r[0]);
    const first = words[0];
    const what = !first ? 'A word' : first.kind === 'LINE' ? 'A line'
      : [...new Map(words.filter((w) => w.kind === 'WORD').map((w) => [w.what.toLowerCase(), w.what])).values()].slice(0, 3).join(', ');
    out.push({ id: id++, start: r[0], end: r[1], act: 'MUTE', what: what || 'A word', detail: first ? first.detail || '' : '',
      source: uniq(words.map((w) => w.source)).join(' and '), checked: false });
  }
  const order = { BLUR: 0, CUT: 1, MUTE: 2 };
  return out.sort((a, b) => a.start - b.start || order[a.act] - order[b.act]);
}

/** The plan for the finished copy, from the edits as the viewer left them. */
function plan(durationMs, list) {
  return P.fromRanges(durationMs, list.filter((e) => e.act === 'CUT').map((e) => [e.start, e.end]),
    list.filter((e) => e.act === 'MUTE').map((e) => [e.start, e.end]), list.filter((e) => e.act === 'BLUR').map((e) => [e.start, e.end]));
}

/** The list a viewer reads before watching the finished copy. */
function removed(p, list) {
  return P.removedList(p, list.map((e) => ({ start: e.start, end: e.end, kind: e.act !== 'MUTE' ? 'SCENE' : e.what === 'A line' ? 'LINE' : 'WORD',
    what: e.what, detail: e.detail, source: e.source })));
}

const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
function moveStart(e, to) { return { ...e, start: clamp(to, 0, e.end - SHORTEST_MS) }; }
function moveEnd(e, to, durationMs) { return { ...e, end: clamp(to, e.start + SHORTEST_MS, durationMs) }; }
function shift(e, by, durationMs) { const b = clamp(by, -e.start, durationMs - e.end); return { ...e, start: e.start + b, end: e.end + b }; }

function added(list, at, durationMs, act, length) {
  const start = clamp(at, 0, Math.max(0, durationMs - SHORTEST_MS));
  return { id: list.reduce((m, e) => Math.max(m, e.id), 0) + 1, start, end: Math.min(durationMs, start + (length || 3000)), act: act || 'BLUR',
    what: 'Added by you', detail: '', source: 'you', checked: true };
}

const WORD = { BLUR: 'Blurred', CUT: 'Cut', MUTE: 'Muted' };

module.exports = { SHORTEST_MS, cuts, edits, plan, removed, moveStart, moveEnd, shift, added, WORD };
