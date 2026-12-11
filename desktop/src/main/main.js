'use strict';
// edenOS for Windows and Mac. One window: edenOS's own bar along the top and, under it, either Home and Settings
// (the shell, drawn by src/shell) or the web page being watched. Every page gets the phone app's own page script,
// which mutes cursing from the captions; this side answers its questions, blocks sites, and looks at the picture
// for nudity, covering it with a curtain when it is found.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const electron = require('electron');
const { app, BrowserWindow, WebContentsView, ipcMain, session, protocol, net, Menu, shell, nativeImage, Notification, dialog, safeStorage } = electron;
const store = require('./store');
const model = require('./model');
const F = require('../shared/filters');
const B = require('../shared/blocking');
const S = require('../shared/streams');
const SERVICES = require('../shared/services');
const transport = require('./transport');
const copiesModule = require('./copies');
const picturesModule = require('./pictures');
const youtubeModule = require('./youtube');
const tvModule = require('./tv');

const ROOT = path.join(__dirname, '..', '..');
const BAR = 56;
const MAC = process.platform === 'darwin';
const LIVE_HOLD_MS = 1500;
const CHECK_EVERY_MS = 300;

protocol.registerSchemesAsPrivileged([
  { scheme: 'eden', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);
app.setName('edenOS');
if (process.env.EDEN_SELFTEST) app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let win = null;
let page = null;       // the web page being watched
let curtain = null;    // drawn over the page while nudity is hidden
let detector = null;   // a hidden window that runs the detector
let mode = 'home';     // home, browse or settings: what the window shows under the bar
let htmlFullScreen = false;
let version = 1;       // goes up whenever a setting changes, so the page script reads them again
let matcher = new F.ProfanityMatcher(store.get());
let adult = null;
let widevine = 'not needed';
const notes = [];
const pages = new Map(); // what each page's script has said, by web contents id

// ---- Small helpers ----

function note(text) {
  const line = new Date().toLocaleTimeString() + '  ' + text;
  notes.push(line);
  while (notes.length > 600) notes.shift();
}

function adultSites() {
  if (adult) return adult;
  try {
    adult = new Set(fs.readFileSync(path.join(ROOT, 'src', 'shared', 'blocklist-adult.txt'), 'utf8').split(/\r?\n/).filter((l) => l.trim()));
  } catch (e) { adult = new Set(); }
  return adult;
}

function blockedWhy(address) {
  const s = store.get();
  if (!s.blockAdult && !s.blockSocial) return null;
  let host;
  try { host = new URL(address).hostname; } catch (e) { return null; }
  return B.reason(host, s.blockAdult ? adultSites() : new Set(), s.blockAdult, s.blockSocial);
}

function stateOf(contents) {
  let st = pages.get(contents.id);
  if (!st) {
    st = { pending: '', beatAt: 0, width: 0, captions: '', captionLines: 0, captionsAt: 0, positionMs: 0, lengthMs: 0, paused: true,
      stateAt: 0, hideUntil: 0, checking: false, lastFrame: null, lastSkipAt: 0,
      // What a clean copy would be made from: the video's address, its caption files, the streams the page loaded,
      // and the caption lines the page script read.
      videoSrc: '', videoFrame: '', tracks: [], manifests: [], cues: new Map() };
    pages.set(contents.id, st);
    contents.once('destroyed', () => pages.delete(contents.id));
  }
  return st;
}

function playing(st) { return Date.now() - st.beatAt < 1200; }

// ---- The eden:// addresses: the app's own pages and files ----

function serveFile(file, extraHeaders) {
  return net.fetch(pathToFileURL(file).toString()).then((res) => {
    const headers = new Headers(res.headers);
    for (const [k, v] of Object.entries(extraHeaders || {})) headers.set(k, v);
    return new Response(res.body, { status: res.status, headers });
  });
}

/** A video for the review screen, a piece at a time as the player asks, so it can jump anywhere in it. */
function serveVideo(file, request) {
  let size = 0;
  try { size = fs.statSync(file).size; } catch (e) { return new Response('', { status: 404 }); }
  const head = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cross-Origin-Resource-Policy': 'same-origin' };
  const m = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  let from = 0, to = size - 1;
  if (m) { if (!m[1] && m[2]) from = Math.max(0, size - +m[2]); else { from = +m[1] || 0; if (m[2]) to = Math.min(+m[2], size - 1); } }
  if (from > to) return new Response('', { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  const body = require('stream').Readable.toWeb(fs.createReadStream(file, { start: from, end: to }));
  return new Response(body, { status: m ? 206 : 200, headers: { ...head, 'Content-Length': String(to - from + 1),
    ...(m ? { 'Content-Range': 'bytes ' + from + '-' + to + '/' + size } : {}) } });
}

function handleEden(request) {
  const url = new URL(request.url);
  if (url.hostname === 'model') return model.installed() ? serveFile(model.file()) : new Response('', { status: 404 });
  if (url.hostname !== 'app') return new Response('', { status: 404 });
  const draftVideo = /^\/__draft\/(\d+)\.mp4$/.exec(url.pathname);
  if (draftVideo) { const d = copies && copies.draft(draftVideo[1]); return d ? serveVideo(d.video, request) : new Response('', { status: 404 }); }
  const file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!file.startsWith(ROOT)) return new Response('', { status: 403 });
  // The detector's page is kept apart from other pages so its engine may use several of the computer's cores.
  const isolated = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin' };
  return serveFile(file, isolated);
}

// ---- The window ----

function layout() {
  if (!win) return;
  const [w, h] = win.getContentSize();
  const full = htmlFullScreen;
  const bounds = full ? { x: 0, y: 0, width: w, height: h } : { x: 0, y: BAR, width: w, height: Math.max(0, h - BAR) };
  if (page) {
    page.setBounds(bounds);
    page.setVisible(mode === 'browse' || full);
  }
  if (curtain) curtain.setBounds(bounds);
}

function sendShell(channel, value) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, value);
}

function pageState() {
  if (!page) return {};
  const wc = page.webContents;
  const st = stateOf(wc);
  const url = wc.getURL();
  return {
    mode, url: url.startsWith('data:') ? '' : url, title: wc.getTitle(), loading: wc.isLoading(),
    canBack: wc.navigationHistory.canGoBack(), canForward: wc.navigationHistory.canGoForward(),
    playing: playing(st), captions: Date.now() - st.captionsAt < 15000 ? st.captions : '', hidden: Date.now() < st.hideUntil,
    language: store.get().language !== 'OFF',
    video: !!(st.videoSrc || st.manifests.length || playing(st)),
  };
}

let stateTimer = null;
function tellState() {
  if (stateTimer) return;
  stateTimer = setTimeout(() => { stateTimer = null; sendShell('page-state', pageState()); }, 60);
}

function setMode(next) {
  mode = next;
  layout();
  tellState();
  if (mode === 'browse' && page) page.webContents.focus();
}

function webPreferences() {
  return {
    partition: 'persist:web',
    preload: path.join(__dirname, '..', 'preload', 'page.js'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInSubFrames: true,
    backgroundThrottling: false,
  };
}

function navigate(text) {
  const address = B.toUrl(text, store.get().searchEngine);
  setMode('browse');
  page.webContents.loadURL(address).catch(() => { /* reported by the page itself */ });
}

/** Wires up a web page (the main one, or a pop-up allowed by Settings). */
function watchContents(wc) {
  wc.setWindowOpenHandler(({ url, disposition }) => {
    const s = store.get();
    if (blockedWhy(url)) { note('blocked a new window for ' + url); return { action: 'deny' }; }
    if (disposition === 'new-window' && s.blockPopups) { note('pop-up blocked: ' + url.slice(0, 100)); return { action: 'deny' }; }
    if (disposition === 'new-window') {
      return { action: 'allow', overrideBrowserWindowOptions: { width: 560, height: 720, autoHideMenuBar: true, webPreferences: webPreferences() } };
    }
    // Links meant for a new tab open here instead.
    setImmediate(() => page && page.webContents.loadURL(url).catch(() => {}));
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => watchContents(child.webContents));
  // While a video plays, nothing can take the viewer off its page by itself.
  wc.on('will-navigate', (event) => {
    const st = stateOf(wc);
    if (!store.get().blockPopups || !playing(st) || event.isSameDocument) return;
    let from = '', to = '';
    try { from = new URL(wc.getURL()).hostname; to = new URL(event.url).hostname; } catch (e) { return; }
    if (from && to && from !== to) {
      event.preventDefault();
      note('a redirect to ' + to + ' was stopped while the video played');
    }
  });
  wc.on('context-menu', (e, params) => {
    const items = [];
    if (params.linkURL) items.push({ label: 'Open link', click: () => page.webContents.loadURL(params.linkURL) });
    if (params.isEditable) items.push({ role: 'cut' }, { role: 'copy' }, { role: 'paste' });
    else if (params.selectionText) items.push({ role: 'copy' });
    items.push({ type: 'separator' }, { label: 'Back', enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
      { label: 'Reload', click: () => wc.reload() });
    Menu.buildFromTemplate(items).popup();
  });
}

function createPage() {
  page = new WebContentsView({ webPreferences: webPreferences() });
  page.setBackgroundColor('#0B0F0D');
  win.contentView.addChildView(page);
  const wc = page.webContents;
  watchContents(wc);
  for (const event of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) wc.on(event, tellState);
  wc.on('did-navigate', () => {
    const st = stateOf(wc);
    st.captions = ''; st.hideUntil = 0; st.videoSrc = ''; st.videoFrame = ''; st.tracks = []; st.manifests = []; st.cues = new Map();
    showCurtain(false);
  });
  wc.on('enter-html-full-screen', () => { htmlFullScreen = true; win.setFullScreen(true); layout(); });
  wc.on('leave-html-full-screen', () => { htmlFullScreen = false; win.setFullScreen(false); layout(); });
  wc.on('render-process-gone', (e, details) => note('the page stopped (' + details.reason + ')'));

  curtain = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true } });
  curtain.setBackgroundColor('#000000');
  curtain.webContents.loadURL('eden://app/src/shell/curtain.html');
  curtain.setVisible(false);
  win.contentView.addChildView(curtain);
  layout();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 800, minWidth: 720, minHeight: 480,
    backgroundColor: '#0B0F0D', title: 'edenOS', show: false,
    titleBarStyle: MAC ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 20 },
    autoHideMenuBar: true,
    icon: path.join(ROOT, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'shell.js'), contextIsolation: true, sandbox: true },
  });
  win.loadURL('eden://app/src/shell/index.html');
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => confirmQuit(e));
  win.on('resize', layout);
  win.on('enter-full-screen', layout);
  win.on('leave-full-screen', () => { if (htmlFullScreen && page) page.webContents.executeJavaScript('document.exitFullscreen && document.exitFullscreen()').catch(() => {}); });
  win.on('closed', () => { win = null; page = null; curtain = null; if (detector) detector.destroy(); detector = null; });
  createPage();
}

