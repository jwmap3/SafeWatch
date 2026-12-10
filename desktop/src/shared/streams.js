'use strict';
// Streams in pieces (HLS and DASH), as in the phone app (core/.../StreamInfo.kt and HlsLocal.kt). edenOS only ever
// saves a stream whose pieces are not encrypted and that is not live: it never unlocks anything. An HLS stream is
// saved piece by piece and then joined from playlists that name the saved pieces.

const LOCKED = 'This video is locked (encrypted) by the site, so it cannot be saved.';
const LIVE = 'This is a live broadcast, so there is nothing to save ahead of time.';

function kindOf(text) {
  const head = text.replace(/^[﻿\s]+/, '');
  if (head.startsWith('#EXTM3U')) return 'hls';
  if (/<(?:\w+:)?MPD[\s>]/.test(text.slice(0, 4000))) return 'dash';
  return null;
}

const KEY = /#EXT-X-(?:SESSION-)?KEY:([^\r\n]*)/g;
function hlsLocked(text) { return [...text.matchAll(KEY)].some((m) => !m[1].includes('METHOD=NONE')); }
function hlsIsMaster(text) { return text.includes('#EXT-X-STREAM-INF'); }
function hlsLive(media) { return media.includes('#EXTINF') && !media.includes('#EXT-X-ENDLIST') && !media.includes('#EXT-X-PLAYLIST-TYPE:VOD'); }
function dashLocked(text) { return /<(?:\w+:)?ContentProtection\b/.test(text); }
function dashLive(text) { return /\btype="dynamic"/.test(text); }

/** Why a manifest cannot be saved, in words for the viewer; null when it can. Media playlists are passed for HLS masters. */
function refusal(manifest, mediaPlaylists) {
  const media = mediaPlaylists || [];
  const kind = kindOf(manifest);
  if (kind === 'hls') {
    if (hlsLocked(manifest) || media.some(hlsLocked)) return LOCKED;
    if (hlsIsMaster(manifest) ? media.some(hlsLive) : hlsLive(manifest)) return LIVE;
    return null;
  }
  if (kind === 'dash') {
    if (dashLocked(manifest)) return LOCKED;
    if (dashLive(manifest)) return LIVE;
    return null;
  }
  return "The video's list of pieces could not be read";
}

