# stillmotion

[![CI](https://github.com/majiayu000/stillmotion/actions/workflows/ci.yml/badge.svg)](https://github.com/majiayu000/stillmotion/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Turn browser animations into frame-exact MP4 videos with synthesized sound.**

Every frame is still; strung together, they move. stillmotion records a web page one frame at a time in headless Chrome: it freezes time-based CSS animations, CSS transitions, SVG/SMIL animations and your own render loop at an exact timestamp, takes a screenshot, renders the soundtrack offline from the same timeline, and muxes both with ffmpeg.

Because time is virtual, a frame that takes two seconds to render still lands at exactly `n / fps` in the video. No dropped frames, no audio drift, regardless of how heavy the page is (WebGL scenes included).

## Features

- **Frame-exact capture** of CSS animations/transitions (via the Web Animations API), SVG/SMIL, and anything your code draws for a given time `t`, including Three.js / WebGL.
- **Synthesized sound, zero assets.** Describe sound as a list of timed cues; play it live in the browser or render it offline into the video's audio track. One timeline, so picture and sound always line up.
- **14 built-in voices**: chord pads, whooshes, chimes, plucks, an electric-motor whine, door thuds and more, all generated with oscillators and filtered noise.
- **Tiny and dependency-free in the browser**: three plain scripts, no build step. The recorder CLI depends only on `puppeteer-core` and uses your installed Chrome.

## Requirements

- Node.js 22.12.0+
- Google Chrome (or pass any Chromium build with `--chrome`)
- `ffmpeg` on your `PATH`

## Install

```bash
npm install --save-dev github:majiayu000/stillmotion
```

## Quick start

From the project where you installed stillmotion, record the bundled bouncing-dot example:

```bash
npx stillmotion --page node_modules/stillmotion/examples/basic/index.html --root node_modules/stillmotion --out bounce.mp4
```

To watch it live, serve `node_modules/stillmotion` with a local web server and open `/examples/basic/index.html`. Click the page to toggle sound, or Tab to the Sound button and press Enter or Space.

## Page contract

For a page in your npm project root, serve that root and load the scripts below. They are classic scripts that attach to `window.Stillmotion`. If you copy them into a public asset directory, point the URLs there instead.

```html
<script src="./node_modules/stillmotion/audio.js"></script>    <!-- cue scheduling, live player, offline WAV render -->
<script src="./node_modules/stillmotion/capture.js"></script>  <!-- frame-exact capture hook -->
<script src="./node_modules/stillmotion/voices.js"></script>   <!-- optional: built-in voices -->
```

When the recorder opens your page it adds `?capture=1`. In that mode, drive the page from virtual time instead of `requestAnimationFrame`, and register a capture hook:

```js
const { isCapture, installCapture } = Stillmotion;

function update(ms) {
  // Put the page into the state it should have at `ms`.
  // For WebGL, render synchronously here (e.g. renderer.render(scene, camera)).
}

if (isCapture) {
  installCapture({
    duration: 12000,                 // total length in ms
    update,                          // called once per frame with the virtual time
    svg: document.querySelector('svg'), // optional: root <svg> whose SMIL animations should be seeked
  });
} else {
  const start = performance.now();
  const loop = () => { update(performance.now() - start); requestAnimationFrame(loop); };
  loop();
}
```

Omit `svg` or pass `null` for a scene without a SMIL clock. Any other supplied value must provide `pauseAnimations()` and `setCurrentTime()`; invalid values are rejected before capture changes the page.

Capture mode freezes the supplied SVG/SMIL clock at installation, so even the first frame samples the virtual clock rather than elapsed preparation time. Previously captured CSS animations and the already-paused SVG/SMIL clock advance to the current virtual time before `update(ms)`, so retargeted transitions and sampled SVG geometry use the current frame. If `update(ms)` returns a promise, CSS animations already present when it returns are frozen before waiting, and the recorder seeks animations still present when the promise settles and SMIL before taking the screenshot. Start short finite animations before the first await or immediately before resolving the update, so they cannot finish while asynchronous work is pending. Return the promise for any work that must finish before the frame is ready. A rejected update fails the recording. Synchronous updates still seek immediately.

Time-based CSS animations and transitions need nothing extra: the recorder advances each animation from the frame where it first appears, using its playback rate. Changing `animation.playbackRate` in `update(ms)` changes its speed from that frame onward. During an update, you can set `animation.currentTime` on a recorder-paused animation to jump to a position within its effect. The next frames advance from that position, including when you seek and immediately call `play()` in the same update. A new finite animation or forward infinite loop created during an update also keeps a seek inside its effect if playback is still pending with no start time; existing animations at capture installation still use their usual startup origin. Calling `animation.finish()` during an update moves an animation to its playback endpoint if it remains in the capture list, including a new finite animation finished before that update settles. An animation that the page has already paused when capture first sees it keeps its authored position, including manual seeks, until the page resumes it. A zero rate holds its position, and a finite animation that starts in reverse counts down from its effect end. A running infinite animation first discovered in reverse counts down from its current position. Extending a forward animation’s duration after it reaches its end continues from the held position. When a finite animation reaches its playback boundary, it holds there; changing direction later moves it back immediately if it is still in the capture list. If the recorder observes an idle animation that was discovered in the preceding full seek, replaying it starts a fresh virtual clock. A cancellation of an animation absent from that preceding seek, or a cancel-and-replay completed entirely between seeks (including within one synchronous update), cannot be detected this way. Calling `play()` during an update at a finite animation’s playback boundary restarts it from the opposite endpoint. Resuming it mid-effect keeps its clock. This includes animations inside open shadow roots and same-origin documents loaded by `<iframe>`, `<object>` or `<embed>`, even when they appear during an update. For example, CSS animations in an SVG loaded with `<object data="scene.svg">` or `<embed src="scene.svg">` use the recording clock. Closed shadow roots and cross-origin documents are not accessible to the recorder. Scroll-driven CSS animations (scroll and view timelines) are not paused or seeked in milliseconds. They follow the scroll position and layout, which your update can set for each frame. While capturing, `<html>` gets a `capture` class you can use to hide interactive controls.

When resuming an animation the page had paused, put `play()` (and any `currentTime` seek) before the first `await`, or make it the last step before the update resolves. If you resume it between two waits and let playback start, its next reported position includes elapsed browser time. The recorder cannot distinguish that elapsed time from a seek, so the exported pose can depend on how long the wait took.

If your scene loads assets asynchronously, you can call `installCapture` after document load. The recorder waits up to 30 seconds for the hook before reading the duration or rendering frames. A page error during that wait fails the recording.

The example above exports without an audio track. To add a soundtrack, define your scene’s `cues` first (see [Sound](#sound)), then pass `audio: () => Stillmotion.audio.renderWavBase64(12, [{ base: 0, cues }], Stillmotion.voices)` to `installCapture` for this 12-second scene. If the audio callback fails, recording fails with that error.

## Sound

A cue is `{ t, kind, dur?, ...params }`: `t` is seconds from the start of a track, `kind` names a voice, and `dur` marks a sustained sound. A voice is a function `(ctx, out, at, cue)` that schedules Web Audio nodes starting at absolute context time `at`, so you can mix the built-ins with your own:

```js
const myVoices = {
  ...Stillmotion.voices,
  beep(ctx, out, at, cue) {
    const g = ctx.createGain();
    g.connect(out);
    Stillmotion.audio.env(g, at, 0.005, cue.g ?? 0.2, 0.3);
    Stillmotion.audio.osc(ctx, g, 'square', cue.f ?? 880, at, at + 0.35);
  },
};

const cues = [
  { t: 0, kind: 'pad', dur: 8, f: [220, 277.2, 329.6], g: 0.04 },
  { t: 1.5, kind: 'beep', f: 660 },
  { t: 4, kind: 'chime', f: 880, g: 0.1 },
];

// Live: browsers only start audio after a user gesture
const player = new Stillmotion.audio.LivePlayer(myVoices);
button.onclick = () => player.toggle(cues, currentSeconds);
```

| Voice | Params | Sound |
|---|---|---|
| `pad` | `dur`, `f` (array of Hz), `g` | soft chord bed |
| `whoosh` | `dur`, `g` | band-passed noise sweeping upward |
| `chime` | `f`, `g` | bell-like sine pair |
| `pluck` | `f`, `g` | short plucked tone |
| `thump` | | low pitched hit |
| `motor` | `dur` | electric whine rising over `dur` |
| `wind` | `dur` | rising wind noise |
| `road` | `dur` | low road rumble |
| `door` | | car-door shut |
| `whir` | `dur` | small motor |
| `thud` | | object landing |
| `click` | | latch click |
| `hum` | `dur` | electrical hum |
| `boom` | | deep closing hit |

`LivePlayer.toggle()` returns the requested on/off state synchronously. After toggling on, `await player.ready` to check whether the browser resumed audio. If it fails, the promise rejects and the player turns off unless a newer toggle has replaced that request.

Other helpers on `Stillmotion.audio`: `schedule(out, base, cues, voices, from)`, `env`, `osc`, `noise`, `makeMaster`, `encodeWav`, `renderWavBase64(totalSec, tracks, voices, sampleRate)`.

For offline tracks, `base` is the track start in seconds on the export timeline. A negative `base` starts the render partway into that track: earlier one-shots are skipped and overlapping sustained cues are shortened to their remaining duration. `renderWavBase64` skips voice calls that start at or after `totalSec`; an earlier cue keeps its envelope, and the WAV ends at the render boundary.

`encodeWav(buffer)` returns a base64-encoded 16-bit stereo PCM WAV. A mono AudioBuffer is copied to both channels. WAV stores whole-Hz sample rates. Fractional rates are rounded to the nearest Hz in the header; offline renders use that same rate for the audio clock and sample count.

## CLI

```
stillmotion --page <file.html> [options]

  --page <file>     HTML page to record (required)
  --root <dir>      directory served over http (default: parent of the page's directory)
  --out <file>      output MP4 (default: out.mp4)
  --fps <n>         frames per second (default: 30)
  --width <px>      even video width (default: 1920)
  --height <px>     even video height (default: width × 9/16 rounded to even)
  --seconds <n>     record only the first n seconds
  --chrome <path>   Chrome/Chromium executable (default: installed Google Chrome)
```

The recorder publishes one file atomically. Cancel an export before publication with Ctrl+C, SIGTERM, or SIGHUP: the previous output stays in place and the recorder cleans up its temporary files. Use a single-file video format compatible with H.264, such as MP4 or MKV. WebM, GIF, APNG, and WebP outputs are not supported by the recorder’s fixed H.264 video codec. Still-image sequences, metadata-only output (`.ffmeta`), and segmented HLS (`.m3u8`) or DASH (`.mpd`) exports are not supported.

Pages are served from a throwaway local HTTP server on a random port (ES modules cannot load from `file://`). Make sure `--root` contains every file the page references. The server supports single byte-range GET requests, so media and binary asset loaders can seek without downloading the entire file. Multipart ranges are served as full files.

## How it works

1. Serve `--root` over http and open the page in headless Chrome with `?capture=1`.
2. Ask the page for its soundtrack and render it with `OfflineAudioContext` into a WAV.
3. For each frame `n`: call `capture.renderAt(n * 1000 / fps)`, which advances known CSS animations and the already-paused SVG/SMIL clock, runs your `update`, seeks time-based animations from `document.getAnimations()` and SMIL while leaving scroll-driven animations tied to layout, then screenshots.
4. Pipe the PNG frames into ffmpeg and mux them with the WAV (H.264 + AAC, `+faststart`).

## Limitations

- Anything time-based that you drive yourself (`requestAnimationFrame` loops, `<video>`, canvas animations) must read time from `update(ms)` in capture mode.
- Output is H.264 MP4 with yuv420p; RGB screenshots are converted using the BT.709 matrix and tagged as limited range. Transparency is not preserved.
- Recording speed depends on page complexity. GPU rendering is enabled by default (Metal on macOS).

## License

[MIT](LICENSE)