// ---- Nudity: a look at the picture several times a second ----

let curtainShown = false;
function showCurtain(on, frame) {
  if (!curtain) return;
  on = on && (mode === 'browse' || htmlFullScreen);
  if (on) {
    const style = store.get().hideStyle;
    const image = style === 'blur' && frame ? 'data:image/jpeg;base64,' + frame.toString('base64') : '';
    curtain.webContents.executeJavaScript('window.show && show(' + JSON.stringify(image) + ')').catch(() => {});
  }
  if (curtainShown === on) return;
  curtainShown = on;
  curtain.setVisible(on);
  tellState();
}

let detectorReady = null;
let detectorOk = false; // the detector is running and answering
let checks = 0; // pictures looked at, for the self-test
const waiting = new Map();
let frameId = 0;

function startDetector() {
  if (detector || !model.installed()) return detectorReady;
  detector = new BrowserWindow({
    show: false, width: 400, height: 400,
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'detector.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  detectorReady = new Promise((resolve) => {
    const done = (ok) => { ipcMain.removeAllListeners('detector-ready'); resolve(ok); };
    ipcMain.on('detector-ready', (e, ok, info) => { note('nudity detection: ' + (ok ? 'ready' : 'could not start') + (info ? ' (' + info + ')' : '')); detectorOk = !!ok; done(ok); });
    setTimeout(() => done(false), 60000);
  });
  detector.loadURL('eden://app/src/detector/detector.html');
  detector.on('closed', () => { detector = null; detectorReady = null; detectorOk = false; });
  return detectorReady;
}

