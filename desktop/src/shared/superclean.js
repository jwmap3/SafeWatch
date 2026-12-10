'use strict';
// Superclean, as in the phone app (core/.../Superclean.kt): what a family can have Claude take out of a video, what
// Claude is asked, and how its answers become scenes to blur or cut and words to mute. Kept in step with the phone,
// so a Superclean on the computer takes out exactly what one on the phone would.

const GROUPS = ['Language', 'Sex', 'Nudity', 'Kissing', 'Immodesty', 'Violence', 'Alcohol & drugs', 'Other'];

function C(id, group, name, detail, o) {
  o = o || {};
  return { id, group, name, detail, pictures: !!o.pictures, words: !!o.words, talk: !!o.talk, onByDefault: !!o.on };
}

const CHOICES = [
  C('profanity', 'Language', 'Profanity', 'Curse words and their variants', { words: 1, on: 1 }),
  C('blasphemy', 'Language', "God's name in vain", "God's or Jesus' name used as a curse or exclamation; never sincere prayer or worship", { words: 1, on: 1 }),
  C('slurs', 'Language', 'Slurs and bigoted words', 'Racist, sexist and other demeaning names for people', { words: 1, on: 1 }),
  C('sexual_talk', 'Language', 'Sexual references', 'Sex jokes, innuendo, crude talk about bodies or sex', { words: 1, talk: 1 }),
  C('crude', 'Language', 'Crude and potty talk', 'Toilet words and gross-out talk', { words: 1 }),
  C('childish', 'Language', 'Childish language', 'Words you would not want a three-year-old to repeat: stupid, idiot, shut up, butt', { words: 1 }),
  C('written', 'Language', 'Profanity written on screen', 'Swear words on signs, phones, graffiti or titles', { pictures: 1 }),
  C('suggestive', 'Sex', 'Sexually suggestive moments', 'Sexual undertones, lustful staring, suggestive dancing', { pictures: 1 }),
  C('implied_sex', 'Sex', 'Implied sex', 'Sex just out of sight, the moments before and after, kissing with undressing', { pictures: 1 }),
  C('sex', 'Sex', 'Sex scenes', 'Sex shown on screen, with or without nudity', { pictures: 1, on: 1 }),
  C('assault', 'Sex', 'Sexual assault', 'Rape, attempted rape or molestation, shown or described', { pictures: 1, talk: 1 }),
  C('nudity', 'Nudity', 'Nudity', 'Bare breasts, bare buttocks or genitals. Not cleavage, low-cut or tight tops, swimwear or underwear', { pictures: 1, on: 1 }),
  C('implied_nudity', 'Nudity', 'Implied nudity', 'No clothes on, with the private parts out of sight', { pictures: 1 }),
  C('art_nudity', 'Nudity', 'Nude statues and paintings', 'Art that shows nudity', { pictures: 1 }),
  C('kissing', 'Kissing', 'Kissing', 'Kisses on the lips, for any couple', { pictures: 1 }),
  C('passionate', 'Kissing', 'Passionate kissing', 'Making out, French kissing, sensual kissing, for any couple', { pictures: 1 }),
  C('immodesty', 'Immodesty', 'Revealing clothing', 'Cleavage, lingerie and underwear, bikinis, very short or tight clothing, close-ups of chests or behinds', { pictures: 1 }),
  C('violence_talk', 'Violence', 'Violent descriptions and threats', 'Graphic talk of violence or killing, and threats', { talk: 1 }),
  C('violence', 'Violence', 'Fighting and violence', 'Punching, shooting and stabbing without blood', { pictures: 1 }),
  C('graphic_violence', 'Violence', 'Bloody violence', 'Wounds and blood shown as people are hurt in fights, shootings and stabbings', { pictures: 1 }),
  C('gore', 'Violence', 'Severe gore, as it happens', 'Only the moment itself: a gunshot or blade into the head or neck, a throat cut open, a limb or head cut off, a body torn open, impalement. Not fighting, and not blood or bodies afterwards', { pictures: 1, on: 1 }),
  C('disturbing', 'Violence', 'Disturbing images', 'Gruesome injuries, corpses, mass graves, the death of a child', { pictures: 1 }),
  C('animal_harm', 'Violence', 'Animals being hurt', 'Animals hurt or killed', { pictures: 1 }),
  C('drinking', 'Alcohol & drugs', 'Drinking', 'Alcohol being drunk', { pictures: 1 }),
  C('smoking', 'Alcohol & drugs', 'Smoking and vaping', 'Cigarettes, cigars and vapes', { pictures: 1 }),
  C('drugs', 'Alcohol & drugs', 'Drug use', 'Illegal drugs, or medicine misused, being taken', { pictures: 1 }),
  C('drug_talk', 'Alcohol & drugs', 'Talk about drugs and drinking', 'Talk that dwells on or makes light of drugs or getting drunk', { talk: 1 }),
  C('gestures', 'Other', 'Vulgar gestures', 'The middle finger, crotch-grabbing, mimed sex acts', { pictures: 1 }),
  C('self_harm', 'Other', 'Self-harm and suicide', 'Shown, or talked about in detail', { pictures: 1, talk: 1 }),
  C('scary', 'Other', 'Frightening scenes', 'Jump scares, monsters and intense peril that could frighten young children', { pictures: 1 }),
  C('bodily', 'Other', 'Bodily functions', 'Vomiting, passing gas, toilet humour', { pictures: 1 }),
  C('medical', 'Other', 'Graphic medical scenes', 'Surgery, needles going in, blood in a hospital', { pictures: 1 }),
  C('death', 'Other', 'Death and dying', 'Distressing deaths, even without violence', { pictures: 1 }),
  C('credits', 'Other', 'Credits and recaps', "Opening and closing credits, and 'previously on' recaps", { pictures: 1 }),
];

