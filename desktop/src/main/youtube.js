'use strict';
// The YouTube tab's videos, as on the phone (app/.../data/YouTubeData.kt and browser/YouTubeMirror.kt): searches and
// subjects from YouTube's own web API, channels followed here from their public feeds, and, when the viewer has signed
// in to YouTube in edenOS's browser, their own home feed and subscriptions, read from YouTube's website in a window
// nobody sees. Videos are never played there; they play in edenOS's browser, filtered like everything else.

const API = 'https://www.youtube.com/youtubei/v1';
const CLIENT_VERSION = '2.20250925.01.00';
const VIDEO_KEYS = new Set(['videoRenderer', 'compactVideoRenderer', 'gridVideoRenderer', 'playlistVideoRenderer']);

function text(v) {
  if (typeof v === 'string') return v;
  if (!v || typeof v !== 'object') return '';
  if (v.simpleText) return v.simpleText;
  if (v.content) return v.content;
  return Array.isArray(v.runs) ? v.runs.map((r) => r.text || '').join('') : '';
}

/** Visits every named value, however deeply it is nested. */
function walk(node, visit) {
  if (Array.isArray(node)) { for (const x of node) walk(x, visit); return; }
  if (!node || typeof node !== 'object') return;
  for (const [k, v] of Object.entries(node)) { if (v == null) continue; visit(k, v); walk(v, visit); }
}

function firstChannelId(root) {
  let found = null;
  walk(root, (k, v) => { if (!found && k === 'browseId' && typeof v === 'string' && v.startsWith('UC')) found = v; });
  return found;
}

function fromRenderer(o) {
  if (!o.videoId) return null;
  const owner = o.ownerText || o.longBylineText || o.shortBylineText;
  const views = text(o.shortViewCountText) || text(o.viewCountText);
  const age = text(o.publishedTimeText);
  return { id: o.videoId, title: text(o.title), channel: text(owner), channelId: owner ? firstChannelId(owner) : null,
    meta: [views, age].filter((x) => x).join(' · '), duration: text(o.lengthText) };
}

function fromLockup(o) {
  if (!String(o.contentType || '').includes('VIDEO') || !o.contentId) return null;
  const meta = o.metadata && o.metadata.lockupMetadataViewModel;
  if (!meta) return null;
  const rows = (((meta.metadata || {}).contentMetadataViewModel || {}).metadataRows) || [];
  const lines = rows.map((r) => (r.metadataParts || []).map((p) => text(p.text)).filter((x) => x).join(' · '));
  let duration = '';
  walk(o.contentImage || {}, (k, v) => { if (!duration && k === 'text' && typeof v === 'string' && /^\d+:\d\d(:\d\d)?$/.test(v)) duration = v; });
  return { id: o.contentId, title: text(meta.title), channel: lines[0] || '', channelId: firstChannelId(o), meta: lines.slice(1).join(' · '), duration };
}

/** Every video in what YouTube's website was given, in order, without repeats. */
function videosIn(root) {
  const out = new Map();
  walk(root, (k, v) => {
    if (typeof v !== 'object') return;
    const video = VIDEO_KEYS.has(k) ? fromRenderer(v) : k === 'lockupViewModel' ? fromLockup(v) : null;
    if (video && video.title && !out.has(video.id)) out.set(video.id, video);
  });
  return [...out.values()];
}

function unescape(s) { return s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>'); }

function create({ fetch, session, BrowserWindow, locale }) {
  async function post(endpoint, body) {
    const lang = (locale || 'en-US').split('-');
    body.context = { client: { clientName: 'WEB', clientVersion: CLIENT_VERSION, hl: lang[0] || 'en', gl: lang[1] || 'US' } };
    const res = await fetch(API + '/' + endpoint + '?prettyPrint=false', {
      method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Origin: 'https://www.youtube.com', 'X-YouTube-Client-Name': '1', 'X-YouTube-Client-Version': CLIENT_VERSION },
    });
    if (res.status !== 200) throw new Error('YouTube answered ' + res.status);
    return res.json();
  }

  async function search(query) { return videosIn(await post('search', { query })); }

  async function channelFeed(channelId) {
    const res = await fetch('https://www.youtube.com/feeds/videos.xml?channel_id=' + encodeURIComponent(channelId));
    if (res.status !== 200) throw new Error('YouTube answered ' + res.status);
    const xml = await res.text();
    const channel = (/<author>\s*<name>([^<]*)<\/name>/.exec(xml) || [])[1] || '';
    return xml.split('<entry>').slice(1).map((entry) => {
      const id = (/<yt:videoId>([^<]+)<\/yt:videoId>/.exec(entry) || [])[1];
      if (!id) return null;
      return { id, title: unescape((/<title>([^<]*)<\/title>/.exec(entry) || [])[1] || ''), channel: unescape(channel), channelId,
        meta: (/<published>([^<T]+)/.exec(entry) || [])[1] || '', duration: '' };
    }).filter((v) => v);
  }

  /** Whether edenOS's browser holds a YouTube sign-in. */
  async function signedIn() {
    const cookies = await session.cookies.get({ domain: '.youtube.com' });
    return cookies.some((c) => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID' || c.name === 'LOGIN_INFO');
  }

  /** The viewer's own YouTube page ([address]) as the website sees it, read in a window nobody sees. */
  async function own(address) {
    const w = new BrowserWindow({ show: false, width: 1280, height: 2400,
      webPreferences: { session, sandbox: true, contextIsolation: true, backgroundThrottling: false, images: false } });
    w.webContents.setAudioMuted(true);
    try {
      await Promise.race([w.loadURL(address), new Promise((r) => setTimeout(r, 15000))]);
      for (let i = 0; i < 20; i++) {
        const data = await w.webContents.executeJavaScript('window.ytInitialData ? JSON.stringify(window.ytInitialData) : ""').catch(() => '');
        if (data) return videosIn(JSON.parse(data));
        await new Promise((r) => setTimeout(r, 500));
      }
      return [];
    } finally {
      w.destroy();
    }
  }

  return { search, channelFeed, signedIn, home: () => own('https://www.youtube.com/'), subscriptions: () => own('https://www.youtube.com/feed/subscriptions') };
}

module.exports = { create, videosIn };
