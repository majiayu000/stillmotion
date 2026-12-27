import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function fixture({ nested = false, rate = 1 } = {}) {
  const active = [];
  const animation = {
    playbackRate: rate, playState: 'running', currentTime: 0,
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    pause() { this.playState = 'paused'; },
    cancel() {
      this.playState = 'idle';
      this.currentTime = null;
      active.splice(active.indexOf(this), 1);
    },
    play() {
      if (this.playState === 'idle') active.push(this);
      const reverse = this.playbackRate < 0;
      if (this.currentTime === null || (reverse ? this.currentTime <= 0 : this.currentTime >= 1000)) {
        this.currentTime = reverse ? 1000 : 0;
      }
      this.playState = 'running';
    },
  };
  active.push(animation);
  const shadow = { getAnimations: () => active, querySelectorAll: () => [] };
  const child = { getAnimations: () => [], querySelectorAll: () => [{ shadowRoot: shadow }] };
  const document = {
    getAnimations: () => nested ? [] : active,
    querySelectorAll: () => nested ? [{ localName: 'iframe', contentDocument: child }] : [],
    documentElement: { classList: { add() {} } },
  };
  return { animation, page: loadScripts(['capture.js'], { document, location: { search: '?capture=1' } }) };
}

test('a cancelled animation gets a fresh virtual clock when replayed in a later frame', () => {
  for (const nested of [false, true]) {
    for (const rate of [2, 0, -1]) {
      const { animation, page } = fixture({ nested, rate });
      const start = rate < 0 ? 1000 : 0;
      page.Stillmotion.installCapture({ duration: 1000, update(t) {
        if (t === 200) animation.cancel();
        if (t === 500 || t === 750) animation.play();
      }});
      for (const [t, position] of [[0, start], [100, start + 100 * rate], [200, null], [300, null],
        [500, start], [600, start + 100 * rate], [750, start + 250 * rate], [950, start + 450 * rate]]) {
        page.capture.renderAt(t);
        assert.equal(animation.currentTime, position, 'nested=' + nested + ', rate=' + rate + ', frame=' + t);
      }
    }
  }
});

test('cancellation between frames resets the clock before an authored replay', () => {
  const { animation, page } = fixture();
  page.Stillmotion.installCapture({ duration: 1000, update(t) {
    if (t === 300) animation.play();
  }});
  page.capture.renderAt(100);
  animation.cancel();
  page.capture.renderAt(300);
  assert.equal(animation.currentTime, 0);
  page.capture.renderAt(400);
  assert.equal(animation.currentTime, 100);
});

test('a cancellation observed during asynchronous drawing resets a later replay', async () => {
  const { animation, page } = fixture({ nested: true });
  const pending = Promise.withResolvers();
  page.Stillmotion.installCapture({ duration: 1000, async update(t) {
    if (t === 200) {
      animation.cancel();
      await pending.promise;
      animation.play();
    }
  }});
  await page.capture.renderAt(100);
  const frame = page.capture.renderAt(200);
  assert.equal(animation.currentTime, null);
  pending.resolve();
  await frame;
  assert.equal(animation.currentTime, 0);
  await page.capture.renderAt(400);
  assert.equal(animation.currentTime, 200);
});

for (const rate of [1, -1]) {
  test(`play() at the rate ${rate} playback boundary starts another capture pass`, () => {
    const { animation, page } = fixture({ rate });
    const start = rate < 0 ? 1000 : 0;
    page.Stillmotion.installCapture({ duration: 2400, update(t) {
      if (t === 1200 || t === 1500) animation.play();
    } });
    for (const [t, elapsed] of [[0, 0], [1000, 1000], [1200, 0], [1400, 200], [1500, 300], [1600, 400]]) {
      page.capture.renderAt(t);
      assert.equal(animation.currentTime, start + elapsed * rate, 'frame ' + t);
    }
  });
}
