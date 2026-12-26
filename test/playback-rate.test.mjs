import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function scene(rate, changeRate) {
  const animation = {
    playbackRate: rate, playState: 'running', currentTime: 0,
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    pause() { this.playState = 'paused'; },
  };
  const document = {
    getAnimations: () => [animation], querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  const sampled = [];
  page.Stillmotion.installCapture({ duration: 1000, update(t) {
    sampled.push(animation.currentTime);
    changeRate?.(animation, t);
  } });
  return { sampled, render: t => page.capture.renderAt(t), animation };
}

test('capture honors fast, slow, zero and reverse animation rates', () => {
  for (const [rate, expected] of [[2, 500], [0.5, 125], [0, 0], [-1, 750]]) {
    const { render, sampled } = scene(rate);
    render(0);
    render(250);
    assert.equal(sampled[1], expected, 'playbackRate ' + rate);
  }
});

test('changing playback rate preserves the virtual position at that frame', () => {
  const { render, sampled, animation } = scene(2, (a, t) => {
    if (t === 100) a.playbackRate = 0;
    if (t === 200) a.playbackRate = -0.5;
  });
  for (const t of [0, 100, 200, 300]) render(t);
  assert.deepEqual(sampled, [0, 200, 200, 150]);
  assert.equal(animation.currentTime, 150);
});
