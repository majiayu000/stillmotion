import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

for (const nextRate of [1, -1]) {
  test('changing direction and seeking to its lead-in preserves the pose at rate ' + nextRate, () => {
    const end = 1000;
    const lead = nextRate > 0 ? -150 : end + 150;
    const a = {
      playbackRate: -nextRate, playState: 'running', currentTime: 0,
      effect: { getComputedTiming: () => ({ endTime: end }) },
      pause() { this.playState = 'paused'; },
    };
    const document = {
      documentElement: { classList: { add() {} } },
      querySelectorAll: () => [], getAnimations: () => [a],
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 1000, update(t) {
      if (t === 300) {
        a.playbackRate = nextRate;
        a.currentTime = lead;
      }
    } });
    for (const t of [300, 400, 500]) {
      page.capture.renderAt(t);
      assert.equal(a.currentTime, lead + (t - 300) * nextRate, 'frame ' + t);
    }
  });
}