ipcMain.on('detector-level', (e, id, level) => {
  const w = waiting.get(id);
  if (w) { waiting.delete(id); w(level); }
});

function detect(jpeg, faces) {
  return new Promise((resolve) => {
    const id = ++frameId;
    waiting.set(id, resolve);
    detector.webContents.send('detector-frame', id, jpeg, faces);
    setTimeout(() => { if (waiting.delete(id)) resolve(0); }, 3000);
  });
}

async function checkPicture() {
  if (!page || !win) return;
  const wc = page.webContents;
  const st = stateOf(wc);
  const s = store.get();
  const now = Date.now();
  if (st.hideUntil && now >= st.hideUntil) { st.hideUntil = 0; showCurtain(false); }
  if (s.nudity === 'OFF' || !model.installed() || !playing(st) || st.width < 0.15 || st.checking || wc.isDestroyed()) return;
  if (!detector) { startDetector(); return; }
  if (!(await detectorReady)) return;
  st.checking = true;
  try {
    const image = await wc.capturePage();
    if (image.isEmpty()) return;
    const small = image.resize({ width: 320, quality: 'good' });
    const jpeg = small.toJPEG(75);
    st.lastFrame = jpeg;
    const level = await detect(jpeg, s.testBlurUntil > now);
    checks++;
    const strict = { OFF: Infinity, LOW: 3, MEDIUM: 2, HIGH: 1 }[s.nudity];
    if (level >= strict) {
      if (!st.hideUntil) note('nudity found (level ' + level + ') at ' + Math.round(st.positionMs / 1000) + ' s: hidden');
      st.hideUntil = Date.now() + LIVE_HOLD_MS;
      if (s.nudityAction === 'SKIP' && Date.now() - st.lastSkipAt > 1200) { st.pending = 'skip:3'; st.lastSkipAt = Date.now(); }
    }
    if (Date.now() < st.hideUntil) showCurtain(true, jpeg);
  } catch (e) {
    // The page went away while it was being looked at.
  } finally {
    st.checking = false;
  }
}

// ---- What the page script asks (the same questions as on the phone) ----

