'use strict';
// Downloads videos so that a dropped connection, a slow server or a computer that goes offline for a while does not
// end the download, as on the phone (app/.../tv/Downloader.kt):
//
// - Every request is tried again when it fails, waiting a little longer each time (up to 10 tries).
// - While the computer has no internet at all, it waits for it to come back (up to 20 minutes) without using up tries.
// - A whole video file carries on from where it stopped, rather than starting over.
// - A stream is saved piece by piece, four at a time; a piece that fails is fetched again on its own.
// - When a stream's addresses run out, the list of pieces is read again for fresh ones.
// - What has been saved is kept for two days, so Try again after a failure carries on from there too.
//
// Only what the site's own player is given is downloaded, exactly as the browser would ask for it, and an encrypted
// or live stream is refused.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const S = require('../shared/streams');

const TRIES = 10;
const WAITS = [1000, 2000, 4000, 8000, 15000, 30000, 30000, 45000, 60000, 60000];

class Refused extends Error { constructor(message, code) { super(message); this.code = code; } }
class Stopped extends Error { constructor() { super('Stopped'); } }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hash(text) { return crypto.createHash('sha256').update(text).digest('hex').slice(0, 24); }

function size(bytes) {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  return Math.floor(bytes / 1024) + ' KB';
}

function duration(ms) {
  const s = Math.floor(ms / 1000);
  if (s < 60) return Math.max(1, s) + ' s';
  if (s < 3600) return Math.round(s / 60) + ' min';
  return Math.floor(s / 3600) + ' h ' + Math.round((s % 3600) / 60) + ' min';
}

/** How fast, over the last few seconds. */
class Speed {
  constructor() { this.marks = []; this.total = 0; }
  add(n) {
    const now = Date.now();
    this.total += n;
    this.marks.push([now, this.total]);
    while (this.marks.length > 2 && now - this.marks[0][0] > 6000) this.marks.shift();
  }
  rate() {
    if (this.marks.length < 2) return -1;
    const [t0, n0] = this.marks[0];
    const [t1, n1] = this.marks[this.marks.length - 1];
    const dt = Date.now() - t0;
    if (t1 - t0 < 700 || dt <= 0) return -1;
    return (n1 - n0) * 1000 / dt;
  }
  text(show) { const r = this.rate(); return r < 0 ? '' : ' · ' + show(r); }
  left(remaining) { const r = this.rate(); return r <= 0 || remaining <= 0 ? '' : ' · about ' + duration(remaining * 1000 / r) + ' left'; }
}

function resolve(base, uri) { return new URL(uri, base).toString(); }

/**
 * [transport]: { open({ url, headers, from, length }) → { status, url, header(name), body (async iterable of Buffers) },
 * online() → boolean }. [source]: { address, key, referrer, agent, headers }.
 */
class Downloader {
  constructor({ source, partsRoot, transport, cancelled, report, note }) {
    this.source = source;
    this.transport = transport;
    this.cancelled = cancelled || (() => false);
    this.report = report || (() => {});
    this.note = note || (() => {});
    this.parts = path.join(partsRoot, hash(source.key || source.address));
    fs.mkdirSync(this.parts, { recursive: true });
  }

  check() { if (this.cancelled()) throw new Stopped(); }

  headers(script) {
    const s = this.source;
    const out = { 'User-Agent': s.agent || 'Mozilla/5.0' };
    if (/^https?:/.test(s.referrer || '')) {
      out.Referer = s.referrer;
      if (script) { try { out.Origin = new URL(s.referrer).origin; } catch (e) { /* no origin */ } }
    }
    for (const [k, v] of Object.entries(s.headers || {})) {
      for (const have of Object.keys(out)) if (have.toLowerCase() === k.toLowerCase()) delete out[have];
      out[k] = v;
    }
    return out;
  }

