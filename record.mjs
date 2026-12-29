#!/usr/bin/env node
// Export a web animation to MP4: screenshot every frame in headless Chrome, render the audio track
// inside the page with OfflineAudioContext, then mux both with ffmpeg.
// The page must load capture.js and call Stillmotion.installCapture (see README).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, open, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import puppeteer from 'puppeteer-core';
import { startStaticServer } from './server.mjs';

const USAGE = `Usage: stillmotion --page <file.html> [options]

  --page <file>     HTML page to record (required)
  --root <dir>      directory served over http (default: parent of the page's directory)
  --out <file>      output MP4 (default: out.mp4)
  --fps <n>         frames per second (default: 30)
  --width <px>      even video width (default: 1920)
  --height <px>     even video height (default: width × 9/16 rounded to even)
  --seconds <n>     record only the first n seconds
  --chrome <path>   Chrome/Chromium executable (default: installed Google Chrome)
  -h, --help        show this help`;

function parseCliArgs(options) {
  let parsed;
  try {
    parsed = parseArgs({ ...options, tokens: true });
  } catch (error) {
    if (!error.code?.startsWith('ERR_PARSE_ARGS_')) throw error;
    console.error(`stillmotion: ${error.message}\nRun stillmotion --help for usage.`);
    process.exit(1);
  }
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option' || options.options[token.name].type !== 'string') continue;
    if (seen.has(token.name)) {
      console.error(`stillmotion: --${token.name} may only be supplied once\nRun stillmotion --help for usage.`);
      process.exit(1);
    }
    seen.add(token.name);
  }
  return parsed.values;
}