/** Whether an address is a stream's manifest, and which kind. */
function streamKind(address) {
  if (/\.m3u8(\?|#|$)/i.test(address)) return 'hls';
  if (/\.mpd(\?|#|$)/i.test(address)) return 'dash';
  return '';
}

/** Whether a video address points at a whole file (not a stream cut into pieces). */
function isWholeFile(address) {
  if (/^file:/.test(address)) return true;
  if (!/^https?:/.test(address)) return false;
  return !/\.(m3u8|mpd|ism)(\?|$)|\/manifest/i.test(address);
}

// ---- Saving an HLS stream's pieces ----

const EXTENSIONS = new Set(['ts', 'aac', 'mp4', 'm4s', 'm4a', 'm4v', 'mp3', 'ac3', 'ec3', 'cmfv', 'cmfa', 'fmp4']);
const LIVE_ONLY = ['#EXT-X-PART:', '#EXT-X-PART-INF', '#EXT-X-PRELOAD-HINT', '#EXT-X-SERVER-CONTROL', '#EXT-X-RENDITION-REPORT', '#EXT-X-SKIP'];

function extensionFor(uri, fragmented) {
  const p = uri.split('?')[0].split('#')[0];
  const last = p.slice(p.lastIndexOf('/') + 1);
  const ext = last.includes('.') ? last.slice(last.lastIndexOf('.') + 1).toLowerCase() : '';
  if (fragmented) return ['mp4', 'm4s', 'm4a', 'm4v'].includes(ext) ? ext : 'm4s';
  return EXTENSIONS.has(ext) ? ext : 'ts';
}

/** An HLS attribute list (`A=1,B="x,y"`) as an ordered object, with quotes taken off the values. */
function attributes(list) {
  const out = {};
  let i = 0;
  while (i < list.length) {
    const eq = list.indexOf('=', i);
    if (eq < 0) break;
    const key = list.slice(i, eq).trim().replace(/^,+/, '').trim();
    let j = eq + 1;
    let value;
    if (list[j] === '"') {
      let close = list.indexOf('"', j + 1);
      if (close < 0) close = list.length;
      value = list.slice(j + 1, close);
      j = close + 1;
    } else {
      let comma = list.indexOf(',', j);
      if (comma < 0) comma = list.length;
      value = list.slice(j, comma).trim();
      j = comma;
    }
    if (key) out[key] = value;
    i = j + 1;
  }
  return out;
}

/** Rewrites a media playlist to name saved pieces ([prefix] + a number), with byte ranges as pieces of their own. */
function localize(media, prefix) {
  const out = [];
  const pieces = [];
  const fragmented = media.includes('#EXT-X-MAP');
  let range = null;
  const nextOffset = new Map();
  let mapCount = 0;
  let hasEnd = false;
  for (const raw of media.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#EXT-X-BYTERANGE:')) {
      const spec = line.slice(line.indexOf(':') + 1).trim();
      const at = spec.indexOf('@');
      range = { length: parseInt(at < 0 ? spec : spec.slice(0, at), 10), offset: at < 0 ? null : parseInt(spec.slice(at + 1), 10) };
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attributes(line.slice(line.indexOf(':') + 1));
      if (!a.URI) continue;
      const name = prefix + 'init' + mapCount + '.mp4';
      mapCount++;
      if (a.BYTERANGE) {
        const at = a.BYTERANGE.indexOf('@');
        pieces.push({ name, uri: a.URI, offset: at < 0 ? 0 : parseInt(a.BYTERANGE.slice(at + 1), 10) || 0,
          length: parseInt(at < 0 ? a.BYTERANGE : a.BYTERANGE.slice(0, at), 10) });
      } else pieces.push({ name, uri: a.URI, offset: 0, length: -1 });
      out.push('#EXT-X-MAP:URI="' + name + '"');
    } else if (LIVE_ONLY.some((t) => line.startsWith(t))) {
      continue;
    } else if (line.startsWith('#')) {
      if (line.startsWith('#EXT-X-ENDLIST')) hasEnd = true;
      out.push(line);
    } else {
      const name = prefix + String(pieces.length).padStart(5, '0') + '.' + extensionFor(line, fragmented);
      if (range) {
        const offset = range.offset != null ? range.offset : (nextOffset.get(line) || 0);
        nextOffset.set(line, offset + range.length);
        pieces.push({ name, uri: line, offset, length: range.length });
      } else pieces.push({ name, uri: line, offset: 0, length: -1 });
      range = null;
      out.push(name);
    }
  }
  if (!hasEnd) out.push('#EXT-X-ENDLIST');
  return { playlist: out.join('\n') + '\n', pieces };
}

function english(lang) { return !!lang && (/^en$/i.test(lang) || /^en-/i.test(lang) || /^eng$/i.test(lang)); }

/** The video to save from a master playlist: the best picture up to 1080p, and its English (or default) sound. */
function pick(master) {
  const lines = master.split(/\r?\n/).map((l) => l.trim());
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const uri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
    if (!uri) continue;
    const a = attributes(lines[i].slice(lines[i].indexOf(':') + 1));
    const bandwidth = parseInt(a['AVERAGE-BANDWIDTH'] || a.BANDWIDTH, 10) || 0;
    const height = a.RESOLUTION ? parseInt(a.RESOLUTION.split('x')[1], 10) || 0 : 0;
    variants.push({ inf: lines[i], uri, bandwidth, height });
  }
  if (!variants.length) return null;
  let fits = variants.filter((v) => v.height >= 1 && v.height <= 1080);
  if (!fits.length) fits = variants.filter((v) => v.height === 0);
  if (!fits.length) fits = variants;
  const best = fits.reduce((a, b) => (b.height > a.height || (b.height === a.height && b.bandwidth > a.bandwidth) ? b : a));
  const group = attributes(best.inf.slice(best.inf.indexOf(':') + 1)).AUDIO;
  let audio = null;
  if (group) {
    const renditions = lines.filter((l) => l.startsWith('#EXT-X-MEDIA:')).map((l) => attributes(l.slice(l.indexOf(':') + 1)))
      .filter((a) => a.TYPE === 'AUDIO' && a['GROUP-ID'] === group && a.URI);
    const chosen = renditions.find((a) => a.DEFAULT === 'YES' && english(a.LANGUAGE)) || renditions.find((a) => english(a.LANGUAGE)) ||
      renditions.find((a) => a.DEFAULT === 'YES') || renditions[0];
    if (chosen) audio = chosen.URI;
  }
  return { video: best.uri, audio };
}

module.exports = { LOCKED, LIVE, kindOf, hlsLocked, hlsIsMaster, hlsLive, dashLocked, dashLive, refusal, streamKind, isWholeFile,
  attributes, localize, pick };
