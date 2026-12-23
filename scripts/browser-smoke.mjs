// Opt-in integration check: real Chrome frames, ffmpeg encoding and ffprobe streams.
// Kept outside test/ so the ordinary unit suite needs no browser or encoder.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = await mkdtemp(path.join(tmpdir(), 'stillmotion-browser-smoke-'));
const chromeArgs = process.env.CHROME_PATH ? ['--chrome', process.env.CHROME_PATH] : [];

function record(page, servedRoot, output, audioExpected, { seconds = 1, fps = 10, frames = 10 } = {}) {
  execFileSync(process.execPath, [
    path.join(root, 'record.mjs'), '--page', page, '--root', servedRoot,
    '--out', output, '--seconds', String(seconds), '--fps', String(fps), '--width', '320', '--height', '180',
    ...chromeArgs,
  ], { cwd: root, stdio: 'inherit', timeout: 60_000 });
  const { streams } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-count_frames', '-show_streams', '-of', 'json', output,
  ], { encoding: 'utf8', timeout: 15_000 }));
  const video = streams.filter(stream => stream.codec_type === 'video');
  const audio = streams.filter(stream => stream.codec_type === 'audio');
  assert.equal(video.length, 1);
  assert.equal(video[0].codec_name, 'h264');
  assert.equal(video[0].width, 320);
  assert.equal(video[0].height, 180);
  assert.equal(Number(video[0].nb_read_frames), frames);
  assert.ok(Math.abs(Number(video[0].duration) - frames / fps) < 0.05);
  assert.equal(audio.length, audioExpected ? 1 : 0);
  if (audioExpected) assert.equal(audio[0].codec_name, 'aac');
}