const opt = parseCliArgs({
  options: {
    page: { type: 'string' },
    root: { type: 'string' },
    out: { type: 'string', default: 'out.mp4' },
    fps: { type: 'string' },
    width: { type: 'string' },
    height: { type: 'string' },
    seconds: { type: 'string' },
    chrome: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (opt.help) {
  console.log(USAGE);
  process.exit(0);
}
for (const flag of ['page', 'root', 'chrome', 'out']) {
  if (opt[flag] === '') {
    console.error(`stillmotion: --${flag} needs a non-empty path\nRun stillmotion --help for usage.`);
    process.exit(1);
  }
}
if (opt.page === undefined) {
  console.log(USAGE);
  process.exit(1);
}

const fps = Number(opt.fps ?? 30);
const width = Number(opt.width ?? 1920);
const height = opt.height === undefined ? Math.max(2, 2 * Math.round(width * (9 / 32))) : Number(opt.height);
const seconds = opt.seconds === undefined ? undefined : Number(opt.seconds);
const secondsMs = seconds === undefined ? undefined : seconds * 1000;
function requireNumber(flag, valid, expected) {
  if (!valid) {
    console.error(`stillmotion: --${flag} must be ${expected}`);
    process.exit(1);
  }
}
requireNumber('fps', Number.isFinite(fps) && fps > 0, 'a positive finite number');
// libx264 with yuv420p requires even dimensions. Fail before rendering.
requireNumber('width', Number.isSafeInteger(width) && width > 0 && width % 2 === 0, 'a positive even integer');
requireNumber('height', Number.isSafeInteger(height) && height > 0 && height % 2 === 0, 'a positive even integer');
// Chrome's Emulation.setDeviceMetricsOverride rejects larger viewport axes.
const maxViewportDimension = 10_000_000;
for (const [flag, size] of [['width', width], ['height', height]]) {
  requireNumber(flag, size <= maxViewportDimension, `at most ${maxViewportDimension} pixels`);
}
requireNumber('seconds', secondsMs === undefined || (Number.isFinite(secondsMs) && secondsMs > 0),
  'a positive finite duration in seconds');
// path.resolve discards trailing separators and final dot components.
// Check directory intent before normalization can turn it into a filename.
function hasDirectorySuffix(value) {
  return ['/', path.sep].some((separator) =>
    value.endsWith(separator) || value.endsWith(separator + '.') || value.endsWith(separator + '..'));
}
if (hasDirectorySuffix(opt.page)) {
  console.error('stillmotion: --page must name an existing file');
  process.exit(1);
}
async function resolveInput(value, flag, expected) {
  const parts = value.split(path.sep === '\\' ? /[\\/]/ : '/');
  const lastParent = parts.lastIndexOf('..');
  if (lastParent < 0) return path.resolve(value);

  // Let the filesystem walk through the final ".." first. path.resolve()
  // alone can discard a missing directory or climb the wrong side of a link.
  const prefix = parts.slice(0, lastParent + 1).join(path.sep);
  const canonical = async (name) => {
    try {
      // macOS realpath can discard a non-directory component before "..".
      // stat the authored walk first, rather than its canonical result.
      if ((await stat(name)).isDirectory()) return await realpath(name);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
    }
  };
  const physical = await canonical(prefix);
  if (!physical) {
    console.error(`stillmotion: --${flag} must name an existing ${expected}`);
    process.exit(1);
  }
  // Keep the authored URL and its relative asset base when it names the same
  // directory. After a genuine divergence, preserve all remaining aliases.
  if (physical === await canonical(path.resolve(prefix))) return path.resolve(value);
  return path.join(physical, ...parts.slice(lastParent + 1));
}
const pagePath = await resolveInput(opt.page, 'page', 'file');
const root = opt.root === undefined ? path.dirname(path.dirname(pagePath))
  : await resolveInput(opt.root, 'root', 'directory');
// Preserve the caller's directory intent before path.resolve strips the final separator.
if (hasDirectorySuffix(opt.out)) {
  console.error('stillmotion: --out must name a file, not a directory');
  process.exit(1);
}
// Resolve the parent through the filesystem before joining the leaf. Lexical
// normalization can send "link/../clip.mp4" to a different directory or
// silently discard a missing/non-directory component.
const requestedParent = path.dirname(opt.out);
let outputParent;
try {
  if ((await stat(requestedParent)).isDirectory()) outputParent = await realpath(requestedParent);
} catch (error) {
  if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
}
if (!outputParent) {
  console.error(`stillmotion: --out needs an existing parent directory (${requestedParent})`);
  process.exit(1);
}
// Resolve the parent only: the final symlink, if present, is a replaceable entry.
const out = path.join(outputParent, path.basename(opt.out));
const existingOutput = await lstat(out).catch((error) => {
  if (error.code !== 'ENOENT') throw error;
});
if (existingOutput?.isDirectory()) {
  console.error('stillmotion: --out must name a file, not a directory');
  process.exit(1);
}
// Publishing renames a staged regular file over the destination. Do not
// destroy existing sockets, named pipes or device nodes in that operation.
if (existingOutput && !existingOutput.isFile() && !existingOutput.isSymbolicLink()) {
  console.error('stillmotion: --out cannot name a special filesystem entry');
  process.exit(1);
}
const extension = path.extname(out).toLowerCase();
// These containers reject H.264 even when the recording has no soundtrack.
const incompatibleFormat = { '.webm': 'WebM', '.gif': 'GIF', '.apng': 'APNG', '.webp': 'WebP' }[extension];
if (incompatibleFormat) {
  console.error(`stillmotion: --out cannot use ${incompatibleFormat} with the recorder's H.264 video codec; use an MP4 or MKV filename`);
  process.exit(1);
}
// These audio-only suffixes share muxers with video containers. FFmpeg can
// exit successfully even when the published file contains only a video track.
if (['.m4a', '.m4b', '.mka', '.isma', '.wma', '.ra'].includes(extension)) {
  console.error('stillmotion: --out cannot use an audio-only filename for a video recording; use MP4 or MKV');
  process.exit(1);
}
// FFmpeg's metadata muxer can succeed without video, and image2 can write a
// single raw H.264 packet under an image filename. Both can pass the staging
// check below, even though the file isn't a recording in the named format.
const image2Extensions = [
  '.bmp', '.dpx', '.exr', '.jls', '.jpeg', '.jpg', '.jxl', '.ljpg', '.pam', '.pbm', '.pcx',
  '.pfm', '.pgm', '.pgmyuv', '.phm', '.png', '.ppm', '.sgi', '.tga', '.tif', '.tiff',
  '.jp2', '.j2c', '.j2k', '.xwd', '.sun', '.ras', '.rs', '.im1', '.im8', '.im24', '.sunras',
  '.vbn', '.xbm', '.xface', '.pix', '.y', '.avif', '.qoi', '.hdr', '.wbmp',
];
if (extension === '.ffmeta' || image2Extensions.includes(extension)) {
  console.error('stillmotion: --out must name a video format such as MP4; still images and metadata-only exports are not supported');
  process.exit(1);
}
// The rawvideo muxer accepts encoded packets without converting them to pixels.
if (['.yuv', '.rgb'].includes(extension)) {
  console.error('stillmotion: --out cannot use a raw-pixel filename for H.264 video; use MP4 or MKV');
  process.exit(1);
}
// These muxers publish a manifest plus sibling media files, not one recording.
if (['.m3u8', '.mpd'].includes(extension)) {
  console.error('stillmotion: --out must use a single-file format such as MP4; segmented HLS/DASH exports are not supported');
  process.exit(1);
}
const rootInfo = await stat(root).catch((error) => {
  if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
});
if (!rootInfo?.isDirectory()) {
  console.error('stillmotion: --root must name an existing directory');
  process.exit(1);
}
function outsideRoot(relative) {
  return relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
}
const canonicalRoot = await realpath(root);
let relPage = path.relative(root, pagePath);
if (outsideRoot(relPage)) {
  // The caller may have used the root's physical name for the page, but an
  // alias for --root. Keep the page's own spelling for relative asset URLs.
  relPage = path.relative(canonicalRoot, pagePath);
}
if (outsideRoot(relPage)) {
  // Match the first authored directory that resolves into the served tree.
  // Keep the remaining URL spelling: later links, including the entry page,
  // determine where the browser looks for relative assets.
  let dir = path.parse(pagePath).root;
  for (const part of path.relative(dir, path.dirname(pagePath)).split(path.sep)) {
    dir = path.join(dir, part);
    const physical = await realpath(dir).catch((error) => {
      if (!['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES'].includes(error.code)) throw error;
    });
    if (!physical) break;
    const prefix = path.relative(canonicalRoot, physical);
    if (!outsideRoot(prefix)) {
      relPage = path.join(prefix, path.relative(dir, pagePath));
      break;
    }
  }
}
if (outsideRoot(relPage)) {
  console.error(`stillmotion: --page must be inside --root (${root})`);
  process.exit(1);
}

const pageInfo = await stat(pagePath).catch((error) => {
  if (!['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) throw error;
});
if (!pageInfo?.isFile()) {
  console.error('stillmotion: --page must name an existing file');
  process.exit(1);
}

// The static server also checks canonical containment. Diagnose an unservable
// symlinked entry page before launching Chrome, retaining the original URL path.
const canonicalPage = await realpath(pagePath);
if (outsideRoot(path.relative(canonicalRoot, canonicalPage))) {
  console.error(`stillmotion: --page must be inside --root (${root})`);
  process.exit(1);
}

// The server keeps the HTML alias's MIME type even when its target is
// extensionless or named like a movie. Never publish over that source file.
if (existingOutput?.isFile() && path.relative(canonicalPage, await realpath(out)) === '') {
  console.error('stillmotion: --out must not replace the recording page');
  process.exit(1);
}

// A regular file can exist inside the root but still be unreadable. Diagnose
// the entry page before starting Chrome; the HTTP server still checks each request.
let pageFile;
try {
  pageFile = await open(canonicalPage, 'r');
} catch (error) {
  if (!['EACCES', 'EPERM'].includes(error.code)) throw error;
  console.error('stillmotion: --page must name a readable file');
  process.exit(1);
}
await pageFile.close();

// GPU rendering makes WebGL pages much faster; Metal is the reliable ANGLE backend on macOS
const gpuArgs = process.platform === 'darwin' ? ['--use-angle=metal', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist'];
// Runs in the page. Every browsing context has an independent FontFaceSet;
// waiting only on the top document can capture fallback text in an iframe.
async function prepareFrame(t) {
  if (t !== undefined) await window.capture.renderAt(t);
  const pending = [];
  const windows = [window];
  for (const view of windows) {
    let doc;
    try {
      doc = view.document;
    } catch (error) {
      if (error.name === 'SecurityError') continue; // cross-origin frame
      throw error;
    }
    pending.push(doc.fonts.ready);
    for (let i = 0; i < view.length; i++) windows.push(view[i]);
  }
  await Promise.all(pending);
}

const { server, origin } = await startStaticServer(root);
let browser, tmp, outputDir, abortEncoder, recordingFailure;
// Own termination for the whole export, including stages that no longer use Chrome.
const cancellation = new AbortController();
const interrupts = new Map();
for (const [name, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  const interrupt = () => {
    if (cancellation.signal.aborted) return;
    process.exitCode = code;
    cancellation.abort(new Error('Recording interrupted'));
  };
  interrupts.set(name, interrupt);
  process.once(name, interrupt);
}
try {
  // Reserve the destination before starting Chrome or rendering the soundtrack.
  outputDir = await mkdtemp(path.join(outputParent, '.stillmotion-'));
  cancellation.signal.throwIfAborted();
  browser = await puppeteer.launch({
    headless: true,
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
    signal: cancellation.signal,
    args: gpuArgs,
    ...(opt.chrome ? { executablePath: opt.chrome } : { channel: 'chrome' }),
  });
  tmp = await mkdtemp(path.join(tmpdir(), 'stillmotion-'));
  const page = await browser.newPage();
  cancellation.signal.throwIfAborted();
  const pageErrors = [];
  let progressOpen = true;
  // A failed page can leave its update, fonts or soundtrack promise pending.
  // Watch whole phases, not individual frames: a race per frame would retain
  // one more reaction on this promise until the recording ends.
  const pageFailed = new Promise((_, reject) => {
    const fail = error => {
      if (!pageErrors.length) pageErrors.push(error);
      reject(error);
    };
    cancellation.signal.addEventListener('abort', () => reject(cancellation.signal.reason), { once: true });
    // A modal dialog blocks page JavaScript. The unattended recorder cannot
    // choose an answer for the page, so stop and leave the previous export intact.
    page.on('dialog', dialog => fail(new Error(`Cannot record a page with an open JavaScript ${dialog.type()} dialog`)));
    page.on('pageerror', fail); // Uncaught exception in page JavaScript.
    page.on('error', fail); // Chromium's renderer crashed.
    // Progress is optional: a log consumer can close its pipe before the export ends.
    // A buffered stdout write can still emit an error after the last frame.
    process.stdout.on('error', error => {
      progressOpen = false;
      if (error.code !== 'EPIPE') {
        process.exitCode ||= 1;
        fail(error);
      }
    });
  });
  const watchPage = operation => Promise.race([operation, pageFailed]);
  await watchPage(page.setViewport({ width, height, deviceScaleFactor: 1 }));
  const pageUrl = relPage.split(path.sep).map(encodeURIComponent).join('/');
  const response = await watchPage(page.goto(`${origin}/${pageUrl}?capture=1`, { waitUntil: 'load' }));
  // HTTP error statuses resolve normally in Puppeteer. An error document
  // cannot tell us whether the authored page installed the capture hook.
  if (response && !response.ok()) throw new Error(`Could not load recording page: HTTP ${response.status()}`);
  const captureReady = () => typeof window.capture?.renderAt === 'function';
  const hasCapture = await watchPage(page.evaluate(captureReady));
  if (pageErrors.length) throw pageErrors[0];
  if (!hasCapture) {
    // Scene setup may finish after load (for example, an async model loader).
    // Keep startup bounded and propagate page errors or cancellation immediately.
    const ready = page.waitForFunction(captureReady, { polling: 50, timeout: 30_000 }).catch(error => {
      if (error.name !== 'TimeoutError') throw error;
      throw new Error('Page did not call Stillmotion.installCapture() within 30 seconds — see README "Page contract"');
    });
    await watchPage(ready.then(handle => handle.dispose()));
  }

  const totalMs = await watchPage(page.evaluate(() => window.capture.duration));
  if (pageErrors.length) throw pageErrors[0];
  if (!Number.isFinite(totalMs) || totalMs <= 0) {
    throw new Error('capture.duration must be a positive finite number of milliseconds');
  }
  const durationMs = secondsMs === undefined ? totalMs : Math.min(secondsMs, totalMs);

  const durationSec = durationMs / 1000;
  // Compare the half-frame boundary in each input's original units.
  const wholeFrames = Math.floor(durationSec * fps);
  // The image pipe needs a frame even when the positive interval rounds to zero.
  const halfFrame = wholeFrames + 0.5;
  const roundUp = totalMs >= (halfFrame * 1000) / fps
    && (seconds === undefined || seconds >= halfFrame / fps);
  const frames = Math.max(1, roundUp ? wholeFrames + 1 : wholeFrames);
  if (!Number.isSafeInteger(frames)) {
    throw new Error('Recording frame count exceeds the safe integer range; reduce --fps or --seconds');
  }
  // Validate the timeline before waiting on unrelated font loads.
  await watchPage(page.evaluate(prepareFrame));
  if (pageErrors.length) throw pageErrors[0];
  const wav = path.join(tmp, 'audio.wav');
  const hasAudio = await watchPage(page.evaluate(() => window.capture.audioWav !== undefined));
  if (pageErrors.length) throw pageErrors[0];
  if (hasAudio) {
    const audioBase64 = await watchPage(page.evaluate(() => window.capture.audioWav()));
    if (pageErrors.length) throw pageErrors[0];
    await writeFile(wav, Buffer.from(audioBase64, 'base64'));
  }

  cancellation.signal.throwIfAborted();
  const pending = path.join(outputDir, path.basename(out));
  // FFmpeg truncates -t to microseconds before quantizing it to frames. A
  // cutoff just above a half-frame can otherwise discard the final screenshot.
  // Round up at that precision; only the planned screenshots enter the pipe.
  const us = Math.round(durationSec * 1e6);
  const encoderSec = Number.isSafeInteger(us)
    ? (us / 1e6 < durationSec ? us + 1 : us) / 1e6 : durationSec;
  const encoderDuration = durationSec < 1e-6 ? '1us' : String(encoderSec);

  const ff = spawn('ffmpeg', [
    // A recoverable decode error can otherwise exit zero and publish a partial soundtrack.
    '-y', '-loglevel', 'error', '-xerror',
    // A mapped stream can exist but produce no packets (e.g. a header-only WAV).
    '-abort_on', 'empty_output_stream',
    '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
    ...(hasAudio ? ['-i', wav] : []),
    // Require the screenshot stream and the authored soundtrack (when present).
    // Automatic selection can drop video or substitute an image from the audio input.
    '-map', '0:v:0', ...(hasAudio ? ['-map', '1:a:0'] : []),
    // Use the same matrix for RGB screenshots and the exported video's signal.
    // With no matrix, the encoder can emit BT.601 samples that HD players read as BT.709.
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-colorspace', 'bt709', '-color_range', 'tv',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    '-t', encoderDuration, '-movflags', '+faststart',
    ...(path.extname(pending) ? [] : ['-f', 'mp4']), pending,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  // Attach rejection handlers immediately, even while evaluating frames.
  const finished = new Promise((resolve, reject) => {
    ff.once('error', (e) => reject(new Error(`Could not start ffmpeg: ${e.message}`)));
    ff.once('close', (code, exitSignal) => resolve({ code, exitSignal }));
  });
  // A closed pipe may never emit drain. Cancel only the active wait, without
  // retaining a promise handler for each frame until the encoder exits.
  const writing = new AbortController();
  const { signal } = writing;
  let pipeError;
  ff.stdin.on('error', (error) => {
    pipeError ??= error;
    writing.abort(error);
  });
  const exitMessage = ({ code, exitSignal }) => exitSignal
    ? `ffmpeg terminated by signal ${exitSignal}` : `ffmpeg exited with code ${code}`;
  finished.then(
    (result) => writing.abort(new Error(`${exitMessage(result)} while recording`)),
    (error) => writing.abort(error),
  );
  abortEncoder = async () => {
    ff.stdin.destroy();
    // This encode has already failed. Its staged file will be discarded, so
    // do not wait for a stalled encoder to handle a graceful signal.
    if (ff.exitCode === null && ff.signalCode === null) ff.kill('SIGKILL');
    await finished.catch(() => {});
  };

  // An encoder failure can arrive while Chrome is still evaluating a frame or
  // taking a screenshot. Race the whole pump once (not once per frame), so
  // cleanup can close the browser without waiting on the pending operation.
  const stopped = once(signal, 'abort').then(() => { throw signal.reason; });
  async function sendFrames() {
    const t0 = Date.now();
    let previousProgressSecond = -1;
    for (let f = 0; f < frames; f++) {
      signal.throwIfAborted();
      await page.evaluate(prepareFrame, (f * 1000) / fps);
      if (pageErrors.length) throw pageErrors[0];
      signal.throwIfAborted();
      const png = await page.screenshot({ type: 'png' });
      if (pageErrors.length) throw pageErrors[0];
      signal.throwIfAborted();
      if (!ff.stdin.write(png)) {
        try {
          await once(ff.stdin, 'drain', { signal });
        } catch (error) {
          throw signal.reason ?? error;
        }
      }
      // Report the first frame at or after each timeline second, also at fractional rates.
      const progressSecond = Math.floor(f / fps);
      if (progressOpen && progressSecond > previousProgressSecond) {
        previousProgressSecond = progressSecond;
        process.stdout.write(`\r${f}/${frames} frames, ${((Date.now() - t0) / 1000).toFixed(0)}s elapsed`);
      }
    }
  }
  await Promise.race([sendFrames(), stopped, pageFailed]);
  ff.stdin.end();
  const result = await watchPage(finished);
  abortEncoder = undefined;
  if (result.code !== 0) throw new Error(exitMessage(result));
  if (pipeError) throw pipeError;
  if (pageErrors.length) throw pageErrors[0];
  // Never publish a manifest that depends on files removed with the staging directory.
  const entries = await readdir(outputDir);
  const staged = entries.length === 1 && entries[0] === path.basename(pending) ? await lstat(pending) : undefined;
  if (!staged?.isFile()) {
    throw new Error('Encoder did not produce a single output file; use a single-file format such as MP4');
  }
  if (staged.size === 0) throw new Error('Encoder produced an empty recording');
  if (pageErrors.length) throw pageErrors[0];
  cancellation.signal.throwIfAborted();
  await rename(pending, out);
  if (progressOpen) console.log(`\nWrote ${out}`);
} catch (error) {
  if (!cancellation.signal.aborted) {
    recordingFailure = { error };
    throw error;
  }
} finally {
  try {
    await cleanup();
  } catch (cleanupError) {
    if (!recordingFailure) throw cleanupError;
    throw new AggregateError([recordingFailure.error, cleanupError],
      'Recording failed and cleanup also failed', { cause: recordingFailure.error });
  } finally {
    for (const [name, interrupt] of interrupts) process.off(name, interrupt);
  }
}

async function cleanup() {
  if (abortEncoder) await abortEncoder();
  try {
    await browser?.close();
  } finally {
    server.close();
    try {
      if (outputDir) await rm(outputDir, { recursive: true, force: true });
    } finally {
      if (tmp) await rm(tmp, { recursive: true, force: true });
    }
  }
}