const byId = new Map(CHOICES.map((c) => [c.id, c]));
function choice(id) { return byId.get(id) || null; }

const DEFAULT = CHOICES.filter((c) => c.onByDefault).map((c) => c.id);

const PRESETS = [
  ['Young children', CHOICES.map((c) => c.id).filter((id) => id !== 'credits' && id !== 'art_nudity')],
  ['Family', [...DEFAULT, 'sexual_talk', 'written', 'suggestive', 'implied_sex', 'assault', 'implied_nudity', 'passionate', 'immodesty',
    'graphic_violence', 'disturbing', 'drugs', 'gestures', 'self_harm']],
  ['Only the worst', DEFAULT.slice()],
];

const LANGUAGE = CHOICES.filter((c) => c.group === 'Language' && !c.pictures);

/** What a family asked a Superclean to take out of one title: { remove: [ids], guide: ["Section: moment"], cut }. */
function wishes(remove, guide, cut) { return { remove: [...new Set(remove || DEFAULT)], guide: guide || [], cut: !!cut }; }

function pictureChoices(w) { return CHOICES.filter((c) => c.pictures && w.remove.includes(c.id)); }
function wordChoices(w) { return CHOICES.filter((c) => (c.words || c.talk) && w.remove.includes(c.id)); }

// ---- The IMDb Parents Guide, looked up by Claude ----

const GUIDE_TOOLS = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 },
  { type: 'web_fetch_20250910', name: 'web_fetch', max_uses: 3, max_content_tokens: 30000 }];
const SEARCH_TOOLS = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }];

function guideSystem() {
  return "You help a parent decide what to take out of a film or TV episode before their children watch it. Find the title's " +
    'Parents Guide on IMDb (imdb.com/title/.../parentalguide) with your web tools and read it. If IMDb cannot be read, use ' +
    'another parents\' guide such as Kids-In-Mind or Common Sense Media, and say so in the source field. For an episode, use ' +
    "the episode's guide if there is one, otherwise the series'. Keep every item short (under 25 words), plain and factual, " +
    'with no spoilers beyond what is needed, and say roughly when it happens if the guide says so.';
}

