#!/usr/bin/env node
// Export a web animation to MP4: screenshot every frame in headless Chrome, render the audio track
// inside the page with OfflineAudioContext, then mux both with ffmpeg.
// The page must load capture.js and call Stillmotion.installCapture (see README).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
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
  --width <px>      video width (default: 1920)
  --height <px>     video height (default: width × 9/16)
  --seconds <n>     record only the first n seconds
  --chrome <path>   Chrome/Chromium executable (default: installed Google Chrome)
  -h, --help        show this help`;

const { values: opt } = parseArgs({
  options: {
    page: { type: 'string' },
    root: { type: 'string' },
    out: { type: 'string', default: 'out.mp4' },
    fps: { type: 'string', default: '30' },
    width: { type: 'string', default: '1920' },
    height: { type: 'string' },
    seconds: { type: 'string' },
    chrome: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (opt.help || !opt.page) {
  console.log(USAGE);
  process.exit(opt.help ? 0 : 1);
}

const fps = Number(opt.fps);
const width = Number(opt.width);
const height = opt.height ? Number(opt.height) : Math.round((width * 9) / 16);
const pagePath = path.resolve(opt.page);
const root = path.resolve(opt.root ?? path.dirname(path.dirname(pagePath)));
const out = path.resolve(opt.out);
const relPage = path.relative(root, pagePath);
if (relPage.startsWith('..')) throw new Error(`--page must be inside --root (${root})`);

// GPU rendering makes WebGL pages much faster; Metal is the reliable ANGLE backend on macOS
const gpuArgs = process.platform === 'darwin' ? ['--use-angle=metal', '--ignore-gpu-blocklist'] : ['--ignore-gpu-blocklist'];
const { server, origin } = await startStaticServer(root);
let browser, tmp, outputDir, abortEncoder;
try {
  browser = await puppeteer.launch({
    headless: true,
    args: gpuArgs,
    ...(opt.chrome ? { executablePath: opt.chrome } : { channel: 'chrome' }),
  });
  tmp = await mkdtemp(path.join(tmpdir(), 'stillmotion-'));
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e));
  await page.setViewport({ width, height, deviceScaleFactor: 1 });
  const pageUrl = relPage.split(path.sep).map(encodeURIComponent).join('/');
  await page.goto(`${origin}/${pageUrl}?capture=1`, { waitUntil: 'load' });
  await page.evaluate(() => document.fonts.ready);
  if (pageErrors.length) throw pageErrors[0];
  if (!(await page.evaluate(() => typeof window.capture?.renderAt === 'function'))) {
    throw new Error('Page did not call Stillmotion.installCapture() — see README "Page contract"');
  }

  const totalMs = await page.evaluate(() => capture.duration);
  const durationMs = opt.seconds ? Math.min(Number(opt.seconds) * 1000, totalMs) : totalMs;

  const wav = path.join(tmp, 'audio.wav');
  const hasAudio = await page.evaluate(() => capture.audioWav !== undefined);
  if (hasAudio) {
    await writeFile(wav, Buffer.from(await page.evaluate(() => capture.audioWav()), 'base64'));
  }

  // Stage next to the destination so a failed frame or page error cannot
  // replace an existing export. Preserve the suffix for ffmpeg's format detection.
  outputDir = await mkdtemp(path.join(path.dirname(out), '.stillmotion-'));
  const pending = path.join(outputDir, path.basename(out));
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
    ...(hasAudio ? ['-i', wav] : []),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k'] : []),
    '-t', String(durationMs / 1000), '-movflags', '+faststart', pending,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  // Attach rejection handlers immediately, even while evaluating frames.
  const finished = new Promise((resolve, reject) => {
    ff.once('error', (e) => reject(new Error(`Could not start ffmpeg: ${e.message}`)));
    ff.once('close', resolve);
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
  finished.then(
    (code) => writing.abort(new Error(`ffmpeg exited with code ${code} while recording`)),
    (error) => writing.abort(error),
  );
  abortEncoder = async () => {
    ff.stdin.destroy();
    if (ff.exitCode === null && ff.signalCode === null) ff.kill();
    await finished.catch(() => {});
  };

  const frames = Math.round((durationMs / 1000) * fps);
  const t0 = Date.now();
  for (let f = 0; f < frames; f++) {
    await page.evaluate((t) => capture.renderAt(t), (f * 1000) / fps);
    const png = await page.screenshot({ type: 'png' });
    signal.throwIfAborted();
    if (!ff.stdin.write(png)) {
      try {
        await once(ff.stdin, 'drain', { signal });
      } catch (error) {
        throw signal.reason ?? error;
      }
    }
    if (f % fps === 0) process.stdout.write(`\r${f}/${frames} frames, ${((Date.now() - t0) / 1000).toFixed(0)}s elapsed`);
  }
  ff.stdin.end();
  const code = await finished;
  abortEncoder = undefined;
  if (code !== 0) throw new Error(`ffmpeg exited with code ${code}`);
  if (pipeError) throw pipeError;
  if (pageErrors.length) throw pageErrors[0];
  await rename(pending, out);
  console.log(`\nWrote ${out}`);
} finally {
  if (abortEncoder) await abortEncoder();
  try {
    await browser?.close();
  } finally {
    server.close();
    if (outputDir) await rm(outputDir, { recursive: true, force: true });
    if (tmp) await rm(tmp, { recursive: true, force: true });
  }
}