  async waitForInternet(step, percent) {
    if (this.transport.online()) return true;
    this.note('copy: no internet; waiting for it to come back');
    const since = Date.now();
    while (!this.transport.online()) {
      this.check();
      const gone = Date.now() - since;
      if (gone > 20 * 60000) return false;
      this.report(step, percent, 'No internet. Waiting for it to come back (' + duration(gone) + ' so far). Nothing is lost.');
      await sleep(2000);
    }
    this.note('copy: the internet is back; carrying on');
    return true;
  }

  async pause(step, percent, ms, why, attempt) {
    const until = Date.now() + ms;
    for (;;) {
      this.check();
      const left = until - Date.now();
      if (left <= 0) break;
      this.report(step, percent, why + ' Trying again in ' + Math.ceil(left / 1000) + ' s (try ' + (attempt + 1) + ' of ' + TRIES + ').');
      await sleep(Math.min(left, 500));
    }
  }

  /** Runs [action] until it works, tried again after a wait when it fails, without counting time with no internet. */
  async persist(step, percent, what, action) {
    let attempt = 0;
    for (;;) {
      this.check();
      try {
        return await action();
      } catch (e) {
        if (e instanceof Stopped || this.cancelled()) throw new Stopped();
        if (!this.transport.online()) {
          if (!(await this.waitForInternet(step, percent()))) {
            throw new Error('The computer had no internet for 20 minutes, so the download stopped. Try again carries on from where it got to.');
          }
          continue;
        }
        const code = e instanceof Refused ? e.code : 0;
        const lasting = [401, 404, 410, 451].includes(code);
        attempt++;
        if (attempt >= TRIES || (lasting && attempt >= 3) || e.final) throw e;
        this.note('copy: ' + what + ' failed (' + e.message + '); try ' + (attempt + 1) + ' of ' + TRIES);
        await this.pause(step, percent(), WAITS[Math.min(Math.max(attempt - 1, 0), WAITS.length - 1)],
          code > 0 ? 'The site answered ' + code + '.' : 'The connection dropped.', attempt);
      }
    }
  }

  async open(url, script, from, length) {
    const res = await this.transport.open({ url, headers: this.headers(script), from: from || 0, length: length == null ? -1 : length });
    if (res.status < 200 || res.status > 299) {
      if (res.abort) res.abort();
      throw new Refused('The site refused the download (' + res.status + ')', res.status);
    }
    return res;
  }

  async readAll(res) {
    const chunks = [];
    for await (const c of res.body) { this.check(); chunks.push(Buffer.from(c)); }
    return Buffer.concat(chunks);
  }

  text(address) {
    return this.persist('Checking the stream', () => -1, 'reading the list of pieces', async () => {
      const res = await this.open(address, true);
      return (await this.readAll(res)).toString('utf8');
    });
  }