function guideAsk(title, page) {
  return 'The title, as the streaming page names it: "' + title + '"' + (page ? '\nThe page it is playing on: ' + page : '') +
    '\n\nAnswer with JSON only, no other text, in this form:\n' +
    '{"title":"...","year":"...","source":"IMDb","sections":[{"name":"Sex & Nudity","severity":"Moderate","items":["..."]}]}\n' +
    'Use these sections, in this order: Sex & Nudity; Violence & Gore; Profanity; Alcohol, Drugs & Smoking; Frightening & ' +
    'Intense Scenes. severity is None, Mild, Moderate or Severe. List each moment the guide describes as its own ' +
    'item, so the parent can pick exactly which ones to take out; at most 25 items a section. If you cannot find the title, ' +
    'answer {"title":"","sections":[]}.';
}

function readGuide(answer) {
  const o = jsonIn(answer, 'sections');
  if (!o) return { title: '', year: '', sections: [] };
  const sections = (Array.isArray(o.sections) ? o.sections : []).filter((s) => s && typeof s === 'object').map((s) => ({
    name: String(s.name || ''), severity: String(s.severity || ''),
    items: (Array.isArray(s.items) ? s.items : []).filter((i) => typeof i === 'string').map((i) => i.trim()).filter((i) => i),
  }));
  return { title: String(o.title || ''), year: String(o.year || ''), sections };
}

function guideIsEmpty(g) { return !g || g.sections.every((s) => !s.items.length); }

// ---- Looking at the pictures ----

const ACROSS = 3;
const DOWN = 3;

function pictureSystem(w, close) {
  const asked = [];
  const pics = pictureChoices(w);
  if (pics.length) asked.push('Report the frames that clearly show any of the following, which the parent chose to take out:\n' +
    pics.map((c) => '- ' + c.id + ': ' + c.name + '. ' + c.detail + '.').join('\n'));
  if (w.guide.length) asked.push("Also report, with what set to guide, the frames of these particular moments from the title's " +
    'Parents Guide, which the parent asked to have taken out. Report only the frames where the moment itself is on screen (for a ' +
    'killing or an injury, the blow, shot or cut and the wound as it happens), not the build-up or what comes after:\n' +
    w.guide.map((g) => '- ' + g).join('\n'));
  const chosen = new Set(w.remove);
  const leave = [];
  if (!chosen.has('violence')) leave.push('fighting, punches, and guns, swords or knives being used without a graphic wound on screen');
  if (!chosen.has('graphic_violence') && !chosen.has('disturbing')) leave.push('blood on people, clothes, walls or the floor, ' +
    'wounded or dead people lying still, and injuries seen after the fact');
  if (!chosen.has('immodesty')) leave.push('cleavage, low-cut, short or tight clothing, swimwear and underwear');
  if (!chosen.has('implied_nudity')) leave.push('people undressed with nothing private showing');
  if (!chosen.has('kissing') && !chosen.has('passionate')) leave.push('kissing and hugging');
  if (!chosen.has('scary')) leave.push('scary or tense moments with nothing graphic shown');
  const stretch = close ? 'You are shown sheets of frames from a few short stretches of the video, half a second apart ' +
    'within each stretch; each frame has its time printed in its top-left corner. A quick first look thought something ' +
    'the parent chose might be in these stretches. Look closely: report exactly the frames that show it, and leave out ' +
    'the frames before it starts and after it ends. If none really show it, report none.'
    : 'You are shown sheets of frames from the video, two seconds apart; each frame has its time printed in its top-left corner.';
  return 'You help a parent make a family-safe copy of a video they own. ' + stretch + '\n\n' + asked.join('\n\n') +
    (leave.length ? '\n\nThe parent wants everything else left in, so the film still makes sense. Do not report ' + leave.join('; ') +
      ', unless it is one of the particular moments listed above, and then only while that moment is on screen.' : '') +
    '\n\nFor nudity and sex, report any frame where it shows, however briefly. For violence and gore, report only the ' +
    'frames where it is actually happening on screen.';
}

