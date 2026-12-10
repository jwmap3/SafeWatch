'use strict';
// Send to TV, as on the phone (core/.../tv/TvLink.kt and FileServer.kt, app/.../tv/TvFinder.kt): finds the smart
// TVs on the home network that can play a video by themselves (Samsung, LG, Sony and the like, through the standard
// home-media protocol, DLNA), and has one play a clean copy, which it fetches from this computer. Only the copy's
// own secret address is answered, so nothing else on the computer can be asked for.

const fs = require('fs');
const os = require('os');
const http = require('http');
const dgram = require('dgram');
const crypto = require('crypto');

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;
const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AV_TRANSPORT = 'urn:schemas-upnp-org:service:AVTransport:1';
const RENDERING = 'urn:schemas-upnp-org:service:RenderingControl:1';
const DLNA_FLAGS = 'DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';

const escape = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unescape = (t) => String(t).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function question(target) {
  return 'M-SEARCH * HTTP/1.1\r\nHOST: ' + SSDP_ADDRESS + ':' + SSDP_PORT + '\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ' + target + '\r\n\r\n';
}

function headers(answer) {
  const out = {};
  for (const line of answer.split(/\r?\n/).slice(1)) {
    const at = line.indexOf(':');
    if (at > 0) out[line.slice(0, at).trim().toUpperCase()] = line.slice(at + 1).trim();
  }
  return out;
}

/** A TV's description: its name and where its playback and sound controls are; null when it cannot play. */
function fromDescription(xml, location) {
  const tag = (text, name) => { const m = new RegExp('<(?:\\w+:)?' + name + '>([\\s\\S]*?)</(?:\\w+:)?' + name + '>', 'i').exec(text); return m ? m[1].trim() : ''; };
  const base = tag(xml, 'URLBase') || location;
  const name = unescape(tag(xml, 'friendlyName') || tag(xml, 'modelName') || 'TV');
  let transport = '';
  let rendering = '';
  for (const m of xml.matchAll(/<(?:\w+:)?service>([\s\S]*?)<\/(?:\w+:)?service>/gi)) {
    const type = tag(m[1], 'serviceType');
    const control = tag(m[1], 'controlURL');
    if (!control) continue;
    let url;
    try { url = new URL(unescape(control), base).toString(); } catch (e) { continue; }
    if (type.startsWith('urn:schemas-upnp-org:service:AVTransport:') && !transport) transport = url;
    if (type.startsWith('urn:schemas-upnp-org:service:RenderingControl:') && !rendering) rendering = url;
  }
  if (!transport) return null;
  let host = '';
  try { host = new URL(location).hostname; } catch (e) { /* none */ }
  return { name, location, host, controlUrl: transport, renderingUrl: rendering };
}

function metadata(videoUrl, title) {
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
    'xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/"><item id="0" parentID="-1" restricted="1"><dc:title>' + escape(title) +
    '</dc:title><upnp:class>object.item.videoItem</upnp:class><res protocolInfo="http-get:*:video/mp4:' + DLNA_FLAGS + '">' +
    escape(videoUrl) + '</res></item></DIDL-Lite>';
}

function envelope(action, args, service) {
  return '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
    's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:' + action + ' xmlns:u="' + service + '"><InstanceID>0</InstanceID>' +
    args.map(([k, v]) => '<' + k + '>' + escape(v) + '</' + k + '>').join('') + '</u:' + action + '></s:Body></s:Envelope>';
}

function clockText(ms) {
  const s = Math.floor(ms / 1000);
  return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function clockMs(text) {
  const p = String(text).trim().split(':');
  if (p.length !== 3 || p.some((x) => !/^\d+(\.\d+)?$/.test(x))) return null;
  return Math.round((+p[0] * 3600 + +p[1] * 60 + parseFloat(p[2])) * 1000);
}

/** This computer's address on the same network as the TV, which the TV uses to fetch the copy. */
function addressFor(tvHost) {
  const all = [];
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === 'IPv4' && !a.internal) all.push(a);
  const toNumber = (ip) => ip.split('.').reduce((n, x) => (n << 8) + (+x), 0) >>> 0;
  if (tvHost && /^\d+\.\d+\.\d+\.\d+$/.test(tvHost)) {
    const same = all.find((a) => ((toNumber(a.address) & toNumber(a.netmask)) >>> 0) === ((toNumber(tvHost) & toNumber(a.netmask)) >>> 0));
    if (same) return same.address;
  }
  return all.length ? all[0].address : null;
}

