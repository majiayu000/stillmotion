// Opt-in integration check: real Chrome frames, ffmpeg encoding and ffprobe streams.
// Kept outside test/ so the ordinary unit suite needs no browser or encoder.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';
import { assertAudioWindow, assertFrameTimes } from './frame-times.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../', import.meta.url));
const scratch = await mkdtemp(path.join(tmpdir(), 'stillmotion-browser-smoke-'));
const chromeArgs = process.env.CHROME_PATH ? ['--chrome', process.env.CHROME_PATH] : [];

function record(page, servedRoot, output, audioExpected, { seconds = 1, fps = 10, frames = 10 } = {}) {
  execFileSync(process.execPath, [
    path.join(root, 'record.mjs'), '--page', page, '--root', servedRoot,
    '--out', output, '--seconds', String(seconds), '--fps', String(fps), '--width', '320', '--height', '180',
    ...chromeArgs,
  ], { cwd: root, stdio: 'inherit', timeout: 60_000 });
  const { streams, frames: probedFrames } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-count_frames', '-show_frames', '-show_streams', '-show_entries',
    'stream=codec_type,codec_name,width,height,nb_read_frames,avg_frame_rate,duration,start_time,sample_rate,time_base:frame=media_type,pts',
    '-of', 'json', output,
  ], { encoding: 'utf8', timeout: 15_000 }));
  const video = streams.filter(stream => stream.codec_type === 'video');
  const audio = streams.filter(stream => stream.codec_type === 'audio');
  assert.equal(video.length, 1);
  assert.equal(video[0].codec_name, 'h264');
  assert.equal(video[0].width, 320);
  assert.equal(video[0].height, 180);
  assert.equal(Number(video[0].nb_read_frames), frames);
  assertFrameTimes(probedFrames, video[0].time_base, fps, frames);
  const [rate, scale] = video[0].avg_frame_rate.split('/').map(Number);
  assert.ok(scale > 0 && rate === fps * scale,
    `Expected ${fps} fps, ffprobe reported ${video[0].avg_frame_rate}`);
  assert.ok(Math.abs(Number(video[0].duration) - frames / fps) < 0.05);
  assert.equal(audio.length, audioExpected ? 1 : 0);
  if (audioExpected) {
    assert.equal(audio[0].codec_name, 'aac');
    assertAudioWindow(audio[0], seconds);
  }
}

// Exercise motion preferences without starting audio or encoding a video.
async function checkBasicPreview() {
  const demo = new URL('../examples/basic/index.html', import.meta.url);
  const browser = await puppeteer.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    const page = await browser.newPage();
    const preference = value => page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value }]);
    const transform = () => page.$eval('.dot', dot => getComputedStyle(dot).transform);
    await preference('no-preference');
    await page.goto(demo.href);
    assert.notEqual(await transform(), 'none', 'ordinary preview should animate');

    await preference('reduce');
    assert.equal(await transform(), 'none', 'the live preference change should stop visible motion');
    await page.reload();
    assert.equal(await transform(), 'none', 'a viewer who already prefers reduced motion starts still');
    // Re-enabling motion must not start a new off-beat bounce animation.
    const reducedAnimation = await page.evaluateHandle(() => document.querySelector('.dot').getAnimations()[0]);
    await preference('no-preference');
    assert.notEqual(await transform(), 'none');
    assert.ok(await page.evaluate(previous => Boolean(previous) &&
      document.querySelector('.dot').getAnimations()[0] === previous, reducedAnimation));

    await preference('reduce');
    demo.search = 'capture=1';
    await page.goto(demo.href);
    const poses = await page.evaluate(() => [0, 500].map(t => {
      window.capture.renderAt(t);
      return getComputedStyle(document.querySelector('.dot')).transform;
    }));
    assert.notEqual(poses[0], poses[1], 'the recorder must still capture the authored bounce');
  } finally {
    await browser.close();
  }
}

