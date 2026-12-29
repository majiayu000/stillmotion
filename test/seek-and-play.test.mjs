import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function scene(rate, update) {
  const animation = {
    currentTime: 0, playbackRate: rate, playState: 'running', startTime: 0, pending: false,
    effect: { getComputedTiming: () => ({ endTime: 2000 }) },
    pause() { this.playState = 'paused'; this.startTime = null; this.pending = false; },
    play() { this.playState = 'running'; this.pending = true; },
  };
  const document = {
    documentElement: { classList: { add() {} } }, querySelectorAll: () => [],
    getAnimations: () => [animation],
  };
  const { Stillmotion, window } = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  Stillmotion.installCapture({ duration: 2000, update: t => update(t, animation) });
  return t => { window.capture.renderAt(t); return animation.currentTime; };
}

for (const rate of [1, -1]) {
  test('seeking then playing in one frame keeps the new position at rate ' + rate, () => {
    const render = scene(rate, (t, animation) => {
      if (t !== 100) return;
      animation.currentTime = 700;
      animation.play();
    });
    assert.equal(render(0), rate > 0 ? 0 : 2000);
    assert.equal(render(100), 700);
    assert.equal(render(200), 700 + rate * 100);
  });
}

test('elapsed wall time on an already started timeline is not an authored seek', () => {
  const render = scene(1, (t, animation) => {
    if (t !== 100) return;
    animation.play();
    // A playback operation can still be pending on an already running timeline.
    animation.startTime = 10;
    animation.currentTime += 25;
  });
  assert.equal(render(100), 100);
  assert.equal(render(200), 200);
});

function newAnimationScene(rate, timing, { atInstall = false, seek = true, seekTime = 700, pending = true, startTime = null, endTime = 2000 } = {}) {
  const active = [];
  const document = {
    documentElement: { classList: { add() {} } }, querySelectorAll: () => [],
    getAnimations: () => active,
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  const endpoint = rate < 0 ? 2000 : 0;
  const add = () => {
    const animation = {
      currentTime: endpoint, playbackRate: rate, playState: 'running', pending, startTime,
      effect: { getComputedTiming: () => ({ endTime }) },
      pause() { this.playState = 'paused'; this.pending = false; this.startTime = null; },
    };
    if (seek) animation.currentTime = seekTime;
    active.push(animation);
  };
  if (atInstall) add();
  page.Stillmotion.installCapture({ duration: 2000, update(t) {
    if (t !== 300 || atInstall) return;
    if (timing === 'after-await') return Promise.resolve().then(add);
    add();
    if (timing === 'before-await') return Promise.resolve();
  } });
  return async t => {
    await page.capture.renderAt(t);
    return active[0]?.currentTime;
  };
}

for (const rate of [1, -1]) {
  for (const timing of ['sync', 'before-await', 'after-await']) {
    test('newly discovered pending animation keeps its seek (rate ' + rate + ', ' + timing + ')', async () => {
      const render = newAnimationScene(rate, timing);
      assert.equal(await render(0), undefined);
      assert.equal(await render(300), 700);
      assert.equal(await render(400), 700 + 100 * rate);
    });

    test('ordinary new animation and started timelines keep their original virtual origin (rate ' + rate + ', ' + timing + ')', async () => {
      const endpoint = rate < 0 ? 2000 : 0;
      for (const options of [
        { seek: false },
        { pending: false, startTime: 10 },
        { pending: true, startTime: 10 },
        { atInstall: true },
      ]) {
        const render = newAnimationScene(rate, timing, options);
        assert.equal(await render(0), options.atInstall ? endpoint : undefined);
        const expected = endpoint + (options.atInstall ? 300 * rate : 0);
        assert.equal(await render(300), expected);
        assert.equal(await render(400), expected + 100 * rate);
      }
    });
  }
}

for (const timing of ['sync', 'before-await', 'after-await']) {
  test('a new forward infinite loop keeps its pending seek (' + timing + ')', async () => {
    const render = newAnimationScene(1, timing, { endTime: Infinity });
    assert.equal(await render(0), undefined);
    assert.equal(await render(300), 700);
    assert.equal(await render(400), 800);
    for (const options of [
      { seek: false }, { pending: false, startTime: 10 }, { pending: true, startTime: 10 },
    ]) {
      const control = newAnimationScene(1, timing, { endTime: Infinity, ...options });
      assert.equal(await control(300), 0);
      assert.equal(await control(400), 100);
    }
    const installed = newAnimationScene(1, timing, { endTime: Infinity, atInstall: true });
    assert.equal(await installed(0), 0);
    assert.equal(await installed(300), 300);
  });

  test('nonfinite effect boundaries keep existing capture behavior (' + timing + ')', async () => {
    for (const endTime of [NaN, -Infinity]) {
      const render = newAnimationScene(1, timing, { endTime });
      assert.equal(await render(300), 0);
      assert.equal(await render(400), 100);
    }
    for (const rate of [-1, 0]) {
      const render = newAnimationScene(rate, timing, { endTime: Infinity });
      assert.equal(await render(300), 700);
      assert.equal(await render(400), 700 + 100 * rate);
    }
  });
}

for (const [rate, seekTime] of [[1, -150], [-1, 2150]]) {
  for (const timing of ['sync', 'before-await', 'after-await']) {
    test('a pending seek preserves lead-in outside the effect at rate ' + rate + ', ' + timing, async () => {
      const render = newAnimationScene(rate, timing, { seekTime });
      for (const t of [300, 400, 500]) {
        assert.equal(await render(t), seekTime + (t - 300) * rate, 'frame ' + t);
      }
    });
  }
}