function pictureAsk() {
  return 'Answer with JSON only, no other text, in this form: {"flagged":[{"time":"0:12:34","what":"nudity","severity":2,' +
    '"note":"couple undressing in a bedroom"}]}. what is one of the ids listed, or guide for a Parents Guide moment; ' +
    'severity is 1 (mild or brief), 2 (clear) or 3 (explicit or graphic); note says in a few plain, non-graphic words what ' +
    "the frame shows, for the parent's list of what was taken out. Use the times printed on the frames. If nothing needs " +
    'taking out, answer {"flagged":[]}.';
}

/** A moment Claude said to take out: { at (ms), what, severity, note }. */
function readFlags(answer) {
  const o = jsonIn(answer, 'flagged');
  if (!o || !Array.isArray(o.flagged)) return [];
  const out = [];
  for (const m of o.flagged) {
    if (!m || typeof m !== 'object' || m.time == null) continue;
    const at = time(String(m.time));
    if (at == null) continue;
    const what = String(m.what != null ? m.what : (m.kind != null ? m.kind : 'guide')).toLowerCase();
    let severity = parseInt(m.severity, 10);
    if (!Number.isFinite(severity)) severity = 2;
    out.push({ at, what, severity: Math.min(3, Math.max(1, severity)), note: String(m.note || '').trim().slice(0, 80) });
  }
  return out;
}

function wanted(f, w) { return !choice(f.what) || w.remove.includes(f.what); }

function nameOf(what) {
  const c = choice(what);
  if (c) return c.name;
  return what === 'guide' ? 'From the Parents Guide' : what.charAt(0).toUpperCase() + what.slice(1);
}

/** The first look's flags as scenes, as the phone did before its closer look; used when the closer look cannot run. */
function scenes(flags, stepMs, w) {
  const action = w.cut ? 'SKIP' : 'BLUR';
  return mergeTags(flags.filter((f) => wanted(f, w)).sort((a, b) => a.at - b.at)
    .map((f) => tag(Math.max(0, f.at - stepMs), f.at + stepMs + 500, 'SCENE', action, f.severity, 'claude')));
}

function removals(flags, stepMs, w) {
  return flags.filter((f) => wanted(f, w)).map((f) => ({ start: Math.max(0, f.at - stepMs), end: f.at + stepMs + 500, kind: 'SCENE',
    what: nameOf(f.what), detail: f.note, source: 'Claude' }));
}

// ---- The closer look ----

const CLOSE_ACROSS = 4;
const CLOSE_DOWN = 4;
const CLOSE_STEP_MS = 500;
const LONGEST_CLOSE_MS = 24000;
const CLOSE_EDGE_MS = 8000;
const CLOSE_PAD_MS = 500;

/** The places worth a closer look: each flagged moment of a chosen kind, from the frame before to the frame after, joined. */
function stretches(flags, stepMs, w) {
  const out = [];
  for (const f of flags.filter((x) => wanted(x, w)).sort((a, b) => a.at - b.at)) {
    const r = [Math.max(0, f.at - stepMs), f.at + stepMs];
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else out.push(r);
  }
  return out;
}

function closeTimes(stretch, durationMs) {
  const end = Math.min(stretch[1], Math.max(0, durationMs - 1));
  const every = (from, to) => { const t = []; for (let x = from; x <= to; x += CLOSE_STEP_MS) t.push(x); return t; };
  return end - stretch[0] <= LONGEST_CLOSE_MS ? every(stretch[0], end)
    : every(stretch[0], stretch[0] + CLOSE_EDGE_MS).concat(every(end - CLOSE_EDGE_MS, end));
}