const bridge = {
  version: () => version,
  scout: () => false,
  config: () => {
    const s = store.get();
    return JSON.stringify({ version, language: s.language !== 'OFF', showCaptions: s.showCaptions, strict: s.silentWithoutCaptions, tags: [],
      pictures: s.nudity !== 'OFF' && s.checkPictures !== false && model.installed() });
  },
  cueWindows: (wc, lines) => {
    try {
      const cues = JSON.parse(lines).map((l) => ({ start: Number(l[0]), end: Number(l[1]), text: String(l[2]) }));
      return JSON.stringify(F.muteRanges(cues, matcher).map((r) => [r.start, r.end]));
    } catch (e) { note('could not work out when to mute: ' + e); return '[]'; }
  },
  captionCues: (wc, file) => {
    if (!F.recognises(file)) return '[]';
    try { return JSON.stringify(F.parseCaptions(file).map((c) => [c.start, c.end, c.text])); } catch (e) { note('could not read a caption file: ' + e); return '[]'; }
  },
  spans: (wc, text) => JSON.stringify(matcher.find(text).map((m) => [m.start, m.end])),
  captionState: (wc, kind, lines) => {
    const st = stateOf(wc);
    if (kind !== st.captions) note('captions for this video: ' + kind + (lines > 0 ? ' (' + lines + ' lines so far)' : ''));
    st.captions = kind; st.captionLines = lines; st.captionsAt = Date.now();
    tellState();
  },
  beat: (wc, positionMs, width) => {
    const st = stateOf(wc);
    const was = playing(st);
    st.beatAt = Date.now(); st.width = width; st.positionMs = positionMs;
    if (!was) tellState();
  },
  state: (wc, positionMs, lengthMs, paused) => {
    const st = stateOf(wc);
    st.positionMs = positionMs; st.lengthMs = lengthMs; st.paused = paused; st.stateAt = Date.now();
  },
  command: (wc) => { const st = stateOf(wc); const c = st.pending; st.pending = ''; return c; },
  bestQuality: () => true,
  fullPicture: () => false,
  note: (wc, text) => { note(String(text)); },
  // The address of the video being watched, and of English caption files given with it (as a JSON list).
  source: (wc, address, captions, frame) => {
    const st = stateOf(mainContents(wc));
    st.videoSrc = String(address || '');
    st.videoFrame = String(frame || '');
    try { st.tracks = JSON.parse(captions).filter((c) => /^https?:/.test(c)); } catch (e) { st.tracks = []; }
    tellState();
  },
  // The pictures on the page, as [[key, address, page], ...]: answers {key: "ok" | "hide" | "wait"}.
  pictures: (wc, list) => (pictureChecker ? pictureChecker.ask(String(list)) : '{}'),
  // A stream's manifest the page loaded: kept, with whether it may be saved, for a clean copy.
  manifest: (wc, kind, address, text, frame) => {
    if (!/^https?:/.test(String(address))) return;
    const st = stateOf(mainContents(wc));
    text = String(text || '');
    const master = kind === 'dash' || S.hlsIsMaster(text);
    st.manifests = st.manifests.filter((m) => m.address !== address);
    st.manifests.push({ kind: String(kind), address: String(address), master, refusal: S.refusal(text), frame: String(frame || '') });
    while (st.manifests.length > 12) st.manifests.shift();
    tellState();
  },
  // Caption lines with times, as [[startMs, endMs, "text"], ...], kept for a clean copy.
  copyCues: (wc, lines) => {
    const st = stateOf(mainContents(wc));
    try {
      for (const l of JSON.parse(lines)) if (st.cues.size < 30000) st.cues.set(l[0] + '|' + l[2], [Number(l[0]), Number(l[1]), String(l[2])]);
    } catch (e) { /* not lines after all */ }
  },
};

/** A frame's reports go with the page it is in, which is what the viewer is watching. */
function mainContents(wc) { return page && !page.webContents.isDestroyed() ? page.webContents : wc; }

ipcMain.on('bridge', (event, method, ...args) => {
  const fn = bridge[method];
  let value = '';
  try {
    if (fn) value = ['version', 'scout', 'config', 'bestQuality', 'fullPicture'].includes(method) ? fn() : fn(event.sender, ...args);
  } catch (e) { note('the filter hit a problem: ' + e); }
  event.returnValue = value === undefined ? '' : value;
});

let pageScript = null;
ipcMain.on('page-script', (event) => {
  if (pageScript == null) {
    try { pageScript = fs.readFileSync(path.join(ROOT, 'src', 'shared', 'page', 'safewatch.js'), 'utf8'); } catch (e) { pageScript = ''; }
  }
  event.returnValue = pageScript;
});

// ---- Clean copies and Superclean ----

let worker = null;
let workerReady = null;
const sheetsWaiting = new Map();
let sheetId = 0;

