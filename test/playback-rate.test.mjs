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

test('extending a held effect resumes at its old end without spending the time it was held', () => {
  for (const newEnd of [1000, Infinity]) {
    const { animation, render } = scene(1, (a, t) => {
      if (t === 500) a.effect.getComputedTiming = () => ({ endTime: newEnd });
    }, 100);
    for (const [t, pose] of [[0, 0], [200, 100], [500, 100], [600, 200]]) {
      render(t);
      assert.equal(animation.currentTime, pose, 'frame ' + t + ', end ' + newEnd);
    }
  }
});

test('a seek in the same update as an effect extension keeps its authored position', () => {
  const { animation, render } = scene(1, (a, t) => {
    if (t === 500) {
      a.effect.getComputedTiming = () => ({ endTime: 1000 });
      a.currentTime = 350;
    }
  }, 100);
  render(200);
  render(500);
  assert.equal(animation.currentTime, 350);
  render(600);
  assert.equal(animation.currentTime, 450);
});

function pendingRateScene(rate, changeRate, timing) {
  const animation = {
    playbackRate: rate, playState: 'running', pending: false, startTime: 0,
    _time: 0, _pendingPause: false, _pendingRate: undefined,
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    get currentTime() { return this._time; },
    set currentTime(value) {
      this._time = value;
      // WAAPI completes a pending pause synchronously on a currentTime seek,
      // applying any pending playback rate and clearing the pending tasks.
      if (!this._pendingPause) return;
      if (this._pendingRate !== undefined) this.playbackRate = this._pendingRate;
      this._pendingRate = undefined;
      this._pendingPause = false;
      this.pending = false;
      this.startTime = null;
    },
    play() { this.playState = 'running'; this.pending = true; },
    reverse() { this._pendingRate = -this.playbackRate; this.play(); },
    updatePlaybackRate(value) {
      if (this.pending) this._pendingRate = value;
      else this.playbackRate = value;
    },
    pause() { this.playState = 'paused'; this.pending = true; this._pendingPause = true; },
  };
  const document = {
    getAnimations: () => [animation], querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  page.Stillmotion.installCapture({ duration: 1000, update(t) {
    if (t !== 400) return;
    if (timing === 'after-await') return Promise.resolve().then(() => changeRate(animation));
    changeRate(animation);
    if (timing === 'before-await') return Promise.resolve();
  } });
  return { animation, render: t => page.capture.renderAt(t) };
}

for (const rate of [1, -1]) {
  for (const timing of ['sync', 'before-await', 'after-await']) {
    for (const [name, changeRate, nextRate] of [
      ['reverse', a => a.reverse(), -rate],
      ['updatePlaybackRate', a => { a.play(); a.updatePlaybackRate(2 * rate); }, 2 * rate],
    ]) {
      test(name + ' applies the pending rate to the next frame (rate ' + rate + ', ' + timing + ')', async () => {
        const { animation, render } = pendingRateScene(rate, changeRate, timing);
        const origin = rate > 0 ? 0 : 1000;
        for (const t of [0, 400, 500, 600]) {
          await render(t);
          const pose = t <= 400 ? origin + t * rate : origin + 400 * rate + (t - 400) * nextRate;
          assert.equal(animation.currentTime, pose, 'frame ' + t);
          assert.equal(animation.playbackRate, t < 400 ? rate : nextRate, 'rate at frame ' + t);
        }
      });
    }
  }
}

for (const rate of [1, -1]) {
  test('a new animation reversed before discovery plays away from its held endpoint (old rate ' + rate + ')', () => {
    const end = 1000, origin = rate > 0 ? end : 0, active = [];
    let time = origin;
    // reverse() has auto-rewound to the new direction's origin, but the pending
    // rate isn't visible through playbackRate until the pending pause is settled.
    const animation = {
      pending: true, startTime: null, playState: 'running', playbackRate: rate,
      effect: { getComputedTiming: () => ({ endTime: end }) },
      pause() { this.playState = 'paused'; },
      get currentTime() { return time; },
      set currentTime(value) {
        time = value;
        if (this.pending && this.playState === 'paused') {
          this.pending = false;
          this.playbackRate = -rate;
        }
      },
    };
    const document = {
      getAnimations: () => active, querySelectorAll: () => [],
      documentElement: { classList: { add() {} } },
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 2000, update(t) {
      if (t === 200) active.push(animation);
    } });
    for (const t of [200, 300, 600]) {
      page.capture.renderAt(t);
      assert.equal(animation.currentTime, origin - (t - 200) * rate, 'frame ' + t);
    }
  });
}