try {
  record(path.join(root, 'examples/basic/index.html'), root, path.join(scratch, 'basic.mp4'), true);
  await copyFile(path.join(root, 'capture.js'), path.join(scratch, 'capture.js'));
  // A filename may contain a fragment marker, a percent sign and non-ASCII text.
  const silent = path.join(scratch, 'silent #100% 中文.html');
  await writeFile(silent, `<!doctype html>
<html><body><output id="clock"></output><script src="capture.js"></script><script>
Stillmotion.installCapture({ duration: 1000, update(t) {
  document.getElementById('clock').textContent = String(t);
} });
</script></body></html>`);
  record(silent, scratch, path.join(scratch, 'silent.mp4'), false);
  // An exact half frame rounds up, unlike a clip just below that boundary.
  record(silent, scratch, path.join(scratch, 'tie.mp4'), false, { seconds: 0.58, fps: 25, frames: 15 });
  record(silent, scratch, path.join(scratch, 'below.mp4'), false, { seconds: 0.579, fps: 25, frames: 14 });
  const transition = path.join(scratch, 'retarget.html');
  await writeFile(transition, `<!doctype html>
<style>
#box { width: 100px; height: 32px; background: red; transition: width 1s linear; }
#box.wide { width: 200px; }
</style><div id="box"></div><script src="capture.js"></script><script>
const box = document.getElementById('box');
Stillmotion.installCapture({ duration: 1200, update(t) {
  // Retarget halfway through the original transition. A previous-frame width
  // of 140px would shorten the reversal by one captured frame.
  if (t === 600 && getComputedStyle(box).width !== '150px') {
    throw new Error('Expected width 150px at retarget; saw ' + getComputedStyle(box).width);
  }
  box.classList.toggle('wide', t >= 100 && t < 600);
} });
</script>`);
  record(transition, scratch, path.join(scratch, 'retarget.mp4'), false, { seconds: 1.2, frames: 12 });
  await copyFile(path.join(root, 'audio.js'), path.join(scratch, 'audio.js'));
  const smil = path.join(scratch, 'smil.html');
  await writeFile(smil, `<!doctype html>
<svg id="scene" xmlns="http://www.w3.org/2000/svg" width="200" height="50">
<rect id="box" x="0" y="0" width="20" height="20"><animate attributeName="x" from="0" to="100" dur="1s" fill="freeze"/></rect>
</svg><output id="overlay"></output><script src="capture.js"></script><script src="audio.js"></script><script>
const svg = document.getElementById('scene');
const rect = document.getElementById('box');
Stillmotion.installCapture({ duration: 1000, svg, update(t) {
  const x = rect.x.animVal.value;
  if (t === 0 && Math.abs(x) > 0.01) throw new Error('Expected animated SVG x=0 at first frame; saw ' + x);
  if (t === 500 && Math.abs(x - 50) > 0.01) throw new Error('Expected animated SVG x=50 at 500ms; saw ' + x);
  document.getElementById('overlay').textContent = x;
}, async audio() {
  await new Promise(resolve => setTimeout(resolve, 400));
  const ctx = new OfflineAudioContext(1, 44100, 44100);
  const buffer = await ctx.startRendering();
  return Stillmotion.audio.encodeWav(buffer);
} });
</script>`);
  record(smil, scratch, path.join(scratch, 'smil.mp4'), true);
  // A computed seek point can differ from an authored decimal cue by one
  // floating-point step. It must still render the audible cue, not silence.
  await copyFile(path.join(root, 'audio.js'), path.join(scratch, 'audio.js'));
  await copyFile(path.join(root, 'voices.js'), path.join(scratch, 'voices.js'));
  const seekAudio = path.join(scratch, 'seek-audio.html');
  await writeFile(seekAudio, `<!doctype html>
<script src="capture.js"></script><script src="audio.js"></script><script src="voices.js"></script><script>
Stillmotion.installCapture({ duration: 100, update() {}, async audio() {
  const ctx = new OfflineAudioContext(1, 4410, 44100);
  const out = ctx.createGain();
  out.connect(ctx.destination);
  Stillmotion.audio.schedule(out, 0, [{ t: 0.3, kind: 'click' }], Stillmotion.voices, 0.1 + 0.2);
  const rendered = await ctx.startRendering();
  const peak = Math.max(...rendered.getChannelData(0).map(Math.abs));
  if (peak < 0.01) throw new Error('Expected audible click at seek boundary; peak ' + peak);
  return Stillmotion.audio.encodeWav(rendered);
} });
</script>`);
  record(seekAudio, scratch, path.join(scratch, 'seek-audio.mp4'), true,
    { seconds: 0.1, frames: 1 });
  // Finished non-filling CSS animations disappear from getAnimations().
  // An authored animation must survive audio preparation before frame zero.
  const startup = path.join(scratch, 'startup-animation.html');
  await writeFile(startup, `<!doctype html>
<style>
#box { width: 100px; height: 32px; background: red; animation: grow 200ms linear; }
@keyframes grow { from { width: 100px; } to { width: 200px; } }
</style><div id="box"></div><script src="capture.js"></script><script src="audio.js"></script><script>
const box = document.getElementById('box');
Stillmotion.installCapture({ duration: 300, update(t) {
  if (t === 100 && Math.abs(parseFloat(getComputedStyle(box).width) - 150) > 0.1) {
    throw new Error('Expected startup animation at 150px; saw ' + getComputedStyle(box).width);
  }
}, async audio() {
  await new Promise(resolve => setTimeout(resolve, 400));
  return Stillmotion.audio.renderWavBase64(0.3, [], {});
} });
</script>`);
  record(startup, scratch, path.join(scratch, 'startup.mp4'), true, { seconds: 0.3, frames: 3 });
  const asyncAnimation = path.join(scratch, 'async-animation.html');
  await writeFile(asyncAnimation, `<!doctype html>
<style>
#box { width:100px; height:32px; background:red }
#box.go { animation:grow 200ms linear }
@keyframes grow { from { width:100px } to { width:200px } }
</style><div id="box"></div><script src="capture.js"></script><script>
const box = document.getElementById('box');
Stillmotion.installCapture({ duration:400, async update(t) {
  if (t === 100) {
    box.classList.add('go');
    await new Promise(resolve => setTimeout(resolve, 400));
  }
  if (t === 200 && Math.abs(parseFloat(getComputedStyle(box).width) - 150) > 0.1) {
    throw new Error('Expected async-started animation width 150px; saw ' + getComputedStyle(box).width);
  }
} });
</script>`);
  record(asyncAnimation, scratch, path.join(scratch, 'async-animation.mp4'), false, { seconds:0.4, frames:4 });
  console.log('Browser smoke passed: AAC and silent exports, half-frame rounding, and CSS transition retargeting.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