/** [fetch] is how the TV's controls are reached (Electron's net.fetch in the app). */
function create({ fetch, note }) {
  const say = note || (() => {});

  async function get(url, ms) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms || 4000);
    try { const r = await fetch(url, { signal: c.signal }); if (r.status < 200 || r.status > 299) throw new Error(url + ' answered ' + r.status); return await r.text(); }
    finally { clearTimeout(t); }
  }

  async function call(device, action, args, service, url, ms) {
    service = service || AV_TRANSPORT;
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), ms || 6000);
    try {
      const r = await fetch(url || device.controlUrl, { method: 'POST', signal: c.signal, body: envelope(action, args || [], service),
        headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: '"' + service + '#' + action + '"' } });
      const answer = await r.text();
      if (r.status < 200 || r.status > 299) {
        const reason = (/<errorDescription>([^<]*)<\/errorDescription>/.exec(answer) || [])[1];
        throw new Error('The TV refused ' + action + (reason ? ': ' + reason : ' (' + r.status + ')'));
      }
      return answer;
    } finally { clearTimeout(t); }
  }

  /** Asks the network for TVs and waits [waitMs] for answers. Roku cannot play a file this way, so it is left out. */
  function find(waitMs) {
    waitMs = waitMs || 3500;
    return new Promise((resolve) => {
      const places = new Set();
      let socket;
      try { socket = dgram.createSocket({ type: 'udp4', reuseAddr: true }); } catch (e) { resolve([]); return; }
      socket.on('message', (msg) => {
        const h = headers(msg.toString());
        if ((h.ST || '').toLowerCase().includes('roku') || (h.SERVER || '').toLowerCase().includes('roku')) return;
        if (h.LOCATION) places.add(h.LOCATION);
      });
      socket.on('error', () => { /* answered with what came */ });
      socket.bind(0, () => {
        const ask = () => { try { socket.send(Buffer.from(question(RENDERER)), SSDP_PORT, SSDP_ADDRESS); } catch (e) { /* no network */ } };
        ask();
        setTimeout(ask, 1000);
      });
      setTimeout(async () => {
        try { socket.close(); } catch (e) { /* closed */ }
        const found = await Promise.all([...places].map(async (location) => {
          try { return fromDescription(await get(location, 4000), location); } catch (e) { return null; }
        }));
        const seen = new Set();
        resolve(found.filter((d) => d && !seen.has(d.host + d.controlUrl) && seen.add(d.host + d.controlUrl)).sort((a, b) => a.name.localeCompare(b.name)));
      }, waitMs);
    });
  }

  // ---- Handing the copy to the TV ----

  let server = null;
  let serving = null; // { file, secret, port, furthest, lastAt, device, title }

  function stopServing() {
    if (server) { try { server.close(); } catch (e) { /* closed */ } }
    server = null;
    serving = null;
  }

  function serve(file) {
    stopServing();
    const secret = crypto.randomBytes(8).toString('hex');
    const size = fs.statSync(file).size;
    const state = { file, secret, port: 0, furthest: 0, lastAt: 0, size };
    server = http.createServer((req, res) => {
      const pathname = req.url.split('?')[0];
      state.lastAt = Date.now();
      if (pathname !== '/' + secret + '/video.mp4' || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404, { 'Content-Length': 0 }); res.end(); return; }
      let from = 0, to = size - 1, partial = false;
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
      if (m) {
        partial = true;
        if (!m[1] && m[2]) from = Math.max(0, size - +m[2]);
        else { from = +m[1] || 0; if (m[2]) to = Math.min(+m[2], size - 1); }
      }
      if (from > to || from >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size, 'Content-Length': 0 }); res.end(); return; }
      const head = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Content-Length': to - from + 1,
        'contentFeatures.dlna.org': DLNA_FLAGS, 'transferMode.dlna.org': 'Streaming' };
      if (partial) head['Content-Range'] = 'bytes ' + from + '-' + to + '/' + size;
      res.writeHead(partial ? 206 : 200, head);
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = fs.createReadStream(file, { start: from, end: to });
      let sent = from;
      stream.on('data', (d) => { sent += d.length; state.furthest = Math.max(state.furthest, sent); state.lastAt = Date.now(); });
      stream.pipe(res);
      res.on('close', () => stream.destroy()); // the TV stopped listening, as it does when it jumps elsewhere
    });
    return new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(0, '0.0.0.0', () => { state.port = server.address().port; serving = state; resolve(state); });
    });
  }

  /** Has [device] play [file]: the copy is served from this computer and the TV is told where it is. */
  async function play(device, file, title) {
    const me = addressFor(device.host);
    if (!me) throw new Error('This computer is not on a network the TV can reach.');
    const state = await serve(file);
    const url = 'http://' + me + ':' + state.port + '/' + state.secret + '/video.mp4';
    state.device = device;
    state.title = title;
    say('TV: sending ' + title + ' to ' + device.name);
    try { await call(device, 'Stop'); } catch (e) { /* nothing was playing */ }
    await call(device, 'SetAVTransportURI', [['CurrentURI', url], ['CurrentURIMetaData', metadata(url, title)]]);
    await call(device, 'Play', [['Speed', '1']]);
    // Some TVs never ask for the file when this computer's firewall keeps them out; said so after a while.
    return { url };
  }

  async function control(action) {
    if (!serving || !serving.device) return { error: 'Nothing is playing on a TV.' };
    const d = serving.device;
    try {
      if (action === 'pause') await call(d, 'Pause');
      else if (action === 'resume') await call(d, 'Play', [['Speed', '1']]);
      else if (action === 'stop') { try { await call(d, 'Stop'); } finally { stopServing(); } }
      else if (action.startsWith('seek:')) await call(d, 'Seek', [['Unit', 'REL_TIME'], ['Target', clockText(+action.slice(5))]]);
      return { ok: true };
    } catch (e) { return { error: e.message }; }
  }

  /** What is playing, where the TV is in it, and whether the TV has fetched anything yet. */
  async function state() {
    if (!serving || !serving.device) return null;
    let position = null;
    try {
      const answer = await call(serving.device, 'GetPositionInfo', [], AV_TRANSPORT, null, 2500);
      position = clockMs((/<RelTime>([^<]*)<\/RelTime>/.exec(answer) || [])[1] || '');
    } catch (e) { /* the TV does not say */ }
    return { tv: serving.device.name, title: serving.title, position, fetched: serving.lastAt > 0, share: serving.size ? serving.furthest / serving.size : 0 };
  }

  return { find, play, control, state, stop: stopServing };
}

module.exports = { create, fromDescription, headers, question, metadata, envelope, clockMs, clockText, addressFor };
