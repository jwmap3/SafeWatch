'use strict';
// Video work on the computer, done by FFmpeg (shipped with edenOS): reading a video's length, taking small pictures
// from it to check, joining a saved stream's pieces into one file, and writing the clean copy with its blurs, silences
// and cuts built in.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

function ffmpegPath() {
  if (process.env.EDEN_FFMPEG) return process.env.EDEN_FFMPEG;
  let p = null;
  try { p = require('ffmpeg-static'); } catch (e) { /* not installed */ }
  if (!p) return 'ffmpeg';
  // Inside the installed app the program sits beside the packed files, not in them.
  return p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
}

/** Runs FFmpeg. Resolves with what it said; rejects with its last words when it fails or is stopped. */
function run(args, o) {
  o = o || {};
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(ffmpegPath(), args, { windowsHide: true }); } catch (e) { reject(e); return; }
    let stderr = '';
    let buffered = '';
    let stopped = false;
    const watch = o.cancelled ? setInterval(() => { if (o.cancelled()) { stopped = true; child.kill(); } }, 400) : null;
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 200000) stderr = stderr.slice(-100000); });
    if (o.stdout) o.stdout(child.stdout, child);
    else {
      child.stdout.on('data', (d) => {
        if (!o.onProgress) return;
        buffered += d;
        const lines = buffered.split('\n');
        buffered = lines.pop();
        for (const line of lines) {
          const m = /^out_time_(?:us|ms)=(\d+)/.exec(line.trim());
          if (m) o.onProgress(parseInt(m[1], 10) / 1000);
        }
      });
    }
    child.on('error', (e) => { if (watch) clearInterval(watch); reject(new Error('FFmpeg could not start: ' + e.message)); });
    child.on('close', (code) => {
      if (watch) clearInterval(watch);
      if (stopped) { const e = new Error('Stopped'); e.stopped = true; reject(e); return; }
      if (code === 0 || o.anyExit) resolve(stderr);
      else reject(new Error(lastWords(stderr) || 'FFmpeg stopped (' + code + ')'));
    });
  });
}

function lastWords(stderr) {
  return stderr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(frame|size|Press|\[q\])/.test(l)).slice(-3).join(' · ').slice(0, 400);
}

/** { durationMs, width, height, audio } of a video file. */
async function probe(file) {
  const said = await run(['-hide_banner', '-i', file], { anyExit: true });
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(said);
  const v = /Stream #[^\n]*Video:[^\n]*?\s(\d{2,5})x(\d{2,5})/.exec(said);
  return {
    durationMs: d ? Math.round(((+d[1]) * 3600 + (+d[2]) * 60 + parseFloat(d[3])) * 1000) : 0,
    width: v ? +v[1] : 0, height: v ? +v[2] : 0,
    audio: /Stream #[^\n]*Audio:/.test(said),
    video: !!v,
  };
}

/**
 * Takes a small picture every [stepMs] through the video (or through [startMs] to [startMs] + [lengthMs]), fitted
 * inside [width] by [height], and hands each one, as a JPEG, to [onFrame](timeMs, jpeg), one at a time.
 */
function frames(file, o) {
  const args = ['-hide_banner', '-loglevel', 'error'];
  if (o.startMs) args.push('-ss', (o.startMs / 1000).toFixed(3));
  args.push('-i', file);
  if (o.lengthMs) args.push('-t', (o.lengthMs / 1000).toFixed(3));
  args.push('-an', '-sn', '-dn', '-vf', 'fps=1000/' + o.stepMs + ',scale=' + o.width + ':' + o.height + ':force_original_aspect_ratio=decrease',
    '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1');
  let n = 0;
  return run(args, {
    cancelled: o.cancelled,
    stdout: (out) => {
      let buffer = Buffer.alloc(0);
      const queue = [];
      let busy = false;
      const next = async () => {
        if (busy) return;
        busy = true;
        while (queue.length) {
          const [t, jpeg] = queue.shift();
          if (queue.length < 4) out.resume();
          try { await o.onFrame(t, jpeg); } catch (e) { /* one picture that could not be looked at */ }
        }
        busy = false;
        if (o.drained) o.drained();
      };
      out.on('data', (d) => {
        buffer = buffer.length ? Buffer.concat([buffer, d]) : d;
        for (;;) {
          const start = buffer.indexOf(Buffer.from([0xff, 0xd8]));
          if (start < 0) { buffer = Buffer.alloc(0); break; }
          const end = buffer.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
          if (end < 0) { if (start > 0) buffer = buffer.subarray(start); break; }
          queue.push([(o.startMs || 0) + n * o.stepMs, Buffer.from(buffer.subarray(start, end + 2))]);
          n++;
          buffer = buffer.subarray(end + 2);
        }
        if (queue.length > 8) out.pause();
        next();
      });
      o.done = () => new Promise((resolve) => {
        const wait = () => (busy || queue.length ? setTimeout(wait, 50) : resolve());
        wait();
      });
    },
  }).then(async (said) => { if (o.done) await o.done(); return said; });
}

