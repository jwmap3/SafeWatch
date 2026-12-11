'use strict';
// Clean copies on the computer, as on the phone (app/.../tv/CleanCopy.kt and SupercleanRun.kt): the video is
// downloaded, its cursing found from the captions, its pictures checked for nudity by the computer and, in a
// Superclean, looked at by Claude for what the family picked, with a closer look at each find so only the moment itself
// is blurred. Then a new MP4 is written with the blurs, silences and cuts built in, so any player shows it clean.
// One copy is made at a time. Encrypted or live streams are never saved.

const fs = require('fs');
const path = require('path');
const F = require('../shared/filters');
const S = require('../shared/streams');
const SC = require('../shared/superclean');
const P = require('../shared/cleanplan');
const R = require('../shared/review');
const media = require('./media');
const claudeApi = require('./claude');
const { Downloader, Stopped, size, duration } = require('./downloader');

const SHEETS_PER_CALL = 10;
const CLOSE_SHEETS_PER_CALL = 6;
const LINES_PER_CALL = 250;
const CELL_W = 320;
const CELL_H = 180;

function count(n) { return Number(n).toLocaleString('en-US'); }

/**
 * [deps]: { dataDir, videosDir, transport, settings(), saveSettings(patch), detect(jpeg) → level, detector() → bool,
 * sheet(jpegs, labels, across, down) → jpeg, note(text), notify(title, body), changed(), cookies(url) → string,
 * fetch (for Claude) }.
 */
