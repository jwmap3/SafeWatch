'use strict';
// Checks the computer's Superclean, streams and clean-copy plan against the phone app's own rules (the same cases as
// core/src/test/.../CoreTest.kt). Run with: node test/superclean.test.js
const assert = require('assert');
const SC = require('../src/shared/superclean');
const S = require('../src/shared/streams');
const P = require('../src/shared/cleanplan');

let checked = 0, failed = 0;
function test(name, fn) {
  checked++;
  try { fn(); } catch (e) { failed++; console.log('FAILED ' + name + '\n  ' + (e && e.message || e)); }
}

test('the usual is only the worst, blurred', () => {
  assert.deepStrictEqual(new Set(SC.DEFAULT), new Set(['profanity', 'blasphemy', 'slurs', 'sex', 'nudity', 'gore']));
  assert.strictEqual(SC.wishes(SC.DEFAULT).cut, false);
  assert.deepStrictEqual(SC.LANGUAGE.map((c) => c.id), ['profanity', 'blasphemy', 'slurs', 'sexual_talk', 'crude', 'childish']);
  const usual = SC.pictureSystem(SC.wishes(SC.DEFAULT));
  assert.ok(usual.includes('Do not report fighting'));
  assert.ok(usual.includes('blood on people') && usual.includes('cleavage'));
  const broad = SC.pictureSystem(SC.wishes([...SC.DEFAULT, 'immodesty', 'graphic_violence']));
  assert.ok(!broad.includes('cleavage, low-cut, short or tight clothing'));
  assert.ok(!broad.includes('blood on people'));
  assert.ok(SC.pictureSystem(SC.wishes(SC.DEFAULT), true).includes('half a second apart'));
  assert.ok(SC.PRESETS.every(([, ids]) => ids.every((id) => SC.choice(id))));
  assert.strictEqual(new Set(SC.CHOICES.map((c) => c.id)).size, SC.CHOICES.length);
});

test("reads Claude's answers", () => {
  const flags = SC.readFlags('Here you go {as asked}:\n```json\n{"flagged":[{"time":"0:01:04","what":"Nudity","severity":3},' +
    '{"time":"bad"},{"time":"0:02:00","severity":"7","note":" a fight "}]}\n```');
  assert.deepStrictEqual(flags, [{ at: 64000, what: 'nudity', severity: 3, note: '' }, { at: 120000, what: 'guide', severity: 3, note: 'a fight' }]);
  assert.deepStrictEqual(SC.readFlags('Nothing to report.'), []);
  assert.deepStrictEqual(SC.readMutes('{"mute":[{"line":3,"words":["frick"," "]},{"line":4,"whole":true}]}'),
    [{ line: 3, words: ['frick'], whole: false }, { line: 4, words: [], whole: true }]);
  assert.strictEqual(SC.time('1:02:03.5'), 3723500);
  assert.strictEqual(SC.label(3723900), '1:02:03');
  assert.strictEqual(SC.label(41500, true), '0:00:41.5');
  const guide = SC.readGuide('I found it.\n{"title":"Up","year":"2009","sections":[{"name":"Violence & Gore","severity":"Mild","items":["A fall", " "]}]}');
  assert.strictEqual(guide.title, 'Up');
  assert.deepStrictEqual(guide.sections[0].items, ['A fall']);
  assert.ok(SC.guideIsEmpty(SC.readGuide('{"title":"","sections":[]}')));
});

test('the closer look keeps only the moment', () => {
  const w = SC.wishes(SC.DEFAULT);
  const first = [{ at: 40000, what: 'gore', severity: 3 }, { at: 42000, what: 'gore', severity: 3 },
    { at: 90000, what: 'kissing', severity: 1 }, { at: 200000, what: 'nudity', severity: 2 }];
  assert.deepStrictEqual(SC.stretches(first, 2000, w), [[38000, 44000], [198000, 202000]]);
  const times = SC.closeTimes([38000, 44000], 3600000);
  assert.strictEqual(times.length, 13);
  assert.deepStrictEqual(times.slice(0, 2), [38000, 38500]);
  assert.strictEqual(SC.closeTimes([100000, 160000], 3600000).length, 34);
  assert.deepStrictEqual(SC.middle([100000, 160000]), [108000, 152000]);
  assert.strictEqual(SC.middle([38000, 44000]), null);
  const close = [{ at: 41000, what: 'gore', severity: 3 }, { at: 41500, what: 'gore', severity: 3 }];
  assert.deepStrictEqual(SC.closeScenes(close, w), [{ start: 40500, end: 42000, category: 'SCENE', action: 'BLUR', level: 3, source: 'claude' }]);
  assert.strictEqual(SC.closeScenes(close, w, [[108000, 152000]]).length, 2);
  assert.strictEqual(SC.closeScenes(close, { ...w, cut: true })[0].action, 'SKIP');
});