  /**
   * Downloads a whole file to [into], carrying on from what an earlier try saved. Returns null, or { address, kind }
   * when the address turns out to be a stream's list of pieces instead.
   */
  async wholeFile(into) {
    const partial = path.join(this.parts, 'whole.part');
    const meta = path.join(this.parts, 'whole.txt');
    let total = -1;
    try { total = parseInt(fs.readFileSync(meta, 'utf8'), 10) || -1; } catch (e) { /* not started */ }
    const have = () => { try { return fs.statSync(partial).size; } catch (e) { return 0; } };
    const speed = new Speed();
    const step = 'Downloading';
    const percent = () => (total > 0 ? Math.floor(have() * 100 / total) : -1);
    let stream = null;
    await this.persist(step, percent, 'the download', async () => {
      const start = have();
      if (total > 0 && start >= total) return;
      let res;
      try { res = await this.open(this.source.address, false, start); } catch (e) {
        // Asked to carry on past the end: all of it had already come.
        if (e.code === 416 && start > 0) { total = start; return; }
        throw e;
      }
      const type = (res.header('content-type') || '').toLowerCase();
      if (type.includes('mpegurl') || type.includes('dash+xml')) {
        if (res.abort) res.abort();
        stream = { address: res.url, kind: type.includes('dash') ? 'dash' : 'hls' };
        return;
      }
      if (type.startsWith('text/')) { if (res.abort) res.abort(); const e = new Refused('The link leads to a page, not a video file', 0); e.final = true; throw e; }
      const resumed = res.status === 206;
      if (!resumed && start > 0) this.note('copy: the site would not carry on part way, so the download starts over');
      const range = res.header('content-range');
      const whole = range && /\/(\d+)/.test(range) ? parseInt(range.match(/\/(\d+)/)[1], 10)
        : (!resumed ? parseInt(res.header('content-length'), 10) || -1 : -1);
      if (whole > 0) { total = whole; fs.writeFileSync(meta, String(whole)); }
      if (start > 0 && resumed) this.note('copy: carrying on from ' + size(start));
      const out = fs.openSync(partial, resumed ? 'a' : 'w');
      let done = resumed ? start : 0;
      try {
        for await (const chunk of res.body) {
          this.check();
          fs.writeSync(out, chunk);
          done += chunk.length;
          speed.add(chunk.length);
          this.report(step, total > 0 ? Math.floor(done * 100 / total) : -1,
            (total > 0 ? size(done) + ' of ' + size(total) : size(done)) + speed.text((r) => size(r) + '/s') + (total > 0 ? speed.left(total - done) : ''));
        }
      } finally { fs.closeSync(out); }
      if (total > 0 && have() < total) throw new Error('the connection ended at ' + size(have()) + ' of ' + size(total));
    });
    if (stream) return stream;
    fs.renameSync(partial, into);
    return null;
  }