function create(deps) {
  const indexFile = path.join(deps.dataDir, 'copies.json');
  const makingFile = path.join(deps.dataDir, 'making.json');
  const partsRoot = path.join(deps.dataDir, 'download-parts');
  const workDir = path.join(deps.dataDir, 'clean-work');
  const draftsDir = path.join(deps.dataDir, 'drafts');
  const folder = () => { fs.mkdirSync(deps.videosDir, { recursive: true }); return deps.videosDir; };

  let job = null;     // { title, step, percent, detail, movedAt, startedAt, source }
  let failure = null; // { title, why, source }
  let cancelled = false;

  function load() { try { return JSON.parse(fs.readFileSync(indexFile, 'utf8')).filter((c) => fs.existsSync(c.file)); } catch (e) { return []; } }
  function store(list) {
    fs.mkdirSync(deps.dataDir, { recursive: true });
    fs.writeFileSync(indexFile + '.part', JSON.stringify(list, null, 1));
    fs.renameSync(indexFile + '.part', indexFile);
  }

  function state() {
    return {
      job: job && { title: job.title, step: job.step, percent: job.percent, detail: job.detail, movedAt: job.movedAt, startedAt: job.startedAt },
      failure,
      copies: load().sort((a, b) => b.madeAt - a.madeAt).map((c) => ({ id: c.id, title: c.title, file: c.file, cover: c.cover, summary: c.summary,
        madeAt: c.madeAt, durationMs: c.durationMs, sizeText: sizeOf(c.file), count: c.removed ? P.removedCount(c.removed) : '', superclean: !!(c.source && c.source.superclean) })),
      folder: deps.videosDir,
      drafts: drafts().map((d) => ({ id: d.id, title: d.title, createdAt: d.createdAt, durationMs: d.durationMs })),
    };
  }

  // ---- Supercleans waiting for the viewer's review before the copy is written ----

  function draftDir(id) { return path.join(draftsDir, String(id).replace(/[^0-9]/g, '')); }
  function readDraft(id) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(draftDir(id), 'draft.json'), 'utf8'));
      return fs.existsSync(d.video) ? d : null;
    } catch (e) { return null; }
  }
  function drafts() {
    let ids = [];
    try { ids = fs.readdirSync(draftsDir); } catch (e) { return []; }
    return ids.map(readDraft).filter((d) => d).sort((a, b) => b.createdAt - a.createdAt);
  }
  function draftEdits(id) { try { return JSON.parse(fs.readFileSync(path.join(draftDir(id), 'edits.json'), 'utf8')); } catch (e) { return []; } }
  function saveEdits(id, edits) {
    const file = path.join(draftDir(id), 'edits.json');
    if (!fs.existsSync(path.dirname(file))) return;
    fs.writeFileSync(file + '.part', JSON.stringify(edits));
    fs.renameSync(file + '.part', file);
  }

  /** Keeps the downloaded original and what to take out, ready for review. A video already on the computer stays where it is. */
  function makeDraft(source, input, info, notes, edits, downloaded) {
    const id = String(Date.now());
    const dir = draftDir(id);
    fs.mkdirSync(dir, { recursive: true });
    let video = input;
    if (downloaded) {
      video = path.join(dir, 'original.mp4');
      try { fs.renameSync(input, video); } catch (e) { fs.copyFileSync(input, video); fs.rmSync(input, { force: true }); }
    }
    fs.writeFileSync(path.join(dir, 'draft.json'), JSON.stringify({ id, title: source.title, durationMs: info.durationMs, audio: info.audio,
      video, owned: downloaded, source, notes, createdAt: Date.now() }));
    saveEdits(id, edits);
    return id;
  }

  function draft(id) { const d = readDraft(id); return d ? { ...d, edits: draftEdits(id) } : null; }

  function dropDraft(id) {
    const d = readDraft(id);
    if (!d) return;
    fs.rmSync(draftDir(id), { recursive: true, force: true });
    deps.changed();
  }

  /** Writes the clean copy of a reviewed Superclean as the viewer left it. Takes its turn like any other copy. */
  function finalize(id) {
    const d = readDraft(id);
    if (!d) throw new Error('This review is no longer on this computer.');
    if (job) throw new Error('One clean copy is made at a time. Wait for ' + job.title + ' to finish, then finalize this one.');
    cancelled = false;
    failure = null;
    job = { title: d.title, step: 'Writing the clean copy', percent: -1, detail: '', movedAt: Date.now(), startedAt: Date.now(), source: d.source };
    deps.changed();
    (async () => {
      shareFrom = 0; shareTo = 100; lastStep = '';
      const edits = draftEdits(id);
      const plan = R.plan(d.durationMs, edits);
      const made = await writeOut(d.video, d.audio, plan, R.removed(plan, edits), (d.notes || []).concat('reviewed by you'), d.source, true);
      fs.rmSync(draftDir(id), { recursive: true, force: true });
      return made;
    })().then((made) => {
      deps.note('finalized copy made: ' + made.summary);
      deps.notify('Clean copy ready', made.title + ': ' + made.summary);
    }, (e) => {
      if (e instanceof Stopped || e.stopped) return;
      failure = { title: d.title, why: (e.message || String(e)) + '. Your review is kept: open it and finalize again.', source: null };
      deps.notify('Clean copy not made', d.title + ': ' + e.message);
    }).finally(() => { job = null; deps.changed(); });
  }

  function sizeOf(file) { try { return size(fs.statSync(file).size); } catch (e) { return ''; } }

  // ---- Telling the screens how far it has got ----

  let shareFrom = 0, shareTo = 100, lastStep = '', stepStartedAt = 0, stepStartPercent = 0, toldAt = 0;
  function share(from, to) { shareFrom = from; shareTo = to; }
  function report(step, percent, detail) {
    if (!job) return;
    const now = Date.now();
    if (step !== lastStep) { lastStep = step; stepStartedAt = now; stepStartPercent = Math.max(0, percent); deps.note('copy: ' + step); }
    const shown = percent < 0 ? -1 : Math.round(shareFrom + (shareTo - shareFrom) * Math.min(100, Math.max(0, percent)) / 100);
    let text = detail || '';
    if (!text && percent > 0 && percent < 100 && now - stepStartedAt > 8000 && percent > stepStartPercent) {
      text = 'about ' + duration((now - stepStartedAt) * (100 - percent) / (percent - stepStartPercent)) + ' left';
    }
    if (shown !== job.percent || text !== job.detail || step !== job.step) job.movedAt = now;
    job.step = step; job.percent = shown; job.detail = text;
    if (now - toldAt > 400) { toldAt = now; deps.changed(); }
  }

  function check() { if (cancelled) throw new Stopped(); }

  // ---- Starting and stopping ----

  function start(source) {
    if (job) throw new Error('One clean copy is made at a time. Wait for ' + job.title + ' to finish, then start this one.');
    cancelled = false;
    failure = null;
    job = { title: source.title, step: 'Starting', percent: -1, detail: '', movedAt: Date.now(), startedAt: Date.now(), source };
    try { fs.writeFileSync(makingFile, JSON.stringify(source)); } catch (e) { /* only for telling about an interruption */ }
    deps.changed();
    make(source).then((made) => {
      deps.note('clean copy made: ' + made.summary);
      if (made.draft) deps.notify('Ready for your review', made.title + ': check what Superclean found, fix anything, then finalize.');
      else deps.notify('Clean copy ready', made.title + ': ' + made.summary);
    }, (e) => {
      if (e instanceof Stopped || e.stopped) { deps.note('clean copy stopped'); return; }
      const why = e.message || String(e);
      deps.note('clean copy not made: ' + why);
      failure = { title: source.title, why, source };
      deps.notify('Clean copy not made', source.title + ': ' + why);
    }).finally(() => {
      job = null;
      fs.rmSync(makingFile, { force: true });
      deps.changed();
    });
  }

  function stop() { if (job) cancelled = true; }

  function retry() { if (failure && failure.source) start(failure.source); }

  /** A copy that was being made when edenOS was closed: said once, with Try again. */
  function checkInterrupted() {
    let source = null;
    try { source = JSON.parse(fs.readFileSync(makingFile, 'utf8')); } catch (e) { return; }
    fs.rmSync(makingFile, { force: true });
    if (!source || !source.title) return;
    failure = { title: source.title, why: 'edenOS was closed while this was being made. Try again carries on from where the download got to.', source };
    deps.notify('Clean copy interrupted', source.title + ' was not finished. Open edenOS to try again.');
  }

  function remove(id) {
    const list = load();
    const c = list.find((x) => x.id === id);
    if (!c) return;
    for (const f of [c.file, c.cover]) if (f) fs.rmSync(f, { force: true });
    store(list.filter((x) => x.id !== id));
    deps.changed();
  }

  function removed(id) { const c = load().find((x) => x.id === id); return c ? c.removed || [] : []; }
  function find(id) { return load().find((x) => x.id === id) || null; }

  /** Copies older than the kept time are deleted to free up space. */
  function prune() {
    const days = deps.settings().keepCopiesDays;
    if (!days) return;
    const cutoff = Date.now() - days * 86400000;
    const list = load();
    const old = list.filter((c) => c.madeAt < cutoff);
    if (!old.length) return;
    for (const c of old) for (const f of [c.file, c.cover]) if (f) fs.rmSync(f, { force: true });
    store(list.filter((c) => c.madeAt >= cutoff));
  }

  // ---- Making one ----

  async function make(source) {
    fs.mkdirSync(workDir, { recursive: true });
    for (const f of fs.readdirSync(workDir)) fs.rmSync(path.join(workDir, f), { recursive: true, force: true });
    Downloader.clearOld(partsRoot);
    const s = deps.settings();
    const superclean = !!source.superclean && !!s.claudeKey;
    const wishes = source.superclean ? SC.wishes(source.superclean.remove, source.superclean.guide, source.superclean.cut) : null;
    shareFrom = 0; shareTo = 100; lastStep = '';

    share(0, superclean ? 25 : 35);
    const dl = new Downloader({ source, partsRoot, transport: deps.transport, cancelled: () => cancelled, report, note: deps.note });
    const input = await fetch(source, dl, path.join(workDir, 'original.mp4'));
    check();
    const info = await media.probe(input);
    if (!info.durationMs || !info.video) throw new Error('This file does not look like a video edenOS can read');
    const durationMs = info.durationMs;

    const tags = [];
    const notes = [];
    const found = [];

    // Cursing, from the captions.
    const cues = await readCues(source.captions || []);
    if (s.language !== 'OFF') {
      if (!cues.length) notes.push('no captions were found, so cursing could not be muted');
      else {
        const matcher = new F.ProfanityMatcher(s);
        for (const r of F.muteRanges(cues, matcher)) tags.push(SC.tag(r.start, r.end, 'LANGUAGE', 'MUTE', 3, 'captions'));
        for (const cue of cues) for (const m of matcher.find(cue.text)) {
          found.push({ start: cue.start, end: cue.end, kind: 'WORD', what: cue.text.slice(m.start, m.end), detail: cue.text, source: 'captions' });
        }
      }
    }
    check();

    // The pictures: the computer's nudity check and, in a Superclean, the first look by Claude, from one pass.
    const scanWanted = s.nudity !== 'OFF';
    const detector = scanWanted ? await deps.detector() : false;
    if (scanWanted && !detector) notes.push('nudity detection is not set up, so the computer did not check for nudity');
    const claudeLooks = superclean && (SC.pictureChoices(wishes).length > 0 || wishes.guide.length > 0);
    const run = superclean ? superRun(s, wishes, durationMs) : null;
    if (detector || claudeLooks) {
      share(superclean ? 25 : 35, superclean ? 60 : 55);
      const coarse = SC.stepFor(durationMs);
      const scanStep = detector ? (durationMs < 20 * 60000 ? 500 : 1000) : coarse;
      const every = Math.round(coarse / scanStep);
      const samples = [];
      const pictures = Math.ceil(durationMs / scanStep);
      let looked = 0;
      const started = Date.now();
      const stepName = claudeLooks ? (detector ? 'Check 1 of 2: the computer looks for nudity and gets pictures ready for Claude'
        : 'Check 1 of 2: getting pictures ready for Claude') : 'Checking the pictures for nudity';
      await media.frames(input, {
        stepMs: scanStep, width: CELL_W, height: CELL_W, cancelled: () => cancelled,
        onFrame: async (t, jpeg) => {
          if (detector) samples.push([t, await deps.detect(jpeg)]);
          if (claudeLooks && looked % every === 0) await run.addCoarse(t, jpeg);
          looked++;
          const rate = looked * 1000 / Math.max(1, Date.now() - started);
          report(stepName, Math.floor(t * 100 / durationMs), 'Picture ' + count(looked) + ' of ' + count(pictures) +
            (Date.now() - started > 2000 ? ' · ' + Math.round(rate) + ' a second' : '') +
            (claudeLooks ? ' · Claude has answered ' + run.answered() + ' of ' + run.asked() : '') +
            (rate > 0 && looked < pictures ? ' · about ' + duration((pictures - looked) / rate * 1000) + ' left' : ''));
        },
      });
      check();
      if (detector) {
        // In a Superclean, cleavage, swimwear and underwear (level 1) stay in unless Revealing clothing was chosen.
        const partial = !superclean || wishes.remove.includes('immodesty');
        const nude = P.fromSamples(samples, scanStep).filter((t) => partial || t.level >= 2);
        tags.push(...nude);
        found.push(...nude.map((t) => ({ start: t.start, end: t.end, kind: 'SCENE', what: t.level === 3 ? 'Explicit nudity' : t.level === 2 ? 'Nudity' : 'Partial nudity or underwear', detail: '', source: 'the nudity detector' })));
      }
    }

    // The rest of a Superclean: Claude's answers, its closer look, and the captions.
    if (source.superclean && !s.claudeKey) notes.push('Superclean was skipped: there is no Claude key in Settings');
    if (superclean) {
      share(60, 85);
      const done = await run.finish(input, cues, claudeLooks);
      tags.push(...done.tags);
      found.push(...done.removals);
      notes.push(done.note);
      const cents = Math.round(SC.costEstimate(durationMs, s.claudeModel) * 100) + (wishes.guide.length ? (/haiku/.test(s.claudeModel) ? 1 : 10) : 0);
      deps.saveSettings({ supercleanSpentCents: (deps.settings().supercleanSpentCents || 0) + cents });
    }
    check();

    // Writing the clean copy, or, for a Superclean, first the viewer's review.
    share(superclean ? 85 : 55, 100);
    const plan = P.plan(durationMs, tags, s);
    if (superclean && s.supercleanReview !== false) {
      const draftId = makeDraft(source, input, info, notes, R.edits(plan, found), !/^file:/.test(source.address));
      dl.finished();
      fs.rmSync(workDir, { recursive: true, force: true });
      return { draft: draftId, title: source.title, summary: 'ready for your review' };
    }
    const made = await writeOut(input, info.audio, plan, P.removedList(plan, found), notes, source, superclean);
    dl.finished();
    fs.rmSync(workDir, { recursive: true, force: true });
    return made;
  }

  /** Writes the copy as [plan] says, with its cover and its list of what was taken out. */
  async function writeOut(input, audio, plan, removedItems, notes, source, superclean) {
    const id = String(Date.now());
    const safe = (source.title || 'Video').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Video';
    const output = path.join(folder(), safe + ' (clean' + (superclean ? ', Supercleaned' : '') + ') ' + id.slice(-5) + '.mp4');
    const keptMs = plan.keep.reduce((n, r) => n + r[1] - r[0], 0);
    const writeStarted = Date.now();
    await media.writeCopy(input, output + '.part.mp4', plan, {
      audio, cancelled: () => cancelled,
      onProgress: (ms) => {
        const pct = Math.floor(Math.min(1, ms / Math.max(1, keptMs)) * 100);
        const spent = Date.now() - writeStarted;
        report('Writing the clean copy', pct, duration(ms) + ' of ' + duration(keptMs) +
          (pct > 1 && spent > 5000 ? ' · about ' + duration(spent * (100 - pct) / pct) + ' left' : ''));
      },
    });
    fs.renameSync(output + '.part.mp4', output);
    const coverFile = path.join(deps.dataDir, 'covers', id + '.jpg');
    fs.mkdirSync(path.dirname(coverFile), { recursive: true });
    const hasCover = await media.cover(output, coverFile, Math.min(60000, keptMs / 10));
    const summary = [P.summary(plan), ...notes].join('; ');
    const made = { id, title: source.title, file: output, cover: hasCover ? coverFile : '', summary, madeAt: Date.now(), durationMs: keptMs,
      removed: removedItems, source };
    store([made, ...load()]);
    prune();
    return made;
  }

  /** The video on this computer: a whole file downloaded, or a stream's pieces saved and joined. */
  async function fetch(source, dl, into) {
    if (/^file:/.test(source.address)) return decodeURIComponent(new URL(source.address).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
    let address = source.address;
    let kind = source.stream || '';
    if (!kind) {
      const stream = await dl.wholeFile(into);
      if (!stream) return into;
      address = stream.address;
      kind = stream.kind;
    }
    const manifest = await dl.text(address);
    const why = S.refusal(manifest);
    if (why) throw new Error(why);
    if (kind === 'dash' || S.kindOf(manifest) === 'dash') {
      const headers = dl.headers(false);
      const cookie = await deps.cookies(address);
      if (cookie) headers.Cookie = cookie;
      for (let attempt = 1; ; attempt++) {
        report('Downloading the stream', -1, attempt > 1 ? 'Try ' + attempt + ' of 3' : '');
        try { await media.saveDash(address, headers, into, () => cancelled); break; } catch (e) {
          if (e.stopped || attempt >= 3) throw e.stopped ? new Stopped() : new Error('Downloading the stream failed: ' + e.message);
          deps.note('copy: the stream download failed (' + e.message + '); trying again');
        }
      }
      return into;
    }
    const lists = await dl.hls(address, manifest);
    report('Joining the pieces', -1, '');
    await media.joinHls(lists.video, lists.audio, into, () => cancelled);
    return into;
  }

  async function readCues(captions) {
    const cues = [];
    for (const address of captions) {
      let text = '';
      try {
        if (/^https?:/.test(address)) {
          const res = await deps.transport.open({ url: address, headers: { 'User-Agent': 'Mozilla/5.0' }, from: 0, length: -1 });
          const chunks = [];
          for await (const c of res.body) chunks.push(c);
          text = Buffer.concat(chunks).toString('utf8');
        } else text = fs.readFileSync(address, 'utf8');
      } catch (e) { deps.note('copy: a caption file could not be read'); continue; }
      try { if (F.recognises(text)) cues.push(...F.parseCaptions(text)); } catch (e) { /* not captions */ }
    }
    const seen = new Set();
    return cues.filter((c) => { const k = c.start + '|' + c.text; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.start - b.start);
  }

  // ---- A Superclean's work with Claude ----

  function superRun(s, wishes, durationMs) {
    const api = claudeApi.client(s.claudeKey, s.claudeModel || claudeApi.SONNET, deps.fetch);
    let keyRefused = false;
    let failedParts = 0;
    let sheetFrames = [];
    let batch = [];
    const calls = [];
    let asked = 0;
    let answered = 0;
    const flags = [];
    let running = 0;
    const waiters = [];
    const step = SC.stepFor(durationMs);

    async function ask(system, parts, maxTokens) {
      let wait = 4000;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (keyRefused) return null;
        try { return await api.ask(system, parts, { maxTokens }); } catch (e) {
          deps.note('superclean: ' + e.message);
          if (e.status === 401 || e.status === 403) { keyRefused = true; return null; }
          if (!e.worthRetrying || attempt === 4) { failedParts++; return null; }
          await new Promise((r) => setTimeout(r, Math.max(wait, e.retryAfterMs || 0)));
          wait *= 2;
        }
      }
      failedParts++;
      return null;
    }

    // At most three questions to Claude at once; the pictures wait for a free place rather than piling up.
    async function slot() { while (running >= 3) await new Promise((r) => waiters.push(r)); running++; }
    function free() { running--; const w = waiters.shift(); if (w) w(); }

    async function send(sheets, system, close) {
      await slot();
      asked++;
      const p = ask(system, sheets.map((j) => ({ jpeg: j })).concat([{ text: SC.pictureAsk() }]), 3000)
        .then((answer) => { answered++; return answer == null ? null : SC.readFlags(answer); })
        .finally(free);
      return close ? p : (calls.push(p), undefined);
    }

    const coarseSystem = SC.pictureSystem(wishes, false);

    async function flushSheet() {
      if (!sheetFrames.length) return;
      const frames = sheetFrames;
      sheetFrames = [];
      batch.push(await deps.sheet(frames.map((f) => f[1]), frames.map((f) => SC.label(f[0])), SC.ACROSS, SC.DOWN));
      if (batch.length >= SHEETS_PER_CALL) { const b = batch; batch = []; await send(b, coarseSystem, false); }
    }

    async function addCoarse(t, jpeg) {
      if (keyRefused) return;
      sheetFrames.push([t, jpeg]);
      if (sheetFrames.length >= SC.ACROSS * SC.DOWN) await flushSheet();
    }

    async function finish(input, cues, looks) {
      let sceneTags = [];
      const removals = [];
      if (looks) {
        await flushSheet();
        if (batch.length) { const b = batch; batch = []; await send(b, coarseSystem, false); }
        report('Check 2 of 2: Claude is looking at the pictures', 0, 'Claude has answered ' + answered + ' of ' + asked);
        for (const p of calls) {
          const got = await p;
          if (got) flags.push(...got);
          report('Check 2 of 2: Claude is looking at the pictures', Math.floor(answered * 100 / Math.max(1, asked)), 'Claude has answered ' + answered + ' of ' + asked);
        }
        if (keyRefused) return { tags: [], removals: [], note: 'Superclean stopped: the Claude key was not accepted' };
        const closer = await closerLook(input, durationMs);
        sceneTags = closer.tags;
        removals.push(...closer.removals);
      }
      if (keyRefused) return { tags: sceneTags, removals, note: 'Superclean stopped part way: the Claude key was not accepted' };
      const reads = SC.wordChoices(wishes).length > 0 || wishes.guide.length > 0;
      const mutes = reads && cues.length ? await words(cues) : { tags: [], removals: [] };
      removals.push(...mutes.removals);
      const verb = wishes.cut ? 'cut' : 'blur';
      const note = 'Superclean: Claude found ' + sceneTags.length + ' ' + (sceneTags.length === 1 ? 'scene' : 'scenes') + ' to ' + verb + ' and ' +
        mutes.tags.length + ' ' + (mutes.tags.length === 1 ? 'place' : 'places') + ' to mute' + (reads && !cues.length ? ' (no captions to read)' : '') +
        (failedParts ? '; ' + failedParts + ' ' + (failedParts === 1 ? 'part' : 'parts') + ' of the video could not be checked by Claude' : '') +
        (keyRefused ? '; it stopped part way: the Claude key was not accepted' : '');
      return { tags: sceneTags.concat(mutes.tags), removals, note };
    }

    /** Each place the first look flagged, again at frames half a second apart, so only the moment itself is taken out. */
    async function closerLook(input, durationMs) {
      const stretches = SC.stretches(flags, step, wishes);
      if (!stretches.length) return { tags: [], removals: [] };
      const perSheet = SC.CLOSE_ACROSS * SC.CLOSE_DOWN;
      const groups = [];
      let current = [];
      let frames = 0;
      for (const st of stretches) {
        const n = SC.closeTimes(st, durationMs).length;
        if (current.length && frames + n > perSheet * CLOSE_SHEETS_PER_CALL) { groups.push(current); current = []; frames = 0; }
        current.push(st);
        frames += n;
      }
      if (current.length) groups.push(current);
      const system = SC.pictureSystem(wishes, true);
      const closeFlags = [];
      const whole = stretches.map(SC.middle).filter((m) => m);
      const pending = [];
      let made = 0;
      for (const group of groups) {
        check();
        report('Check 2 of 2: Claude is taking a closer look', Math.floor(made * 100 / groups.length),
          stretches.length + ' ' + (stretches.length === 1 ? 'place' : 'places') + ' to look at again, half a second at a time');
        const pics = [];
        for (const st of group) {
          const times = new Set(SC.closeTimes(st, durationMs));
          // Each run of times half a second apart is read in one go.
          const runs = [];
          for (const t of [...times].sort((a, b) => a - b)) {
            const last = runs[runs.length - 1];
            if (last && t - last[1] === SC.CLOSE_STEP_MS) last[1] = t; else runs.push([t, t]);
          }
          for (const [from, to] of runs) {
            const got = [];
            await media.frames(input, { startMs: from, lengthMs: to - from + 250, stepMs: SC.CLOSE_STEP_MS, width: CELL_W, height: CELL_H,
              cancelled: () => cancelled, onFrame: async (t, jpeg) => { if (t <= to) got.push([t, jpeg]); } });
            pics.push(...got);
          }
        }
        const sheets = [];
        for (let i = 0; i < pics.length; i += perSheet) {
          const part = pics.slice(i, i + perSheet);
          sheets.push(await deps.sheet(part.map((p) => p[1]), part.map((p) => SC.label(p[0], true)), SC.CLOSE_ACROSS, SC.CLOSE_DOWN));
        }
        made++;
        if (!sheets.length) { whole.push(...group); continue; }
        pending.push(send(sheets, system, true).then((got) => { if (got == null) whole.push(...group); else closeFlags.push(...got); }));
      }
      await Promise.all(pending);
      deps.note('superclean: closer look at ' + stretches.length + ' places: ' + closeFlags.length + ' frames to take out');
      const removals = SC.closeRemovals(closeFlags, wishes).concat(whole.map((r) => {
        const f = flags.find((x) => x.at >= r[0] && x.at <= r[1]);
        return { start: r[0], end: r[1], kind: 'SCENE', what: f ? SC.nameOf(f.what) : 'A scene', detail: f ? f.note : '', source: 'Claude' };
      }));
      return { tags: SC.closeScenes(closeFlags, wishes, whole), removals };
    }

    async function words(cues) {
      const found = [];
      const system = SC.wordsSystem(wishes);
      for (let i = 0; i < cues.length; i += LINES_PER_CALL) {
        check();
        const chunk = cues.slice(i, i + LINES_PER_CALL);
        report('Check 2 of 2: Claude is reading the captions', Math.floor(i * 100 / cues.length),
          'Part ' + (i / LINES_PER_CALL + 1) + ' of ' + Math.ceil(cues.length / LINES_PER_CALL));
        const answer = await ask(system, [{ text: SC.wordsAsk(chunk.map((c) => c.text)) }], 4000);
        if (answer == null) continue;
        for (const m of SC.readMutes(answer)) { const cue = chunk[m.line - 1]; if (cue) found.push([cue, m]); }
      }
      // Each word timed as the built-in words are; whole lines where asked, or where a word cannot be found again.
      const words = [...new Set(found.flatMap(([, m]) => m.words.map((w) => w.toLowerCase())))];
      const matcher = new F.ProfanityMatcher({ ...s, language: s.language === 'OFF' ? 'HIGH' : s.language, customWords: (s.customWords || []).concat(words) });
      const tags = [];
      for (const [cue, m] of found) {
        const ranges = m.whole ? [] : F.muteRanges([cue], matcher);
        if (ranges.length) for (const r of ranges) tags.push(SC.tag(r.start, r.end, 'SCENE', 'MUTE', 3, 'claude'));
        else tags.push(SC.tag(cue.start, cue.end, 'SCENE', 'MUTE', 3, 'claude'));
      }
      return { tags, removals: SC.wordRemovals(found) };
    }

    return { addCoarse, finish, asked: () => asked, answered: () => answered };
  }

  /** Has Claude look up a title's IMDb Parents Guide (a minute or so). */
  async function lookUpGuide(title, page) {
    const s = deps.settings();
    const api = claudeApi.client(s.claudeKey, s.claudeModel || claudeApi.SONNET, deps.fetch);
    const question = [{ text: SC.guideAsk(title, page) }];
    let answer;
    try {
      answer = await api.ask(SC.guideSystem(), question, { maxTokens: 6000, timeoutMs: 240000, tools: SC.GUIDE_TOOLS });
    } catch (e) {
      // An organisation can turn off Claude's reading of web pages; searching alone still finds most guides.
      if (e.status !== 400) throw e;
      deps.note('parents guide: ' + e.message + '; searching only');
      try {
        answer = await api.ask(SC.guideSystem(), question, { maxTokens: 6000, timeoutMs: 240000, tools: SC.SEARCH_TOOLS });
      } catch (f) {
        if (f.status === 400 && /web.search/i.test(f.message)) {
          throw new Error('Web search is turned off for your Anthropic account. It can be turned back on at platform.claude.com/settings/capabilities.');
        }
        throw f;
      }
    }
    return SC.readGuide(answer);
  }

  async function testKey(key, model) {
    const s = deps.settings();
    const api = claudeApi.client(key || s.claudeKey, model || s.claudeModel || claudeApi.SONNET, deps.fetch);
    const started = Date.now();
    const problem = await api.test();
    return { ok: !problem, problem, ms: Date.now() - started, model: api.model };
  }

  return { state, start, stop, retry, remove, removed, find, prune, checkInterrupted, lookUpGuide, testKey, busy: () => !!job,
    draft, saveEdits, finalize, dropDraft };
}

module.exports = { create };