test('streams: locked and live ones are refused', () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="a"\nhigh.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=3840x2160\n4k.m3u8\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="es",URI="es.m3u8"\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",DEFAULT=YES,URI="en.m3u8"\n';
  assert.deepStrictEqual(S.pick(master), { video: 'high.m3u8', audio: 'en.m3u8' });
  const vod = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\na.ts\n#EXTINF:6,\nb.ts\n#EXT-X-ENDLIST\n';
  assert.strictEqual(S.refusal(vod), null);
  assert.strictEqual(S.refusal(vod.replace('#EXT-X-ENDLIST\n', '')), S.LIVE);
  assert.strictEqual(S.refusal('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n' + vod.slice(8)), S.LOCKED);
  assert.strictEqual(S.refusal('#EXTM3U\n#EXT-X-KEY:METHOD=NONE\n' + vod.slice(8)), null);
  assert.strictEqual(S.refusal(master, [vod, '#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES\n']), S.LOCKED);
  assert.strictEqual(S.refusal('<?xml version="1.0"?><MPD type="static"><ContentProtection schemeIdUri="x"/></MPD>'), S.LOCKED);
  assert.strictEqual(S.refusal('<MPD type="dynamic"></MPD>'), S.LIVE);
  assert.strictEqual(S.refusal('<MPD type="static"></MPD>'), null);
  assert.strictEqual(S.streamKind('https://x/a.m3u8?t=1'), 'hls');
  assert.strictEqual(S.streamKind('https://x/a.mpd'), 'dash');
  assert.ok(S.isWholeFile('https://x/film.mp4') && !S.isWholeFile('https://x/manifest') && !S.isWholeFile('blob:https://x/1'));
});

test('streams: playlists are rewritten to name saved pieces', () => {
  const media = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4",BYTERANGE="700@0"\n#EXT-X-BYTERANGE:1000@700\n#EXTINF:6,\nall.mp4\n' +
    '#EXT-X-BYTERANGE:1200\n#EXTINF:6,\nall.mp4\n#EXT-X-PRELOAD-HINT:TYPE=PART,URI="x"\n';
  const local = S.localize(media, 'v');
  assert.deepStrictEqual(local.pieces, [
    { name: 'vinit0.mp4', uri: 'init.mp4', offset: 0, length: 700 },
    { name: 'v00001.mp4', uri: 'all.mp4', offset: 700, length: 1000 },
    { name: 'v00002.mp4', uri: 'all.mp4', offset: 1700, length: 1200 }]);
  assert.ok(local.playlist.includes('#EXT-X-MAP:URI="vinit0.mp4"'));
  assert.ok(!local.playlist.includes('BYTERANGE') && !local.playlist.includes('PRELOAD'));
  assert.ok(local.playlist.trim().endsWith('#EXT-X-ENDLIST'));
  assert.deepStrictEqual(S.attributes('A=1,B="x,y",C=z'), { A: '1', B: 'x,y', C: 'z' });
});

test('the plan: cuts, blurs and mutes', () => {
  const settings = { language: 'MEDIUM', nudity: 'MEDIUM', nudityAction: 'BLUR' };
  const tags = [
    { start: 1000, end: 2000, category: 'LANGUAGE', action: 'MUTE', level: 3, source: 'captions' },
    { start: 5000, end: 9000, category: 'NUDITY', action: 'BLUR', level: 2, source: 'scan' },
    { start: 6000, end: 8000, category: 'NUDITY', action: 'BLUR', level: 1, source: 'scan' },
    { start: 20000, end: 30000, category: 'SCENE', action: 'SKIP', level: 3, source: 'claude' },
    { start: 25000, end: 26000, category: 'LANGUAGE', action: 'MUTE', level: 3, source: 'captions' },
  ];
  const p = P.plan(60000, tags, settings);
  assert.deepStrictEqual(p.keep, [[0, 20000], [30000, 60000]]);
  assert.deepStrictEqual(p.mute, [[1000, 2000]]);
  assert.deepStrictEqual(p.blur, [[5000, 9000]]);
  assert.strictEqual(P.summary(p), '1 word muted, 1 scene blurred, 1 scene cut (10 s)');
  assert.strictEqual(P.copyTime(p, 40000), 30000);
  const skip = P.plan(60000, tags, { ...settings, nudityAction: 'SKIP' });
  assert.deepStrictEqual(skip.keep, [[0, 5000], [9000, 20000], [30000, 60000]]);
  const list = P.removedList(p, [
    { start: 1000, end: 2000, kind: 'WORD', what: 'darn', detail: 'oh darn', source: 'captions' },
    { start: 5000, end: 6000, kind: 'SCENE', what: 'Nudity', detail: '', source: 'the nudity detector' },
    { start: 6500, end: 7000, kind: 'SCENE', what: 'Nudity', detail: '', source: 'Claude' },
    { start: 21000, end: 22000, kind: 'SCENE', what: 'Severe gore, as it happens', detail: 'a shot', source: 'Claude' },
    { start: 40000, end: 41000, kind: 'SCENE', what: 'Kissing', detail: '', source: 'Claude' },
  ]);
  assert.deepStrictEqual(list.map((i) => [i.what, i.done, i.at]), [['darn', 'MUTED', 1000], ['Nudity', 'BLURRED', 5000], ['Severe gore, as it happens', 'CUT', 20000]]);
  assert.strictEqual(list[1].src, 'the nudity detector and Claude');
  assert.strictEqual(P.removedCount(list), '1 scene cut · 1 blurred · 1 word muted');
});