/** Joins a saved stream's pieces ([video] playlist, and [audio] when the sound came separately) into one MP4. */
function joinHls(video, audio, out, cancelled) {
  const args = ['-hide_banner', '-y', '-allowed_extensions', 'ALL', '-i', video];
  if (audio) args.push('-allowed_extensions', 'ALL', '-i', audio, '-map', '0:v:0', '-map', '1:a:0');
  else args.push('-map', '0:v:0', '-map', '0:a:0?');
  args.push('-c', 'copy', '-movflags', '+faststart', out);
  return run(args, { cancelled });
}

/** Saves a DASH stream (not locked, not live: checked before) as one MP4, reading it as the site's player did. */
function saveDash(address, headers, out, cancelled) {
  const lines = Object.entries(headers).filter(([k]) => k.toLowerCase() !== 'user-agent').map(([k, v]) => k + ': ' + v + '\r\n').join('');
  const agent = Object.entries(headers).find(([k]) => k.toLowerCase() === 'user-agent');
  const args = ['-hide_banner', '-y'];
  if (agent) args.push('-user_agent', agent[1]);
  if (lines) args.push('-headers', lines);
  args.push('-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '30', '-i', address,
    '-c', 'copy', '-movflags', '+faststart', out);
  return run(args, { cancelled });
}

const sec = (ms) => (ms / 1000).toFixed(3);
const during = (ranges) => ranges.map((r) => 'between(t,' + sec(r[0]) + ',' + sec(r[1]) + ')').join('+');

/** The filter graph for a clean copy: blur and silence where planned, then the kept parts joined. */
function graph(plan, audio) {
  const lines = [];
  lines.push('[0:v]' + (plan.blur.length
    ? "boxblur=luma_radius='min(w,h)/12':luma_power=3:chroma_radius='min(cw,ch)/12':chroma_power=3:enable='" + during(plan.blur) + "'"
    : 'null') + '[vb]');
  if (audio) lines.push('[0:a]' + (plan.mute.length ? "volume=0:enable='" + during(plan.mute) + "'" : 'anull') + '[ab]');
  const whole = plan.keep.length === 1 && plan.keep[0][0] <= 0 && plan.keep[0][1] >= plan.durationMs;
  if (whole) {
    lines.push('[vb]null[vout]');
    if (audio) lines.push('[ab]anull[aout]');
    return lines.join(';\n');
  }
  const n = plan.keep.length;
  lines.push('[vb]split=' + n + plan.keep.map((r, i) => '[v' + i + ']').join(''));
  if (audio) lines.push('[ab]asplit=' + n + plan.keep.map((r, i) => '[a' + i + ']').join(''));
  plan.keep.forEach((r, i) => {
    lines.push('[v' + i + ']trim=start=' + sec(r[0]) + ':end=' + sec(r[1]) + ',setpts=PTS-STARTPTS[vt' + i + ']');
    if (audio) lines.push('[a' + i + ']atrim=start=' + sec(r[0]) + ':end=' + sec(r[1]) + ',asetpts=PTS-STARTPTS[at' + i + ']');
  });
  lines.push(plan.keep.map((r, i) => '[vt' + i + ']' + (audio ? '[at' + i + ']' : '')).join('') +
    'concat=n=' + n + ':v=1:a=' + (audio ? 1 : 0) + '[vout]' + (audio ? '[aout]' : ''));
  return lines.join(';\n');
}

/**
 * Writes the clean copy of [input] to [output] as [plan] says. Nothing to change: the video is copied as it is.
 * [onProgress](ms of the copy written).
 */
async function writeCopy(input, output, plan, o) {
  const nothing = !plan.blur.length && !plan.mute.length && plan.keep.length === 1 && plan.keep[0][0] <= 0 && plan.keep[0][1] >= plan.durationMs;
  const args = ['-hide_banner', '-y', '-nostats', '-progress', 'pipe:1', '-i', input];
  if (nothing) {
    args.push('-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy');
  } else {
    const script = output + '.filters.txt';
    fs.writeFileSync(script, graph(plan, o.audio));
    args.push('-filter_complex_script', script, '-map', '[vout]');
    if (o.audio) args.push('-map', '[aout]');
    args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p');
    if (o.audio) args.push('-c:a', 'aac', '-b:a', '192k');
  }
  args.push('-sn', '-dn', '-movflags', '+faststart', output);
  try {
    await run(args, { cancelled: o.cancelled, onProgress: o.onProgress });
  } finally {
    fs.rmSync(output + '.filters.txt', { force: true });
  }
}

/** A cover picture from [atMs] into the video. */
async function cover(file, out, atMs) {
  try {
    await run(['-hide_banner', '-loglevel', 'error', '-y', '-ss', sec(atMs), '-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '3', out]);
    return fs.existsSync(out);
  } catch (e) { return false; }
}

module.exports = { ffmpegPath, run, probe, frames, joinHls, saveDash, graph, writeCopy, cover };