function middle(stretch) {
  return stretch[1] - stretch[0] <= LONGEST_CLOSE_MS ? null : [stretch[0] + CLOSE_EDGE_MS, stretch[1] - CLOSE_EDGE_MS];
}

function closeScenes(flags, w, whole) {
  const action = w.cut ? 'SKIP' : 'BLUR';
  const out = flags.filter((f) => wanted(f, w))
    .map((f) => tag(Math.max(0, f.at - CLOSE_PAD_MS), f.at + CLOSE_PAD_MS, 'SCENE', action, f.severity, 'claude'))
    .concat((whole || []).map((r) => tag(r[0], r[1], 'SCENE', action, 3, 'claude')));
  return mergeTags(out.sort((a, b) => a.start - b.start));
}

function closeRemovals(flags, w) {
  return flags.filter((f) => wanted(f, w)).map((f) => ({ start: Math.max(0, f.at - CLOSE_PAD_MS), end: f.at + CLOSE_PAD_MS,
    kind: 'SCENE', what: nameOf(f.what), detail: f.note, source: 'Claude' }));
}

// ---- Reading the captions ----

function wordsSystem(w) {
  const asked = [];
  const chosen = wordChoices(w);
  const words = chosen.filter((c) => c.words);
  const talk = chosen.filter((c) => c.talk);
  if (words.length) asked.push('Find every word or short phrase of these kinds, to be muted on its own:\n' +
    words.map((c) => '- ' + c.id + ': ' + c.name + '. ' + c.detail + '.').join('\n') + '\nInclude words written to dodge a filter ' +
    '(misspelt, letters swapped for symbols, other languages). Copy each word exactly as it is written in the line.');
  if (talk.length) asked.push('Find every line that is this kind of talk, to be muted whole:\n' +
    talk.map((c) => '- ' + c.id + ': ' + c.name + '. ' + c.detail + '.').join('\n'));
  if (w.guide.length) asked.push("The parent also asked for these particular moments from the title's Parents Guide " +
    'to be taken out. Mute what belongs to them: just the words, when a moment is a word or phrase, or the whole lines, ' +
    'when it is something said:\n' + w.guide.map((g) => '- ' + g).join('\n'));
  return 'You help a parent make a family-safe copy of a video for their children. You are given the video\'s caption ' +
    'lines, numbered.\n\n' + asked.join('\n\n');
}

function wordsAsk(lines) {
  return lines.map((t, i) => (i + 1) + '. ' + t.replace(/\n/g, ' ')).join('\n') +
    '\n\nAnswer with JSON only, no other text, in this form: {"mute":[{"line":3,"words":["word"],"whole":false}]}. ' +
    'words lists what to mute on its own; whole is true to mute the whole line. If nothing needs muting, answer {"mute":[]}.';
}

function readMutes(answer) {
  const o = jsonIn(answer, 'mute');
  if (!o || !Array.isArray(o.mute)) return [];
  const out = [];
  for (const m of o.mute) {
    if (!m || typeof m !== 'object') continue;
    const line = parseInt(m.line, 10);
    if (!Number.isFinite(line)) continue;
    const words = (Array.isArray(m.words) ? m.words : []).filter((x) => typeof x === 'string').map((x) => x.trim()).filter((x) => x);
    out.push({ line, words, whole: m.whole === true || !words.length });
  }
  return out;
}

function wordRemovals(found) {
  const out = [];
  for (const [cue, mute] of found) {
    if (mute.whole) out.push({ start: cue.start, end: cue.end, kind: 'LINE', what: 'A line', detail: cue.text, source: 'Claude' });
    else for (const word of mute.words) out.push({ start: cue.start, end: cue.end, kind: 'WORD', what: word, detail: cue.text, source: 'Claude' });
  }
  return out;
}

// ---- Small helpers ----