/** A hidden window that puts pictures together into sheets for Claude. */
function startWorker() {
  if (worker && !worker.isDestroyed()) return workerReady;
  worker = new BrowserWindow({
    show: false, width: 300, height: 300,
    webPreferences: { preload: path.join(__dirname, '..', 'preload', 'worker.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  workerReady = new Promise((resolve) => {
    ipcMain.removeAllListeners('worker-ready');
    ipcMain.once('worker-ready', () => resolve(true));
    setTimeout(() => resolve(false), 30000);
  });
  worker.loadURL('eden://app/src/worker/worker.html');
  worker.on('closed', () => { worker = null; workerReady = null; });
  return workerReady;
}

ipcMain.on('worker-done', (e, id, jpeg) => {
  const w = sheetsWaiting.get(id);
  if (w) { sheetsWaiting.delete(id); w(jpeg ? Buffer.from(jpeg) : null); }
});

async function sheet(jpegs, labels, across, down) {
  if (!(await startWorker())) throw new Error('the picture sheets could not be made');
  return new Promise((resolve, reject) => {
    const id = ++sheetId;
    sheetsWaiting.set(id, (jpeg) => (jpeg ? resolve(jpeg) : reject(new Error('a picture sheet could not be made'))));
    worker.webContents.send('worker-sheet', id, jpegs.map((j) => new Uint8Array(j)), labels, across, down);
  });
}

/** The Claude key, kept encrypted by the computer's own key store where it has one. */
function claudeKey() {
  const s = store.get();
  if (s.claudeKeyEnc) {
    try { return safeStorage.decryptString(Buffer.from(s.claudeKeyEnc, 'base64')); } catch (e) { return ''; }
  }
  return s.claudeKey || '';
}

function setClaudeKey(key) {
  key = String(key || '').trim();
  if (key && safeStorage.isEncryptionAvailable()) store.set({ claudeKeyEnc: safeStorage.encryptString(key).toString('base64'), claudeKey: '' });
  else store.set({ claudeKey: key, claudeKeyEnc: '' });
}

/** The settings as the shell sees them: never the key itself, only whether there is one. */
function shellSettings() {
  const s = store.get();
  const out = { ...s, hasKey: !!claudeKey() };
  delete out.claudeKey;
  delete out.claudeKeyEnc;
  return out;
}

// The request headers each site's player sent for its videos, to send the same when the video is downloaded.
const mediaHeaders = new Map();
const SKIP_HEADERS = /^(cookie|range|host|content-length|accept-encoding|connection|if-range|if-none-match|if-modified-since|priority)$/i;

let copies = null;

function notify(title, body) {
  try { if (Notification.isSupported()) new Notification({ title, body, icon: path.join(ROOT, 'build', 'icon.png') }).show(); } catch (e) { /* no notices */ }
}

let pictureChecker = null;

/** Checks the pictures on web pages with the same detector, fetched with the browser's own sign-ins. */
function setUpPictures() {
  const web = session.fromPartition('persist:web');
  const pictureNet = transport.electron(web);
  pictureChecker = picturesModule.create({
    ready: () => {
      if (store.get().nudity === 'OFF' || !model.installed()) return false;
      if (!detector) startDetector();
      return detectorOk;
    },
    detect: (jpeg) => detect(jpeg, false),
    hides: (level) => level >= ({ OFF: Infinity, LOW: 3, MEDIUM: 2, HIGH: 1 }[store.get().nudity] || 2),
    fetch: async (address, pageAddress) => {
      const headers = { 'User-Agent': web.getUserAgent(), Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' };
      if (/^https?:/.test(pageAddress)) headers.Referer = pageAddress;
      let res = null;
      const timer = new Promise((r) => setTimeout(() => r(null), 10000));
      try {
        res = await Promise.race([pictureNet.open({ url: address, headers, from: 0, length: -1 }), timer]);
        if (!res || res.status < 200 || res.status > 299) { if (res && res.abort) res.abort(); return null; }
        const chunks = [];
        let n = 0;
        for await (const c of res.body) { n += c.length; if (n > picturesModule.MAX_BYTES) { res.abort(); return null; } chunks.push(c); }
        return Buffer.concat(chunks);
      } catch (e) { return null; }
    },
    shrink: (bytes) => {
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty()) return null;
      const { width, height } = image.getSize();
      const scale = Math.min(1, picturesModule.SIZE / Math.max(width, height));
      return (scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }) : image).toJPEG(82);
    },
    note,
  });
}

function setUpCopies() {
  const web = session.fromPartition('persist:web');
  copies = copiesModule.create({
    dataDir: app.getPath('userData'),
    videosDir: path.join(app.getPath('videos'), 'edenOS'),
    transport: transport.electron(web),
    settings: () => ({ ...store.get(), claudeKey: claudeKey() }),
    saveSettings: (patch) => store.set(patch),
    detector: async () => { if (!model.installed()) return false; startDetector(); return !!(await detectorReady); },
    detect: (jpeg) => detect(jpeg, false),
    sheet,
    note,
    notify,
    changed: () => sendShell('copies', copies.state()),
    cookies: async (url) => (await web.cookies.get({ url })).map((c) => c.name + '=' + c.value).join('; '),
    fetch: (url, init) => net.fetch(url, init),
  });
  copies.checkInterrupted();
  try { copies.prune(); } catch (e) { /* tried again after the next copy */ }
}

/** What could be made into a clean copy from the page being watched, or why nothing can: { source } or { why }. */
function cleanSource() {
  if (!page) return { why: 'Start the video first, then tap Superclean.' };
  const wc = page.webContents;
  const st = stateOf(wc);
  const url = wc.getURL();
  let host = '';
  try { host = new URL(url).hostname; } catch (e) { /* none */ }
  const title = (wc.getTitle() || 'Video').replace(/\s+[-|–]\s+[^-|–]+$/, '').trim() || 'Video';
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(host)) return { why: 'YouTube videos cannot be saved.' };
  const service = SERVICES.find((x) => host === x.domain || host.endsWith('.' + x.domain));
  if (service) return { why: service.name + ' locks its videos so they cannot be saved.' };
  const captions = st.tracks.slice();
  if (st.cues.size) {
    const lines = [...st.cues.values()].sort((a, b) => a[0] - b[0]);
    const stamp = (ms) => { ms = Math.max(0, ms); return [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60].map((n) => String(n).padStart(2, '0')).join(':') + '.' + String(ms % 1000).padStart(3, '0'); };
    const file = path.join(app.getPath('userData'), 'clean-captions-' + Date.now() + '.vtt');
    try {
      fs.writeFileSync(file, 'WEBVTT\n\n' + lines.map(([a, b, t]) => stamp(a) + ' --> ' + stamp(b) + '\n' + t).join('\n\n') + '\n');
      captions.push(file);
    } catch (e) { /* without the lines read */ }
  }
  const headersFor = (address) => {
    if (mediaHeaders.has(address)) return mediaHeaders.get(address);
    let h = '';
    try { h = new URL(address).host; } catch (e) { return {}; }
    const same = [...mediaHeaders.entries()].filter(([k]) => { try { return new URL(k).host === h; } catch (e) { return false; } }).pop();
    return same ? same[1] : {};
  };
  const agent = wc.getUserAgent();
  const referrer = /^https?:/.test(st.videoFrame) ? st.videoFrame : url;
  const key = url.split('#')[0];
  const src = st.videoSrc;
  if (/^https?:/.test(src) && !S.streamKind(src) && S.isWholeFile(src)) {
    return { source: { title, key, address: src, captions, referrer, stream: '', agent, headers: headersFor(src) } };
  }
  if (S.streamKind(src)) return { source: { title, key, address: src, captions, referrer, stream: S.streamKind(src), agent, headers: headersFor(src) } };
  const manifest = st.manifests.filter((m) => m.master).pop() || st.manifests[st.manifests.length - 1];
  if (manifest) {
    if (manifest.refusal) return { why: manifest.refusal };
    return { source: { title, key, address: manifest.address, captions, referrer: /^https?:/.test(manifest.frame) ? manifest.frame : referrer,
      stream: manifest.kind, agent, headers: headersFor(manifest.address) } };
  }
  if (!src) return { why: 'Start the video first, then tap Superclean.' };
  return { why: "The video's source could not be found on this page. Start it playing, then try again." };
}