  /**
   * Saves an HLS stream's pieces and returns playlists on this computer naming them: { video, audio } (audio is null
   * when the sound comes with the picture), ready to be joined into one video without going back to the internet.
   */
  async hls(address, manifest) {
    const pick = S.hlsIsMaster(manifest) ? S.pick(manifest) : null;
    if (S.hlsIsMaster(manifest) && !pick) throw new Error("The video's list of pieces could not be read");
    const videoAddress = pick ? resolve(address, pick.video) : address;
    const audioAddress = pick && pick.audio ? resolve(address, pick.audio) : null;
    const tracks = [{ prefix: 'v', address: videoAddress, media: pick ? await this.text(videoAddress) : manifest }];
    if (audioAddress) tracks.push({ prefix: 'a', address: audioAddress, media: await this.text(audioAddress) });
    // Checked again here, on the very lists being saved: edenOS never saves an encrypted or live stream.
    const why = S.refusal(manifest, tracks.map((t) => t.media)) || tracks.map((t) => S.refusal(t.media)).find((x) => x);
    if (why) { const e = new Error(why); e.final = true; throw e; }
    for (const t of tracks) { t.local = S.localize(t.media, t.prefix); t.refreshedAt = 0; }

    // A different video, or a different list of pieces, from what an earlier try saved: start afresh.
    const plan = tracks.map((t) => t.prefix + ' ' + t.local.pieces.length).join('\n');
    const planFile = path.join(this.parts, 'plan.txt');
    let old = '';
    try { old = fs.readFileSync(planFile, 'utf8'); } catch (e) { /* none */ }
    if (old !== plan) {
      for (const f of fs.readdirSync(this.parts)) fs.rmSync(path.join(this.parts, f), { force: true, recursive: true });
      fs.writeFileSync(planFile, plan);
    }

    const all = tracks.flatMap((t) => t.local.pieces.map((p) => [t, p]));
    const total = all.length;
    let done = all.filter(([, p]) => fs.existsSync(path.join(this.parts, p.name))).length;
    if (done > 0) this.note('copy: ' + done + ' of ' + total + ' pieces were saved by an earlier try');
    let bytes = 0;
    let fresh = 0;
    const speed = new Speed();
    const step = 'Downloading the stream';
    const percent = () => Math.floor(done * 100 / Math.max(1, total));
    const tell = () => {
      const r = speed.rate();
      this.report(step, percent(), 'Piece ' + done.toLocaleString('en-US') + ' of ' + total.toLocaleString('en-US') + ' · ' + size(bytes) +
        speed.text((x) => size(x) + '/s') + (r <= 0 || !fresh ? '' : ' · about ' + duration((total - done) * (bytes / fresh) * 1000 / r) + ' left'));
    };
    const queue = all.filter(([, p]) => !fs.existsSync(path.join(this.parts, p.name)));
    let failed = null;
    const worker = async () => {
      while (queue.length && !failed) {
        const [track, piece] = queue.shift();
        try {
          await this.persist(step, percent, 'piece ' + piece.name, async () => {
            this.check();
            const got = await this.savePiece(track, piece, path.join(this.parts, piece.name));
            bytes += got;
            fresh++;
            speed.add(got);
          });
          done++;
          tell();
        } catch (e) { failed = failed || e; }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (failed) throw failed;
    this.check();
    for (const t of tracks) fs.writeFileSync(path.join(this.parts, t.prefix + '.m3u8'), t.local.playlist);
    return { video: path.join(this.parts, 'v.m3u8'), audio: audioAddress ? path.join(this.parts, 'a.m3u8') : null };
  }

  /** The site's addresses for the pieces have run out: reads the list again, accepted only when it lists the same pieces. */
  async refresh(track) {
    if (Date.now() - track.refreshedAt < 30000) return true;
    track.refreshedAt = Date.now();
    try {
      const fresh = await this.text(track.address);
      if (S.refusal(fresh)) return false;
      const again = S.localize(fresh, track.prefix);
      if (again.pieces.map((p) => p.name).join() !== track.local.pieces.map((p) => p.name).join()) return false;
      track.media = fresh;
      track.local = again;
      this.note('copy: got fresh addresses for the pieces');
      return true;
    } catch (e) { return false; }
  }

  /** Saves one piece; it only gets its real name once all of it has come, so a half piece is never used. */
  async savePiece(track, piece, into) {
    let current = track.local.pieces.find((p) => p.name === piece.name) || piece;
    const temp = into + '.tmp';
    const ask = () => this.open(resolve(track.address, current.uri), true, current.length >= 0 ? current.offset : 0, current.length);
    let res;
    try { res = await ask(); } catch (e) {
      // 401, 403 and 410 often mean the address has run out rather than that the piece is gone.
      if ([401, 403, 410].includes(e.code) && await this.refresh(track)) {
        current = track.local.pieces.find((p) => p.name === piece.name);
        if (!current) throw e;
        res = await ask();
      } else throw e;
    }
    try {
      const expected = parseInt(res.header('content-length'), 10) || -1;
      let got = 0;
      const out = fs.openSync(temp, 'w');
      try {
        for await (const chunk of res.body) {
          if (this.cancelled()) throw new Stopped();
          fs.writeSync(out, chunk);
          got += chunk.length;
        }
      } finally { fs.closeSync(out); }
      if (expected > 0 && got < expected) throw new Error('a piece ended early (' + size(got) + ' of ' + size(expected) + ')');
      if (!got) throw new Error('a piece came empty');
      if (current.length >= 0 && res.status === 200 && got > current.length) {
        // The site ignored the range and sent the whole file: keep only the part that was asked for.
        const whole = fs.readFileSync(temp);
        fs.writeFileSync(temp, whole.subarray(current.offset, current.offset + current.length));
        got = current.length;
      }
      fs.renameSync(temp, into);
      return got;
    } finally {
      fs.rmSync(temp, { force: true });
    }
  }

  finished() { fs.rmSync(this.parts, { recursive: true, force: true }); }

  /** Parts of downloads never finished, left more than two days: removed. */
  static clearOld(root) {
    const cutoff = Date.now() - 2 * 86400000;
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch (e) { return; }
    for (const d of dirs) {
      const dir = path.join(root, d);
      let newest = 0;
      try { for (const f of fs.readdirSync(dir)) newest = Math.max(newest, fs.statSync(path.join(dir, f)).mtimeMs); } catch (e) { /* gone */ }
      if (newest < cutoff) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

module.exports = { Downloader, Stopped, Refused, size, duration, Speed };
