'use strict';
// How the downloader reaches websites. In the app: Electron's own network, with the browser's sign-ins (cookies) and
// the computer's proxy settings, so a download is asked for exactly as the site's player asked. In the tests: Node's.

const CONNECT_MS = 20000;
const IDLE_MS = 30000;

/** A response body as an async iterable that fails if nothing arrives for a while, and holds back a fast sender. */
function bodyOf(res, abort) {
  const queue = [];
  let ended = false;
  let failed = null;
  let wake = null;
  let idle = null;
  const poke = () => { if (wake) { const w = wake; wake = null; w(); } };
  const arm = () => {
    clearTimeout(idle);
    idle = setTimeout(() => { failed = new Error('the site stopped sending for ' + IDLE_MS / 1000 + ' s'); abort(); poke(); }, IDLE_MS);
  };
  arm();
  res.on('data', (chunk) => {
    queue.push(Buffer.from(chunk));
    arm();
    if (queue.length > 64 && res.pause) res.pause();
    poke();
  });
  res.on('end', () => { ended = true; clearTimeout(idle); poke(); });
  res.on('error', (e) => { failed = failed || e; clearTimeout(idle); poke(); });
  res.on('aborted', () => { failed = failed || new Error('the connection dropped'); clearTimeout(idle); poke(); });
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          for (;;) {
            if (queue.length) {
              const value = queue.shift();
              if (queue.length < 16 && res.resume) res.resume();
              return { value, done: false };
            }
            if (failed) { clearTimeout(idle); throw failed; }
            if (ended) return { value: undefined, done: true };
            await new Promise((r) => { wake = r; });
          }
        },
        async return() { clearTimeout(idle); abort(); return { value: undefined, done: true }; },
      };
    },
  };
}

function rangeOf(from, length) {
  if (from > 0 || length >= 0) return 'bytes=' + from + '-' + (length >= 0 ? from + length - 1 : '');
  return null;
}

function headerGetter(headers) {
  return (name) => {
    const v = headers[name.toLowerCase()];
    return Array.isArray(v) ? v[0] : v == null ? null : String(v);
  };
}

/** Electron's network, in the browser's own session ([ses]), sending its cookies. */
function electron(ses) {
  const { net } = require('electron');
  return {
    online: () => net.isOnline(),
    open: ({ url, headers, from, length }) => new Promise((resolve, reject) => {
      let finalUrl = url;
      let hops = 0;
      // The page the player is on is sent whole, as the player sent it (an embedded player's video is often elsewhere).
      const req = net.request({ url, session: ses, useSessionCookies: true, redirect: 'manual', referrerPolicy: 'unsafe-url' });
      for (const [k, v] of Object.entries(headers || {})) {
        // Chromium sets the fetch-metadata and client-hint headers itself, and refuses some of them from outside.
        if (/^(sec-|host$|connection$|content-length$)/i.test(k)) continue;
        try { req.setHeader(k, v); } catch (e) { /* a header the network sets itself */ }
      }
      const range = rangeOf(from, length);
      if (range) req.setHeader('Range', range);
      const timer = setTimeout(() => { req.abort(); reject(new Error('the site did not answer')); }, CONNECT_MS);
      req.on('redirect', (status, method, to) => {
        if (++hops > 8) { clearTimeout(timer); req.abort(); reject(new Error('The download was sent elsewhere too many times')); return; }
        finalUrl = to;
        req.followRedirect();
      });
      req.on('response', (res) => {
        clearTimeout(timer);
        const abort = () => { try { req.abort(); } catch (e) { /* already done */ } };
        resolve({ status: res.statusCode, url: finalUrl, header: headerGetter(res.headers), body: bodyOf(res, abort), abort });
      });
      req.on('error', (e) => { clearTimeout(timer); reject(e); });
      req.end();
    }),
  };
}

/** Node's network, for the tests. */
function node() {
  const http = require('http');
  const https = require('https');
  let offline = false;
  const open = ({ url, headers, from, length }, hops) => new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const h = { ...(headers || {}) };
    const range = rangeOf(from, length);
    if (range) h.Range = range;
    const req = lib.get(url, { headers: h }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if ((hops || 0) > 8) { reject(new Error('too many redirects')); return; }
        open({ url: new URL(res.headers.location, url).toString(), headers, from, length }, (hops || 0) + 1).then(resolve, reject);
        return;
      }
      const abort = () => req.destroy();
      resolve({ status: res.statusCode, url, header: headerGetter(res.headers), body: bodyOf(res, abort), abort });
    });
    req.setTimeout(CONNECT_MS, () => req.destroy(new Error('timed out')));
    req.on('error', reject);
  });
  return { online: () => !offline, setOffline: (v) => { offline = v; }, open: (o) => open(o, 0) };
}

module.exports = { electron, node, bodyOf };
