'use strict';
// Checks the pictures on web pages for nudity, as the phone does (app/.../browser/PagePictures.kt).
//
// The page script blurs each sizeable picture as it appears and asks about it here. Each one is fetched again by the
// computer (with the browser's sign-ins, so pictures behind a sign-in come too), made small, and shown to the same
// detector the videos use. The answer is kept by address, so a picture seen on one page is not checked again on the
// next. Pictures never leave the computer; the detector runs on it.
//
// Answers: "ok" to show the picture, "hide" to keep it blurred, "wait" while it is being checked.

const UNREADABLE = -1;
const SIZE = 320;
const MAX_BYTES = 12 * 1024 * 1024;
const KEEP = 3000;

/**
 * [deps]: { ready() → bool (detection is set up and running), detect(jpeg) → level, hides(level) → bool,
 * fetch(address, page) → Buffer | null, shrink(bytes) → JPEG Buffer | null, note(text) }.
 */
function create(deps) {
  const levels = new Map(); // address → level, oldest first
  const asked = new Set();
  const queue = []; // newest first
  let working = 0;
  let checked = 0;
  let hidden = 0;

  function remember(key, level) {
    levels.delete(key);
    levels.set(key, level);
    while (levels.size > KEEP) levels.delete(levels.keys().next().value);
  }

  /** Given [[key, address, page], ...] from the page script, answers {key: "ok" | "hide" | "wait"}. */
  function ask(list) {
    const out = {};
    let given = [];
    try { given = JSON.parse(list); } catch (e) { deps.note('could not read the pictures the page asked about'); return '{}'; }
    for (const item of given) {
      if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
      const key = item[0];
      const address = typeof item[1] === 'string' ? item[1] : key;
      const page = typeof item[2] === 'string' ? item[2] : '';
      if (!levels.has(key)) { out[key] = 'wait'; check(key, address, page); continue; }
      const level = levels.get(key);
      out[key] = level > 0 && deps.hides(level) ? 'hide' : 'ok';
    }
    return JSON.stringify(out);
  }

  function check(key, address, page) {
    if (!deps.ready()) return; // asked again once detection is ready
    if (asked.has(key)) return;
    asked.add(key);
    // Far more waiting than can be checked soon: the oldest questions are dropped, and asked again if still on screen.
    while (queue.length > 60) asked.delete(queue.pop().key);
    queue.unshift({ key, address, page });
    pump();
  }

  function pump() {
    while (working < 3 && queue.length) {
      const job = queue.shift();
      working++;
      levelOf(job.address, job.page).catch(() => UNREADABLE).then((level) => {
        remember(job.key, level);
        asked.delete(job.key);
        checked++;
        if (level > 0 && deps.hides(level)) { hidden++; deps.note('picture hidden (level ' + level + '): ' + job.address.slice(0, 90)); }
      }).finally(() => { working--; pump(); });
    }
  }

  async function levelOf(address, page) {
    let bytes = null;
    if (address.startsWith('data:')) {
      const comma = address.indexOf(',');
      if (comma < 0 || !address.slice(0, comma).includes('base64')) return UNREADABLE;
      bytes = Buffer.from(address.slice(comma + 1), 'base64');
    } else if (/^https?:/.test(address)) {
      bytes = await deps.fetch(address, page);
    }
    if (!bytes || !bytes.length || bytes.length > MAX_BYTES) return UNREADABLE;
    const small = deps.shrink(bytes) || bytes;
    return deps.detect(small);
  }

  return { ask, stats: () => ({ checked, hidden }), SIZE, MAX_BYTES };
}

module.exports = { create, SIZE, MAX_BYTES };