test('nudity levels each get their own stretches', () => {
  const samples = [[0, 0], [1000, 2], [2000, 3], [3000, 0], [4000, 2], [9000, 1], [10000, 0]];
  assert.deepStrictEqual(P.fromSamples(samples, 1000).map((t) => [t.start, t.end, t.level]), [[0, 5000, 2], [1000, 3000, 3], [8000, 10000, 1]]);
  const underwear = Array.from({ length: 21 }, (x, i) => [i * 1000, i === 10 ? 2 : 1]);
  const tags = P.fromSamples(underwear, 1000);
  assert.deepStrictEqual(tags.filter((t) => t.level >= 2).map((t) => [t.start, t.end]), [[9000, 11000]]);
  assert.ok(tags.some((t) => t.level === 1 && t.start === 0 && t.end === 21000));
});

test("YouTube's lists are read in both of its shapes", () => {
  const Y = require('../src/main/youtube');
  const answer = { contents: [
    { videoRenderer: { videoId: 'abc', title: { runs: [{ text: 'A film' }] }, ownerText: { runs: [{ text: 'Chan', navigationEndpoint: { browseEndpoint: { browseId: 'UC1' } } }] },
      shortViewCountText: { simpleText: '1K views' }, publishedTimeText: { simpleText: '2 days ago' }, lengthText: { simpleText: '3:04' } } },
    { lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_VIDEO', contentId: 'def', contentImage: { thumbnailViewModel: { overlays: [{ badge: { text: '10:01' } }] } },
      metadata: { lockupMetadataViewModel: { title: { content: 'Another' }, metadata: { contentMetadataViewModel: { metadataRows: [
        { metadataParts: [{ text: { content: 'Second channel' } }] }, { metadataParts: [{ text: { content: '5 views' } }, { text: { content: 'now' } }] }] } } } } } },
    { videoRenderer: { videoId: 'abc', title: { simpleText: 'Again' } } },
  ] };
  assert.deepStrictEqual(Y.videosIn(answer), [
    { id: 'abc', title: 'A film', channel: 'Chan', channelId: 'UC1', meta: '1K views · 2 days ago', duration: '3:04' },
    { id: 'def', title: 'Another', channel: 'Second channel', channelId: null, meta: '5 views · now', duration: '10:01' }]);
});

test('the review turns what was found into edits and back', () => {
  const R = require('../src/shared/review');
  const p = { durationMs: 60000, keep: [[0, 20000], [30000, 60000]], mute: [[1000, 2000]], blur: [[40000, 41500]] };
  const found = [
    { start: 1000, end: 2000, kind: 'WORD', what: 'darn', detail: 'oh darn it', source: 'captions' },
    { start: 21000, end: 22000, kind: 'SCENE', what: 'Severe gore, as it happens', detail: 'a shot', source: 'Claude' },
    { start: 23000, end: 24000, kind: 'SCENE', what: 'From the Parents Guide', detail: 'the fall', source: 'Claude' },
    { start: 40000, end: 41500, kind: 'SCENE', what: 'Nudity', detail: '', source: 'the nudity detector' }];
  const e = R.edits(p, found);
  assert.deepStrictEqual(e.map((x) => x.act), ['MUTE', 'CUT', 'BLUR']);
  assert.strictEqual(e[1].what, 'Severe gore, as it happens and From the Parents Guide');
  assert.strictEqual(e[1].detail, 'a shot; the fall');
  assert.deepStrictEqual(R.plan(60000, e), p);
  const blur = R.moveEnd(R.moveStart(e[2], 39000), 43000, 60000);
  const wasCut = { ...e[1], act: 'BLUR' };
  const mine = R.added(e, 50000, 60000, 'CUT');
  const after = R.plan(60000, [e[0], wasCut, blur, mine]);
  assert.deepStrictEqual(after.keep, [[0, 50000], [53000, 60000]]);
  assert.deepStrictEqual(after.blur, [[20000, 30000], [39000, 43000]]);
  assert.strictEqual(R.moveStart(e[2], 99000).start, 41300);
  assert.deepStrictEqual([R.shift(e[2], 30000, 60000).start, R.shift(e[2], 30000, 60000).end], [58500, 60000]);
  assert.deepStrictEqual(R.removed(after, [e[0], wasCut, blur, mine]).map((i) => [i.what, i.done]),
    [['darn', 'MUTED'], ['Severe gore, as it happens and From the Parents Guide', 'BLURRED'], ['Nudity', 'BLURRED'], ['Added by you', 'CUT']]);
});

console.log((failed ? 'FAILED ' : 'passed ') + (checked - failed) + ' of ' + checked);
process.exit(failed ? 1 : 0);