const guides = new Map(); // Parents Guides looked up this session, by title

// ---- Send to TV ----

let tvs = null;

function registerTv() {
  // The TV is on the home network, so it is reached directly, not through any proxy.
  tvs = tvModule.create({ fetch: globalThis.fetch, note });
  ipcMain.handle('tv-find', () => tvs.find(3500));
  ipcMain.handle('tv-play', async (e, id, device) => {
    const c = copies.find(id);
    if (!c) return { error: 'That copy is no longer on this computer.' };
    try { await tvs.play(device, c.file, c.title); return { ok: true }; } catch (err) { note('TV: ' + err.message); return { error: err.message }; }
  });
  ipcMain.handle('tv-control', (e, action) => tvs.control(String(action)));
  ipcMain.handle('tv-state', () => tvs.state());
}

// ---- The YouTube tab ----

let youtube = null;

function registerYouTube() {
  const web = session.fromPartition('persist:web');
  youtube = youtubeModule.create({ fetch: (u, i) => web.fetch(u, i), session: web, BrowserWindow, locale: app.getLocale() });
  const safe = (fn) => async (...args) => { try { return { videos: await fn(...args) }; } catch (e) { note('YouTube: ' + e.message); return { error: 'YouTube could not be reached.' }; } };
  ipcMain.handle('yt-search', (e, q) => safe(youtube.search)(String(q)));
  ipcMain.handle('yt-channel', (e, id) => safe(youtube.channelFeed)(String(id)));
  ipcMain.handle('yt-own', (e, kind) => safe(kind === 'subscriptions' ? youtube.subscriptions : youtube.home)());
  ipcMain.handle('yt-signed-in', () => youtube.signedIn().catch(() => false));
  ipcMain.handle('yt-follow', (e, id, name, on) => {
    const now = { ...(store.get().ytFollowing || {}) };
    if (on) now[id] = name; else delete now[id];
    store.set({ ytFollowing: now });
    return now;
  });
  // Thumbnails and other pictures edenOS shows itself are checked like those on web pages.
  ipcMain.handle('pictures-ask', (e, list) => (pictureChecker ? JSON.parse(pictureChecker.ask(JSON.stringify(list))) : {}));
  ipcMain.handle('pictures-on', () => { const s = store.get(); return s.nudity !== 'OFF' && s.checkPictures !== false && model.installed(); });
}

