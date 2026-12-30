import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function scene(playState, currentTime, playbackRate = 1) {
  const animation = {
    playState, currentTime, playbackRate,
    pause() { this.playState = 'paused'; },
    play() { this.playState = 'running'; },
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
  };
  const document = {
    getAnimations: () => [animation], querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { location: { search: '?capture=1' }, document });
  return { animation, page };
}

test('capture preserves an authored pause and scrub until playback resumes', () => {
  for (const rate of [1, -1, 0]) {
    const { animation, page } = scene('paused', 250, rate);
    page.Stillmotion.installCapture({ duration: 1000, update(t) {
      if (t === 100) animation.currentTime = 400;
      if (t === 500) animation.play();
    } });
    assert.equal(animation.currentTime, 250, 'installation must keep the held pose');
    for (const [t, expected] of [[0, 250], [100, 400], [300, 400], [500, 400], [600, 400 + 100 * rate]]) {
      page.capture.renderAt(t);
      assert.equal(animation.currentTime, expected, 'frame ' + t + ', rate ' + rate);
    }
  }
});

test('a fresh capture still resets an animation paused by the preceding capture', () => {
  const { animation, page } = scene('running', 0);
  const install = () => page.Stillmotion.installCapture({ duration: 1000, update() {} });
  install();
  page.capture.renderAt(300);
  assert.equal(animation.currentTime, 300);
  assert.equal(animation.playState, 'paused');
  install();
  assert.equal(animation.currentTime, 0);
  page.capture.renderAt(100);
  assert.equal(animation.currentTime, 100);
});

test('a paused animation introduced during an update keeps its pose on later frames', () => {
  const { animation, page } = scene('paused', 420);
  const active = [];
  page.document.getAnimations = () => active;
  page.Stillmotion.installCapture({ duration: 1000, update(t) {
    if (t === 100) active.push(animation);
    if (t === 400) animation.play();
  } });
  for (const [t, expected] of [[0, 420], [100, 420], [300, 420], [400, 420], [500, 520]]) {
    page.capture.renderAt(t);
    assert.equal(animation.currentTime, expected);
  }
});

for (const timing of ['before-await', 'last-action']) {
  test('deferred drawing can seek and resume an authored pause ' + timing, async () => {
    const { animation, page } = scene('paused', 400);
    page.Stillmotion.installCapture({ duration: 2000, async update(t) {
      if (t !== 200) return;
      if (timing === 'last-action') await Promise.resolve();
      animation.currentTime = 700;
      animation.play();
      animation.pending = true;
      animation.startTime = null;
      if (timing === 'before-await') {
        await Promise.resolve();
        // Only a still-running animation would accumulate wall time here.
        if (animation.playState === 'running') {
          animation.pending = false;
          animation.startTime = 1300;
          animation.currentTime = 775;
        }
      }
    } });
    for (const [t, expected] of [[200, 700], [300, 800]]) {
      await page.capture.renderAt(t);
      assert.equal(animation.currentTime, expected, 'frame ' + t);
    }
  });
}