function tag(start, end, category, action, level, source) { return { start, end, category, action, level, source }; }

/** Joins tags of the same kind and action that overlap (as Ranges.merge on the phone). */
function mergeTags(tags) {
  const out = [];
  const sorted = tags.slice().sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0) ||
    (a.action < b.action ? -1 : a.action > b.action ? 1 : 0) || a.start - b.start);
  for (const t of sorted) {
    const last = out[out.length - 1];
    if (last && last.category === t.category && last.action === t.action && t.start <= last.end) {
      last.end = Math.max(last.end, t.end);
      last.level = Math.max(last.level, t.level);
    } else out.push({ ...t });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** "1:02:03", "02:03" or "123.5" as milliseconds; null when it is not a time. */
function time(text) {
  const parts = text.trim().split(':');
  if (!parts.length || parts.length > 3) return null;
  let seconds = 0;
  for (const p of parts) {
    const v = p.trim();
    if (!/^\d+(\.\d+)?$/.test(v)) return null;
    seconds = seconds * 60 + parseFloat(v);
  }
  return Math.floor(seconds * 1000);
}

function label(ms, tenths) {
  const s = Math.floor(ms / 1000);
  const whole = Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  return tenths ? whole + '.' + Math.floor((ms % 1000) / 100) : whole;
}

/** The JSON object in a reply that has [key]. Claude may put words, a code block or remarks with braces around it. */
function jsonIn(answer, key) {
  const starts = [];
  const ends = [];
  for (let i = 0; i < answer.length && starts.length < 60; i++) if (answer[i] === '{') starts.push(i);
  for (let i = answer.length - 1; i >= 0 && ends.length < 60; i--) if (answer[i] === '}') ends.push(i);
  let first = null;
  let skipTo = -1;
  for (const start of starts) {
    if (start < skipTo) continue;
    for (const end of ends) {
      if (end <= start) break;
      let found = null;
      try { found = JSON.parse(answer.slice(start, end + 1)); } catch (e) { continue; }
      if (!found || typeof found !== 'object' || Array.isArray(found)) continue;
      if (!key || key in found) return found;
      if (!first) first = found;
      skipTo = end;
      break;
    }
  }
  return key ? null : first;
}

/** Frames two seconds apart, or three for videos over three hours. */
function stepFor(durationMs) { return durationMs > 3 * 3600000 ? 3000 : 2000; }

/** About what a Superclean costs, in US dollars, at Anthropic's published prices (as on the phone). */
function costEstimate(durationMs, model) {
  const sheets = Math.ceil(durationMs / stepFor(durationMs) / (ACROSS * DOWN));
  const calls = Math.ceil(sheets / 10);
  const hours = durationMs / 3600000;
  const read = sheets * 700 + calls * 1200 + hours * (18000 + 25 * 1300);
  const written = calls * 300 + hours * 2500;
  return /haiku/.test(model) ? read * 0.10 / 1e6 + written * 0.50 / 1e6 : read * 2.0 / 1e6 + written * 10.0 / 1e6;
}

function costText(durationMs, model) {
  const d = costEstimate(durationMs, model);
  return d < 0.10 ? 'a few cents' : 'about $' + d.toFixed(2);
}

module.exports = {
  GROUPS, CHOICES, DEFAULT, PRESETS, LANGUAGE, choice, wishes, pictureChoices, wordChoices,
  GUIDE_TOOLS, SEARCH_TOOLS, guideSystem, guideAsk, readGuide, guideIsEmpty,
  ACROSS, DOWN, pictureSystem, pictureAsk, readFlags, scenes, removals, nameOf,
  CLOSE_ACROSS, CLOSE_DOWN, CLOSE_STEP_MS, stretches, closeTimes, middle, closeScenes, closeRemovals,
  wordsSystem, wordsAsk, readMutes, wordRemovals, mergeTags, tag, time, label, jsonIn, stepFor, costEstimate, costText,
};
