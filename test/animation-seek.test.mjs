import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

for (const asynchronous of [false, true]) {
  test(`a seek inside a ${asynchronous ? 'deferred' : 'synchronous'} update sets the captured pose and the next frame's origin`, async () => {
    const animation = {
      currentTime: 0, playbackRate: 1, playState: 'running',
      pause() { this.playState = 'paused'; },
      effect: { getComputedTiming: () => ({ endTime: 2000 }) },
    };
    const document = {
      documentElement: { classList: { add() {} } },
      querySelectorAll: () => [], getAnimations: () => [animation],
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 2000, update(t) {
      if (t !== 100) return;
      const jump = () => { animation.currentTime = 700; };
      if (asynchronous) return Promise.resolve().then(jump);
      jump();
    } });
    for (const [t, pose] of [[0, 0], [100, 700], [140, 740]]) {
      await page.capture.renderAt(t);
      assert.equal(animation.currentTime, pose, 'frame ' + t);
    }
  });
}
