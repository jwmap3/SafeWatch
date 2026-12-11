'use strict';
// Makes real clean copies from a test site, end to end, with a stand-in for Anthropic: a whole file and a stream in
// pieces, over a connection that fails on purpose (every piece fails once), the second as a Superclean.
// Needs FFmpeg (set EDEN_FFMPEG to it). Run with: node test/copies.e2e.js <folder with clip.mp4, hls/, captions.vtt>
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');
const copiesModule = require('../src/main/copies');
const transport = require('../src/main/transport');
const media = require('../src/main/media');

const site = path.resolve(process.argv[2] || '.');
const failedOnce = new Set();
const asked = [];
const notes = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/v1/messages') {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const r = JSON.parse(body);
      const system = r.system || '';
      asked.push({ system: system.slice(0, 60), images: r.messages[0].content.filter((c) => c.type === 'image').length, key: req.headers['x-api-key'] });
      let text = '{}';
      if (r.tools) text = 'Found it:\n' + JSON.stringify({ title: 'Test clip', year: '2026', sections: [{ name: 'Violence & Gore', severity: 'Moderate', items: ['A man is shot at 10 seconds.'] }] });
      else if (system.includes('half a second apart')) text = JSON.stringify({ flagged: [{ time: '0:00:10.5', what: 'guide', severity: 3, note: 'the shot itself' }] });
      else if (system.includes('frames')) text = JSON.stringify({ flagged: [{ time: '0:00:04', what: 'kissing', severity: 1, note: 'not chosen' }, { time: '0:00:10', what: 'guide', severity: 2, note: 'a shooting' }] });
      else if (system.includes('caption lines')) text = JSON.stringify({ mute: [{ line: 2, words: ['stupid'], whole: false }] });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
    });
    return;
  }
  const file = path.join(site, decodeURIComponent(url.pathname));
  if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  const data = fs.readFileSync(file);
  const type = file.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : file.endsWith('.vtt') ? 'text/vtt' : 'video/mp4';
  // A shaky connection: every video piece fails once, by an error or by being cut off half way.
  const shaky = (file.endsWith('.ts') || file.endsWith('.mp4')) && !failedOnce.has(url.pathname);
  if (shaky) failedOnce.add(url.pathname);
  let start = 0, end = data.length - 1;
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (range) { start = +range[1]; if (range[2]) end = +range[2]; }
  if (shaky && file.endsWith('.ts') && url.pathname.endsWith('1.ts')) { res.writeHead(503); res.end(); return; }
  res.writeHead(range ? 206 : 200, { 'content-type': type, 'content-length': end - start + 1, 'accept-ranges': 'bytes',
    ...(range ? { 'content-range': 'bytes ' + start + '-' + end + '/' + data.length } : {}) });
  if (shaky) { res.write(data.subarray(start, start + Math.floor((end - start) / 2))); setTimeout(() => res.destroy(), 300); return; }
  res.end(data.subarray(start, end + 1));
});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eden-e2e-'));
  const settings = { language: 'HIGH', nudity: 'MEDIUM', nudityAction: 'BLUR', claudeKey: 'test-key', claudeModel: 'claude-sonnet-5-5', keepCopiesDays: 7, supercleanSpentCents: 0 };
  let changed = 0;
  const copies = copiesModule.create({
    dataDir: path.join(dir, 'data'), videosDir: path.join(dir, 'videos'), transport: transport.node(),
    settings: () => settings, saveSettings: (p) => Object.assign(settings, p),
    detector: async () => true, detect: async () => 0,
    sheet: async (jpegs) => jpegs[0],
    note: (t) => notes.push(t), notify: () => {}, changed: () => { changed++; }, cookies: async () => '',
    fetch: (url, init) => fetch(url.replace('https://api.anthropic.com', base), init),
  });
  const finished = () => new Promise((resolve) => { const t = setInterval(() => { if (!copies.busy()) { clearInterval(t); resolve(); } }, 200); });

  // 1. A whole file, cut off half way on the first try.
  copies.start({ title: 'Whole file', key: 'whole', address: base + '/clip.mp4', captions: [base + '/captions.vtt'], referrer: base + '/page.html', stream: '', agent: 'test', headers: {} });
  await finished();
  let state = copies.state();
  assert.ok(!state.failure, 'whole file failed: ' + JSON.stringify(state.failure));
  const whole = state.copies[0];
  console.log('whole file:', whole.summary);
  assert.ok(notes.some((n) => /carrying on from/.test(n)), 'it should carry on after being cut off');
  assert.ok(/1 word muted/.test(whole.summary), whole.summary);
  const p1 = await media.probe(whole.file);
  assert.ok(Math.abs(p1.durationMs - 40000) < 500, 'whole copy length ' + p1.durationMs);

  // 2. A stream in pieces, Supercleaned with a Parents Guide moment.
  const guide = await copies.lookUpGuide('Test clip', base + '/page.html');
  assert.strictEqual(guide.sections[0].items[0], 'A man is shot at 10 seconds.');
  copies.start({ title: 'Stream', key: 'stream', address: base + '/hls/index.m3u8', captions: [base + '/captions.vtt'], referrer: base + '/page.html',
    stream: 'hls', agent: 'test', headers: {}, superclean: { remove: ['profanity', 'childish', 'gore', 'nudity'], guide: ['Violence & Gore: A man is shot at 10 seconds.'], cut: false } });
  await finished();
  state = copies.state();
  assert.ok(!state.failure, 'stream failed: ' + JSON.stringify(state.failure));
  // It waits for the review: the edits are checked, one is widened and a cut is added, then it is finalized.
  assert.strictEqual(state.drafts.length, 1, 'a draft to review');
  const draft = copies.draft(state.drafts[0].id);
  console.log('to review:', draft.edits.map((e) => e.act + ' ' + e.what + ' ' + e.start + '-' + e.end).join('; '));
  const blurEdit = draft.edits.find((e) => e.act === 'BLUR');
  assert.ok(blurEdit && blurEdit.start === 10000 && blurEdit.end === 11000, 'the blur is the moment: ' + JSON.stringify(blurEdit));
  const edited = draft.edits.map((e) => (e.id === blurEdit.id ? { ...e, start: 9500, end: 11500, checked: true } : e))
    .concat([{ id: 99, start: 30000, end: 32000, act: 'CUT', what: 'Added by you', detail: '', source: 'you', checked: true }]);
  copies.saveEdits(draft.id, edited);
  copies.finalize(draft.id);
  await finished();
  state = copies.state();
  assert.ok(!state.failure, 'finalize failed: ' + JSON.stringify(state.failure));
  assert.strictEqual(state.drafts.length, 0, 'the draft is gone once finalized');
  const stream = state.copies[0];
  console.log('stream:', stream.summary);
  const removed = copies.removed(stream.id);
  console.log('taken out:', removed.map((i) => i.done + ' ' + i.what + ' at ' + i.at + ' for ' + i.len).join('; '));
  const scene = removed.find((i) => i.kind === 'SCENE');
  assert.ok(scene && scene.done === 'BLURRED' && scene.orig === 9500 && scene.len === 2000, 'the blur should be as reviewed: ' + JSON.stringify(scene));
  assert.ok(removed.some((i) => i.what === 'Added by you' && i.done === 'CUT'), 'the added cut is in the list');
  assert.ok(removed.some((i) => i.what.toLowerCase() === 'stupid'), 'Claude’s word should be muted');
  assert.ok(notes.some((n) => /failed .*try 2 of 10/.test(n)), 'pieces should have been tried again');
  const p2 = await media.probe(stream.file);
  assert.ok(Math.abs(p2.durationMs - 38000) < 600 && p2.audio, 'stream copy, 2 s cut ' + JSON.stringify(p2));
  assert.ok(asked.every((a) => a.key === 'test-key'));
  assert.ok(asked.some((a) => a.system.includes('half a second') || a.images > 0));
  assert.ok(settings.supercleanSpentCents > 0);
  console.log('asked Claude', asked.length, 'times; state changes', changed);
  console.log('e2e passed');
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
})().catch((e) => { console.log('e2e FAILED: ' + (e && e.stack || e)); console.log(notes.slice(-30).join('\n')); process.exit(1); });
