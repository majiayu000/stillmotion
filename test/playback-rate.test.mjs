import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function scene(rate, changeRate, endTime = 1000, currentTime = 0) {
  const animation = {
    playbackRate: rate, playState: 'running', currentTime,
    effect: { getComputedTiming: () => ({ endTime }) },
    pause() { this.playState = 'paused'; },
  };
  const document = {
    getAnimations: () => [animation], querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  const sampled = [];
  page.Stillmotion.installCapture({ duration: 6000, update(t) {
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

test('reversing after a finite animation finishes moves away from its held boundary immediately', () => {
  for (const direction of [1, -1]) {
    const { render, sampled } = scene(direction, (animation, t) => {
      if (t === 5000) animation.playbackRate = -direction;
    });
    for (const t of [0, 1000, 5000, 5500]) render(t);
    assert.deepEqual(sampled, direction > 0 ? [0, 1000, 1000, 500] : [1000, 0, 0, 500]);
  }
});

test('an infinite effect does not acquire a finite forward boundary', () => {
  const { render, sampled } = scene(2, (animation, t) => {
    if (t === 5000) animation.playbackRate = -1;
  }, Infinity);
  for (const t of [0, 5000, 5500]) render(t);
  assert.deepEqual(sampled, [0, 10000, 9500]);
});

test('an infinite effect discovered in reverse counts down from its existing playhead', () => {
  const { render, sampled } = scene(-2, undefined, Infinity, 750);
  for (const t of [0, 125, 500]) render(t);
  assert.deepEqual(sampled, [750, 500, 0]);
});