try {
  await checkBasicPreview();
  record(path.join(root, 'examples/basic/index.html'), root, path.join(scratch, 'basic.mp4'), true);
  await copyFile(path.join(root, 'capture.js'), path.join(scratch, 'capture.js'));
  // A filename may contain a fragment marker, a percent sign and non-ASCII text.
  const silent = path.join(scratch, 'silent #100% 中文.html');
  // A WebGL page may import a glTF model as JSON. Native module imports
  // reject application/octet-stream even if the resource contains valid JSON.
  await writeFile(path.join(scratch, 'scene.gltf'), JSON.stringify({
    asset: { version: '2.0' }, scenes: [{ name: 'Silent scene' }], scene: 0,
  }));
  await writeFile(path.join(scratch, 'palette.bin'), Buffer.from([0, 0, 0, 32, 192, 80, 255, 255, 255]));
  await writeFile(path.join(scratch, 'badge.svgz'), gzipSync(
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="#20c050"/></svg>'
  ));
  await writeFile(silent, `<!doctype html>
<html><body><output id="clock"></output><script src="capture.js"></script>
<script>const capture = false;</script><script type="module">
import model from './scene.gltf' with { type: 'json' };
const label = model.scenes[model.scene].name;
async function update(t) {
  if (t === 0) {
    const badge = new Image();
    badge.src = './badge.svgz';
    await badge.decode();
    const canvas = document.body.appendChild(document.createElement('canvas'));
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(badge, 0, 0);
    if (ctx.getImageData(4, 4, 1, 1).data.join() !== '32,192,80,255')
      throw Error('Compressed SVG did not render its authored color');
    const response = await fetch('./palette.bin', {headers: {Range: 'bytes=3-5'}});
    const color = new Uint8Array(await response.arrayBuffer());
    if (response.status !== 206 || color.join() !== '32,192,80') throw Error('Incorrect palette byte range');
    document.body.style.backgroundColor = 'rgb(' + color.join() + ')';
  }
  document.getElementById('clock').textContent = label + ': ' + t;
}
// Simulate a scene that finishes loading assets after the document is ready.
window.addEventListener('load', () => {
  setTimeout(() => Stillmotion.installCapture({ duration: 1000, update }), 250);
}, { once: true });
</script></body></html>`);
  const silentOutput = path.join(scratch, 'silent.mp4');
  record(silent, scratch, silentOutput, false);
  // The page paints its background from the palette. Check both the advertised
  // matrix and the stored samples: tagging BT.601 bytes as BT.709 is not enough.
  const color = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_space,color_range',
    '-of', 'json', silentOutput,
  ], { encoding: 'utf8', timeout: 15_000 })).streams[0];
  assert.equal(color.color_space, 'bt709');
  assert.equal(color.color_range, 'tv');
  const pixel = execFileSync('ffmpeg', [
    '-v', 'error', '-i', silentOutput, '-vf', 'scale=in_color_matrix=bt709,format=rgb24,crop=1:1:160:90',
    '-frames:v', '1', '-f', 'rawvideo', 'pipe:1',
  ], { timeout: 15_000 });
  const expected = [32, 192, 80];
  assert.ok(pixel.length === 3 && expected.every((v, i) => Math.abs(v - pixel[i]) <= 4),
    `Expected palette ${expected}, decoded ${[...pixel]}`);
  // An SVG loaded via <object> has its own document and animation clock.
  await writeFile(path.join(scratch, 'animated.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80">
<style>@keyframes fade { from { opacity: .2; } to { opacity: 1; } } rect { animation: fade 1s infinite linear; }</style>
<rect width="80" height="80" fill="green"/></svg>`);
  const objectPage = path.join(scratch, 'object.html');
  await writeFile(objectPage, `<!doctype html><object id="art" type="image/svg+xml" data="animated.svg"></object>
<script src="capture.js"></script><script>
window.addEventListener('load', () => {
  const animation = document.getElementById('art').contentDocument.getAnimations()[0];
  Stillmotion.installCapture({ duration: 300, update(t) {
    if (!animation || animation.currentTime === null || Math.abs(animation.currentTime - t) > 0.1)
      throw Error('Embedded SVG animation did not reach virtual time ' + t);
  } });
});
</script>`);
  record(objectPage, scratch, path.join(scratch, 'object.mp4'), false, { seconds: 0.3, fps: 10, frames: 3 });
  // <embed> has no contentDocument; the SVG document is available through getSVGDocument().
  const embedPage = path.join(scratch, 'embed.html');
  await writeFile(embedPage, `<!doctype html><embed id="art" type="image/svg+xml" src="animated.svg">
<script src="capture.js"></script><script>
window.addEventListener('load', () => {
  const animation = document.getElementById('art').getSVGDocument()?.getAnimations()[0];
  Stillmotion.installCapture({ duration: 300, update(t) {
    if (!animation || animation.playState !== 'paused' || animation.currentTime === null || Math.abs(animation.currentTime - t) > 0.1)
      throw Error('Embed SVG animation did not reach virtual time ' + t);
  } });
});
</script>`);
  record(embedPage, scratch, path.join(scratch, 'embed.mp4'), false, { seconds: 0.3, fps: 10, frames: 3 });
  // The page argument can use another alias for the served root. Inside that
  // root the browser needs the authored URL, even if the HTML is itself a link.
  const site = path.join(scratch, 'site');
  await mkdir(path.join(site, 'slides'), { recursive: true });
  await symlink('site', path.join(scratch, 'site-alias'), 'dir');
  await symlink('../page.html', path.join(site, 'slides', 'entry.html'));
  await writeFile(path.join(site, 'page.html'), '<!doctype html><script src="./capture.js"></script><script>Stillmotion.installCapture({duration:100, update() {}})</script>');
  await copyFile(path.join(root, 'capture.js'), path.join(site, 'slides', 'capture.js'));
  record(path.join(scratch, 'site-alias', 'slides', 'entry.html'), site, path.join(scratch, 'aliased.mp4'), false,
    { seconds: 0.1, fps: 10, frames: 1 });
  // CSS animation rates can change during a capture without jumping back to frame zero.
  const ratePage = path.join(scratch, 'playback-rate.html');
  await writeFile(ratePage, `<!doctype html>
<style>@keyframes fade {from {opacity:0} to {opacity:1}} #box {animation:fade 1s linear both}</style>
<div id="box"></div><script src="capture.js"></script><script>
const box = document.getElementById("box"), animation = box.getAnimations()[0];
animation.playbackRate = 2;
const marker = document.body.appendChild(document.createElement('i'));
const jump = marker.animate([{opacity:0}, {opacity:1}], {duration:1000, fill:'both'});
const stretch = marker.animate([{transform:'scale(1)'}, {transform:'scale(2)'}], {duration:250, fill:'both'});
const reverseMarker = document.body.appendChild(document.createElement('i'));
const reversing = reverseMarker.animate([{opacity:0}, {opacity:1}], {duration:1000, fill:'both'});
const speedMarker = document.body.appendChild(document.createElement('i'));
const speeding = speedMarker.animate([{opacity:0}, {opacity:1}], {duration:1000, fill:'both'});
Stillmotion.installCapture({ duration:2000, update(t) {
  const expected = {0:0, 250:0.5, 500:0.5, 750:0.25, 1000:0, 1250:1, 1500:1, 1750:0.5}[t];
  const seen = Number(getComputedStyle(box).opacity);
  if (Math.abs(seen - expected) > 0.001)
    throw Error("At " + t + "ms: expected opacity " + expected + ", got " + seen);
  if (t === 750) stretch.effect.updateTiming({duration:1500});
  if (t === 1000 && stretch.currentTime !== 500)
    throw Error("Extending the held effect jumped its playhead to " + stretch.currentTime);
  if (t === 250) jump.finish();
  if (t === 500 && Number(getComputedStyle(marker).opacity) !== 1)
    throw Error("The page's finished animation did not retain its endpoint");
  if (t === 500) jump.play();
  if (t === 750 && Math.abs(Number(getComputedStyle(marker).opacity) - 0.25) > 0.001)
    throw Error("The page's replayed animation did not advance from its restart");
  if (t === 750) {
    jump.currentTime = 600;
    jump.play();
  }
  if (t === 1000 && Math.abs(Number(getComputedStyle(marker).opacity) - 0.85) > 0.001)
    throw Error("Seeking then playing lost the new position");
  // reverse() and updatePlaybackRate() may commit their pending rate only
  // when the capture's pause and currentTime seek complete.
  if (t === 250) {
    speeding.play();
    speeding.updatePlaybackRate(2);
  }
  if (t === 500) {
    if (Math.abs(speeding.currentTime - 750) > 0.01)
      throw Error("The pending speed change was delayed by one capture frame");
    reversing.reverse();
  }
  if (t === 750 && Math.abs(reversing.currentTime - 250) > 0.01)
    throw Error("The pending reversal was delayed by one capture frame");
  if (t === 250) animation.playbackRate = 0;
  if (t === 500) animation.playbackRate = -1;
  if (t === 750) animation.playbackRate = -4;
  if (t === 1000) animation.playbackRate = 4;
  if (t === 1500) animation.playbackRate = -2;
}});
</script>`);
  record(ratePage, scratch, path.join(scratch, 'playback-rate.mp4'), false, { seconds: 2, fps: 4, frames: 8 });
  // A same-origin iframe has a separate animation list and timeline constructors.
  const framed = path.join(scratch, 'framed.html');
  // A framed XHTML document must navigate as markup, not as a binary download.
  await writeFile(path.join(scratch, 'panel.xhtml'),
    '<html xmlns="http://www.w3.org/1999/xhtml"><body><p id="label">Scene</p></body></html>');
  await writeFile(framed, `<!doctype html><iframe></iframe><iframe id="panel" src="panel.xhtml"></iframe><script src="capture.js"></script><script>
const frame = document.querySelector('iframe'), doc = frame.contentDocument;
doc.body.innerHTML = '<div id="box"></div><div id="scroller" style="height:20px;overflow:auto"><div style="height:200px"></div></div>';
const box = doc.getElementById('box'), scroller = doc.getElementById('scroller');
const timed = box.animate([{opacity:0}, {opacity:1}], {duration:1000, fill:'both'});
const scroll = box.animate([{color:'red'}, {color:'blue'}], {
  timeline:new frame.contentWindow.ScrollTimeline({source:scroller}), duration:'auto'
});
Stillmotion.installCapture({duration:750, update(t) {
  if (t === 0) {
    const panel = document.getElementById('panel').contentDocument;
    if (panel?.contentType !== 'application/xhtml+xml' || panel.getElementById('label')?.textContent !== 'Scene')
      throw Error('The XHTML iframe did not load as its authored document');
  }
  if (t === 500) {
    const opacity = Number(frame.contentWindow.getComputedStyle(box).opacity);
    if (timed.playState !== 'paused' || Math.abs(opacity - 0.5) > 0.001 || scroll.playState === 'paused')
      throw Error('Unexpected iframe capture at ' + t + 'ms: ' + [opacity, timed.playState, scroll.playState]);
  }
}});
</script>`);
  record(framed, scratch, path.join(scratch, 'framed.mp4'), false, { seconds:0.75, fps:4, frames:3 });
  // An exact half frame rounds up, unlike a clip just below that boundary.
  record(silent, scratch, path.join(scratch, 'tie.mp4'), false, { seconds: 0.58, fps: 25, frames: 15 });
  record(silent, scratch, path.join(scratch, 'below.mp4'), false, { seconds: 0.579, fps: 25, frames: 14 });
  // FFmpeg truncates fractional microseconds in -t before picking the last video frame.
  record(silent, scratch, path.join(scratch, 'micros.mp4'), false, { seconds: 0.0833334, fps: 30, frames: 3 });
  // Animations in nested open shadow trees are absent from document.getAnimations().
  const shadow = path.join(scratch, 'shadow.html');
  await writeFile(shadow, `<!doctype html>
<div id="host"></div><script src="capture.js"></script><script>
const outer = document.getElementById('host').attachShadow({ mode: 'open' });
const innerHost = document.createElement('div');
outer.append(innerHost);
const inner = innerHost.attachShadow({ mode: 'open' });
inner.innerHTML = '<style>@keyframes fade { from { opacity: 0 } to { opacity: 1 } } .box { width: 20px; height: 20px; background: blue; animation: fade 1s linear both }</style><div class="box"></div>';
const box = inner.querySelector('.box');
Stillmotion.installCapture({ duration: 800, update(t) {
  if (t === 500) {
    const a = box.getAnimations()[0];
    const opacity = Number(getComputedStyle(box).opacity);
    if (a?.playState !== 'paused' || Math.abs(opacity - 0.5) > 0.001) {
      throw new Error('Expected nested shadow opacity 0.5 on the paused virtual clock; got ' + opacity + ' (' + a?.playState + ')');
    }
  }
} });
</script>`);
  record(shadow, scratch, path.join(scratch, 'shadow.mp4'), false, { seconds: 0.8, frames: 8 });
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

  // Even when ffmpeg can produce a file, it must contain the screenshot video
  // and, when supplied, the soundtrack. A failed export preserves the old file.
  const dialogPage = path.join(scratch, 'dialog.html');
  await writeFile(dialogPage, `<!doctype html><script src="capture.js"></script><script>
Stillmotion.installCapture({ duration: 100, update() { alert('preview needs attention'); } });
</script>`);
  const imageAudio = path.join(scratch, 'image-instead-of-audio.html');
  await writeFile(imageAudio, `<!doctype html><script src="capture.js"></script><script>
Stillmotion.installCapture({ duration: 100, update() {}, audio() {
  return document.createElement('canvas').toDataURL('image/png').split(',')[1];
} });
</script>`);
  // A valid WAV header and whole PCM samples are not enough: the file may
  // end before the declared data chunk does. Do not publish the decoded prefix.
  const truncatedAudio = path.join(scratch, 'truncated-audio.html');
  await writeFile(truncatedAudio, `<!doctype html><script src="capture.js"></script><script src="audio.js"></script><script>
Stillmotion.installCapture({ duration: 100, update() {}, async audio() {
  const wav = await Stillmotion.audio.renderWavBase64(0.1, [], {}, 8000);
  return btoa(atob(wav).slice(0, 44 + 400 * 4)); // 50ms of the promised 100ms
} });
</script>`);
  // Valid 8 kHz stereo PCM metadata, but no samples. Stream mapping alone
  // accepts this input and can leave a successful MP4 without an audio track.
  const emptyAudio = path.join(scratch, 'empty-audio.html');
  await writeFile(emptyAudio, `<!doctype html><script src="capture.js"></script><script>
Stillmotion.installCapture({ duration: 100, update() {}, audio() {
  return 'UklGRiQAAABXQVZFZm10IBAAAAABAAIAQB8AAAB9AAAEABAAZGF0YQAAAAA=';
} });
</script>`);
  for (const [page, name, diagnostic] of [
    [smil, 'audio-only.aac', /adts|only audio/i],
    [imageAudio, 'missing-audio.mp4', /matches no streams/i],
    [dialogPage, 'dialog.mp4', /Cannot record a page with an open JavaScript alert dialog/],
    [truncatedAudio, 'truncated-audio.mp4', /corrupt|invalid data/i],
    [emptyAudio, 'empty-audio.mp4', /empty output/i],
  ]) {
    const output = path.join(scratch, name);
    await writeFile(output, 'previous recording');
    const child = spawnSync(process.execPath, [path.join(root, 'record.mjs'),
      '--page', page, '--root', scratch, '--out', output, '--seconds', '0.1',
      '--fps', '10', '--width', '320', '--height', '180', ...chromeArgs,
    ], { cwd: root, encoding: 'utf8', timeout: 60_000 });
    if (child.error) throw child.error;
    assert.equal(child.status, 1, child.stderr);
    assert.match(child.stderr, diagnostic);
    assert.equal(await readFile(output, 'utf8'), 'previous recording');
  }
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
  const progressAnimation = path.join(scratch, 'progress-animation.html');
  await writeFile(progressAnimation, `<!doctype html>
<style>
body { timeline-scope:--track }
#scroller { height:100px; width:220px; overflow:auto; scroll-timeline:--track block }
.space { height:100px }
#target { height:100px; background:green; animation:show linear both; animation-timeline:view() }
@keyframes show { from { opacity:0 } to { opacity:1 } }
#clock, #progress { height:10px; background:red; animation:grow 200ms linear both }
#progress { animation-timeline:--track }
@keyframes grow { from { width:100px } to { width:200px } }
</style><div id="clock"></div><div id="progress"></div>
<div id="scroller"><div class="space"></div><div id="target"></div><div class="space"></div></div>
<script src="capture.js"></script><script>
const scroller = document.getElementById('scroller');
const target = document.getElementById('target'), clock = document.getElementById('clock');
const progress = document.getElementById('progress');
Stillmotion.installCapture({ duration:300, async update(t) {
  scroller.scrollTop = 200 - t;
  // Wait for layout and the compositor's scroll timeline update.
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const opacity = Number(getComputedStyle(target).opacity);
  const clockWidth = parseFloat(getComputedStyle(clock).width);
  const progressWidth = parseFloat(getComputedStyle(progress).width);
  if (!(progress.getAnimations()[0]?.timeline instanceof ScrollTimeline) ||
      !(target.getAnimations()[0]?.timeline instanceof ViewTimeline) ||
      Math.abs(opacity - (1 - t / 200)) > 0.01 ||
      Math.abs(clockWidth - (100 + t / 2)) > 0.25 ||
      Math.abs(progressWidth - (200 - t / 2)) > 0.25) {
    throw new Error('Unexpected mixed animation values at ' + t + ': ' + [opacity, clockWidth, progressWidth]);
  }
} });
</script>`);
  record(progressAnimation, scratch, path.join(scratch, 'progress-animation.mp4'), false, { seconds:0.3, frames:3 });
  console.log('Browser smoke passed: AAC and silent exports, half-frame rounding, and CSS transition retargeting.');
} finally {
  await rm(scratch, { recursive: true, force: true });
}