function registerCopies() {
  ipcMain.handle('copies', () => copies.state());
  ipcMain.handle('copy-source', () => cleanSource());
  ipcMain.handle('copy-link', (e, address) => {
    address = String(address || '').trim();
    if (!/^https?:\/\//.test(address)) return { why: 'Paste the video’s own web address, starting with https://' };
    let name = 'Video';
    try { name = decodeURIComponent(new URL(address).pathname.split('/').pop() || 'Video').replace(/\.[a-z0-9]+$/i, '') || 'Video'; } catch (e) { /* a plain name */ }
    return { source: { title: name, key: address, address, captions: [], referrer: '', stream: S.streamKind(address), agent: session.fromPartition('persist:web').getUserAgent(), headers: {} } };
  });
  ipcMain.handle('copy-start', (e, source) => {
    try { copies.start(source); return null; } catch (err) { return err.message; }
  });
  ipcMain.handle('copy-stop', () => copies.stop());
  ipcMain.handle('draft-get', (e, id) => { const d = copies.draft(id); return d && { id: d.id, title: d.title, durationMs: d.durationMs, edits: d.edits, notes: d.notes }; });
  ipcMain.handle('draft-save', (e, id, edits) => { copies.saveEdits(id, edits); return true; });
  ipcMain.handle('draft-finalize', (e, id, edits) => { try { if (edits) copies.saveEdits(id, edits); copies.finalize(id); return null; } catch (err) { return err.message; } });
  ipcMain.handle('draft-drop', (e, id) => copies.dropDraft(id));
  ipcMain.handle('review-open', () => setMode('review'));
  ipcMain.handle('copy-retry', () => copies.retry());
  ipcMain.handle('copy-remove', (e, id) => copies.remove(id));
  ipcMain.handle('copy-removed', (e, id) => copies.removed(id));
  ipcMain.handle('copy-play', (e, id) => { const c = copies.find(id); if (c) shell.openPath(c.file); });
  ipcMain.handle('copy-show', (e, id) => { const c = copies.find(id); if (c) shell.showItemInFolder(c.file); });
  ipcMain.handle('copy-cover', (e, id) => {
    const c = copies.find(id);
    try { return c && c.cover ? 'data:image/jpeg;base64,' + fs.readFileSync(c.cover).toString('base64') : ''; } catch (err) { return ''; }
  });
  ipcMain.handle('copy-again', (e, id) => { const c = copies.find(id); return c ? c.source : null; });
  ipcMain.handle('copies-folder', () => { fs.mkdirSync(path.join(app.getPath('videos'), 'edenOS'), { recursive: true }); shell.openPath(path.join(app.getPath('videos'), 'edenOS')); });
  ipcMain.handle('guide', async (e, title, pageAddress, fresh) => {
    if (!fresh && guides.has(title)) return guides.get(title);
    if (!claudeKey()) return { error: 'Add a Claude key in Settings > Superclean first.' };
    try {
      const found = await copies.lookUpGuide(title, pageAddress || '');
      const answer = { guide: found };
      guides.set(title, answer);
      note('parents guide for ' + title + ': ' + found.sections.reduce((n, x) => n + x.items.length, 0) + ' moments listed');
      return answer;
    } catch (err) { return { error: err.message }; }
  });
  ipcMain.handle('superclean-lists', () => {
    const SC = require('../shared/superclean');
    return { groups: SC.GROUPS, choices: SC.CHOICES, presets: SC.PRESETS, defaults: SC.DEFAULT, language: SC.LANGUAGE.map((c) => c.id),
      costPerHour: SC.costText(3600000, store.get().claudeModel) };
  });
  ipcMain.handle('key-set', (e, key) => { setClaudeKey(key); version++; sendShell('settings', shellSettings()); return true; });
  ipcMain.handle('key-test', async (e, key) => copies.testKey(key ? String(key).trim() : '', ''));
}

// ---- What the shell asks ----

const iconCache = new Map();
async function iconFor(host) {
  if (iconCache.has(host)) return iconCache.get(host);
  const folder = path.join(app.getPath('userData'), 'icons');
  const saved = path.join(folder, host.replace(/[^a-z0-9.-]/gi, '_') + '.png');
  try {
    const stat = fs.statSync(saved);
    if (Date.now() - stat.mtimeMs < 30 * 86400000) {
      const url = 'data:image/png;base64,' + fs.readFileSync(saved).toString('base64');
      iconCache.set(host, url);
      return url;
    }
  } catch (e) { /* not saved yet */ }
  // The picture each site offers for saving it to a phone's home screen, then the site's largest icon.
  const tries = ['https://' + host + '/apple-touch-icon.png', 'https://www.google.com/s2/favicons?domain=' + host + '&sz=256'];
  for (const address of tries) {
    try {
      const res = await net.fetch(address);
      if (!res.ok || !(res.headers.get('content-type') || 'image').startsWith('image')) continue;
      const bytes = Buffer.from(await res.arrayBuffer());
      const image = nativeImage.createFromBuffer(bytes);
      if (image.isEmpty() || image.getSize().width < 48) continue;
      const png = image.toPNG();
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(saved, png);
      const url = 'data:image/png;base64,' + png.toString('base64');
      iconCache.set(host, url);
      return url;
    } catch (e) { /* try the next */ }
  }
  iconCache.set(host, '');
  return '';
}

function settingsChanged(values, patch) {
  matcher = new F.ProfanityMatcher(values);
  version++;
  sendShell('settings', shellSettings());
  if ('nudity' in patch && values.nudity !== 'OFF') model.ensure();
}

function registerShell() {
  ipcMain.handle('home', () => setMode('home'));
  ipcMain.handle('settings-open', () => setMode('settings'));
  ipcMain.handle('superclean-open', () => setMode('superclean'));
  ipcMain.handle('youtube-open', () => setMode('youtube'));
  ipcMain.handle('browse', () => setMode('browse'));
  ipcMain.handle('navigate', (e, text) => navigate(text));
  ipcMain.handle('back', () => { const h = page.webContents.navigationHistory; if (h.canGoBack()) h.goBack(); });
  ipcMain.handle('forward', () => { const h = page.webContents.navigationHistory; if (h.canGoForward()) h.goForward(); });
  ipcMain.handle('reload', () => (page.webContents.isLoading() ? page.webContents.stop() : page.webContents.reload()));
  ipcMain.handle('state', () => pageState());
  ipcMain.handle('settings-get', () => shellSettings());
  ipcMain.handle('settings-set', (e, patch) => { delete patch.claudeKey; delete patch.claudeKeyEnc; store.set(patch); return shellSettings(); });
  ipcMain.handle('words', () => F.WORDS.map((g) => ({ id: g.id, label: g.label, level: g.level, blasphemy: !!g.blasphemy })));
  ipcMain.handle('words-muted', () => {
    const s = F.settingsFrom(store.get());
    return Object.fromEntries(F.WORDS.map((g) => [g.id, F.mutes(s, g)]));
  });
  ipcMain.handle('services', () => SERVICES);
  ipcMain.handle('icon', (e, host) => iconFor(host));
  ipcMain.handle('model', () => model.status());
  ipcMain.handle('model-get', () => model.ensure());
  ipcMain.handle('report', () => notes.join('\n'));
  ipcMain.handle('report-clear', () => { notes.length = 0; });
  ipcMain.handle('check-pin', (e, pin) => pin === store.get().pin);
  ipcMain.handle('about', () => ({ version: app.getVersion(), widevine, platform: process.platform }));
  ipcMain.handle('test-blur', () => { store.set({ testBlurUntil: Date.now() + 120000 }); });
  ipcMain.handle('open-outside', (e, url) => { if (/^https:\/\//.test(url)) shell.openExternal(url); });
}

// ---- The web session: blocking, safe search, permissions ----

function setUpWebSession() {
  const web = session.fromPartition('persist:web');
  // Sites see an ordinary Chrome, as on the phone they see the phone's browser.
  web.setUserAgent(web.getUserAgent().replace(/\s(Electron|edenOS|edenos-desktop)\/\S+/g, ''));
  web.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (details, callback) => {
    const why = blockedWhy(details.url);
    if (why) {
      callback({ cancel: true });
      if (details.resourceType === 'mainFrame' && details.webContents) {
        let host = '';
        try { host = new URL(details.url).hostname; } catch (e) { /* shown blank */ }
        note('blocked ' + host + ' (' + why + ')');
        const wc = details.webContents;
        setImmediate(() => { if (!wc.isDestroyed()) wc.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(B.blockedPage(host, why))); });
      }
      return;
    }
    if (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame') {
      const safe = B.safeSearch(details.url);
      if (safe) return callback({ redirectURL: safe });
    }
    callback({});
  });
  // The headers each player sends for its video, so a download asks exactly as the player did.
  web.webRequest.onSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (details) => {
    const isMedia = details.resourceType === 'media' || /\.(m3u8|mpd|mp4|webm|m4v|mov)(\?|$)/i.test(details.url);
    if (!isMedia) return;
    const kept = {};
    for (const [k, v] of Object.entries(details.requestHeaders || {})) if (!SKIP_HEADERS.test(k)) kept[k] = v;
    mediaHeaders.delete(details.url);
    mediaHeaders.set(details.url, kept);
    while (mediaHeaders.size > 60) mediaHeaders.delete(mediaHeaders.keys().next().value);
  });
  const allowed = new Set(['fullscreen', 'mediaKeySystem', 'clipboard-sanitized-write', 'pointerLock', 'keyboardLock', 'speaker-selection']);
  web.setPermissionRequestHandler((wc, permission, callback) => callback(allowed.has(permission)));
  web.setPermissionCheckHandler((wc, permission) => allowed.has(permission));
}

// ---- Menus and keys ----

function setUpMenu() {
  const send = (what) => () => sendShell('key', what);
  const template = [
    ...(MAC ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [{ label: 'Home', accelerator: 'CmdOrCtrl+H', click: send('home') },
      { label: 'Open address', accelerator: 'CmdOrCtrl+L', click: send('address') },
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: send('settings') }, { type: 'separator' }, MAC ? { role: 'close' } : { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Back', accelerator: MAC ? 'Cmd+[' : 'Alt+Left', click: () => page && page.webContents.navigationHistory.canGoBack() && page.webContents.navigationHistory.goBack() },
      { label: 'Forward', accelerator: MAC ? 'Cmd+]' : 'Alt+Right', click: () => page && page.webContents.navigationHistory.canGoForward() && page.webContents.navigationHistory.goForward() },
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => page && page.webContents.reload() },
      { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- Start ----

app.whenReady().then(async () => {
  protocol.handle('eden', handleEden);
  setUpWebSession();
  setUpMenu();
  registerShell();
  registerCopies();
  registerYouTube();
  registerTv();
  setUpCopies();
  setUpPictures();
  store.onChange(settingsChanged);
  model.onChange((s) => { sendShell('model', s); if (s === 'ready') startDetector(); });
  createWindow();
  setInterval(checkPicture, CHECK_EVERY_MS);
  setInterval(tellState, 2000);
  if (store.get().nudity !== 'OFF') model.ensure();
  if (process.env.EDEN_SELFTEST) {
    require('./selftest')(() => ({ win, page: () => page, navigate, setMode, notes, shellKey: (k) => sendShell('key', k), checks: () => checks, store, curtain: () => curtain, pageState }));
  }
  // The paid services' videos are locked (DRM): Widevine, the module that plays them, is fetched by Electron for
  // Content Security the first time. It plays them as any browser would; nothing is unlocked by edenOS.
  if (electron.components) {
    widevine = 'getting ready';
    electron.components.whenReady()
      .then(() => { widevine = 'ready'; note('protected video: ready'); })
      .catch((e) => { widevine = 'not available'; note('protected video could not be set up: ' + e); });
  }
});

// Closing edenOS while a clean copy is being made stops it; asked first.
let quitting = false;
function confirmQuit(e) {
  if (quitting || !copies || !copies.busy() || !win) return;
  const answer = dialog.showMessageBoxSync(win, { type: 'question', buttons: ['Keep making it', 'Quit anyway'], defaultId: 0, cancelId: 0,
    message: 'A clean copy is being made', detail: 'Quitting stops it. What was downloaded is kept for two days, so Try again carries on from there.' });
  if (answer === 0) { e.preventDefault(); return; }
  quitting = true;
  copies.stop();
}
app.on('before-quit', confirmQuit);

app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!win) createWindow(); });
