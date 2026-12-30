import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

test('a steady captured animation samples its pose once per post-update pass', () => {
  // An ordinary scene with multiple simultaneous timed CSS/WAAPI animations.
  let reads = 0, writes = 0;
  const duration = 6000, frameCount = 120;
  const animations = Array.from({ length: 128 }, (_, i) => {
    let pose = 0;
    return {
      playbackRate: [0.5, 1, 2, -1][i % 4], playState: 'running',
      effect: { getComputedTiming: () => ({ endTime: duration }) },
      pause() { this.playState = 'paused'; },
      get currentTime() { reads++; return pose; },
      set currentTime(value) { writes++; pose = value; },
      pose() { return pose; },
    };
  });
  const document = {
    getAnimations: () => animations, querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  page.Stillmotion.installCapture({ duration, update() {} });
  reads = writes = 0;

  for (let i = 1; i <= frameCount; i++) {
    const t = i * 16;
    page.capture.renderAt(t);
    for (const animation of animations) {
      const rate = animation.playbackRate;
      assert.equal(animation.pose(), rate > 0 ? t * rate : duration + t * rate);
      assert.equal(animation.playState, 'paused');
    }
  }
  const visits = animations.length * frameCount;
  console.log('steady visits:', visits, 'pose reads:', reads, 'pose writes:', writes);
  assert.equal(writes, 2 * visits);
  // Two explicit post-write browser readbacks are still required. The
  // unchanged post-update playhead needs one additional sample, not two.
  assert.equal(reads, 3 * visits);
});

test('a zero-rate pose and authored seek keep their subsequent virtual positions', () => {
  let pose = 0;
  const animation = {
    playbackRate: 0, playState: 'running',
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    pause() { this.playState = 'paused'; },
    get currentTime() { return pose; },
    set currentTime(value) { pose = value; },
  };
  const document = {
    getAnimations: () => [animation], querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  page.Stillmotion.installCapture({ duration: 1200, update(t) {
    if (t === 100) animation.currentTime = 250;
    if (t === 300) animation.playbackRate = 1;
    if (t === 450) animation.currentTime = 550;
  } });
  for (const [t, expected] of [[100, 250], [200, 250], [300, 250], [400, 350],
    [450, 550], [600, 700]]) {
    page.capture.renderAt(t);
    assert.equal(animation.currentTime, expected);
  }
});
