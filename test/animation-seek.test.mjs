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

for (const rate of [1, -1]) {
  test(`finishing a captured animation at rate ${rate} keeps its endpoint until reversal`, () => {
    const endTime = 1000;
    const endpoint = rate > 0 ? endTime : 0;
    const animation = {
      currentTime: 0, playbackRate: rate, playState: 'running',
      pause() { this.playState = 'paused'; },
      finish() { this.currentTime = endpoint; this.playState = 'finished'; },
      effect: { getComputedTiming: () => ({ endTime }) },
    };
    const document = {
      documentElement: { classList: { add() {} } },
      querySelectorAll: () => [], getAnimations: () => [animation],
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 1000, update(t) {
      if (t === 100) animation.finish();
      if (t === 300) animation.playbackRate = -rate;
    } });
    for (const [t, expected] of [[100, endpoint], [200, endpoint], [300, endpoint], [400, endpoint - 100 * rate]]) {
      page.capture.renderAt(t);
      assert.equal(animation.currentTime, expected, 'frame ' + t);
    }
  });
}

for (const rate of [1, -1]) {
  for (const deferred of [false, true]) {
    test('a newly finished animation keeps its endpoint (rate ' + rate + ', deferred ' + deferred + ')', async () => {
      const active = [];
      const duration = 1000;
      const endpoint = rate < 0 ? 0 : duration;
      const animation = {
        playState: 'running', playbackRate: rate, currentTime: null,
        effect: { getComputedTiming: () => ({ endTime: duration }) },
        pause() { this.playState = 'paused'; },
        finish() { this.currentTime = endpoint; this.playState = 'finished'; },
      };
      const document = {
        documentElement: { classList: { add() {} } },
        querySelectorAll: () => [], getAnimations: () => active,
      };
      const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
      page.Stillmotion.installCapture({ duration: 2000, update(t) {
        if (t === 600) animation.playbackRate = -rate;
        if (t !== 300) return;
        const addFinished = () => { active.push(animation); animation.finish(); };
        if (deferred) return Promise.resolve().then(addFinished);
        addFinished();
      } });
      for (const [t, expected] of [[200, null], [300, endpoint], [400, endpoint], [600, endpoint], [700, endpoint - rate * 100]]) {
        await page.capture.renderAt(t);
        assert.equal(animation.currentTime, expected, 'frame ' + t);
      }
    });
  }
  test('capture installation still starts at the normal origin for a preexisting finished animation at rate ' + rate, () => {
    const end = 1000;
    const a = {
      playbackRate: rate, playState: 'finished', currentTime: rate < 0 ? 0 : end,
      effect: { getComputedTiming: () => ({ endTime: end }) },
      pause() { this.playState = 'paused'; },
    };
    const document = {
      getAnimations: () => [a], querySelectorAll: () => [], documentElement: { classList: { add() {} } },
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 2000, update() {} });
    assert.equal(a.currentTime, rate < 0 ? end : 0);
  });
}

for (const rate of [1, -1]) {
  test('a newly discovered finished animation past its boundary does not replay at rate ' + rate, () => {
    const active = [];
    const end = 1000, boundary = rate > 0 ? end : 0;
    const animation = {
      playbackRate: rate, playState: 'finished', currentTime: boundary + 50 * rate,
      effect: { getComputedTiming: () => ({ endTime: end }) },
      pause() { this.playState = 'paused'; },
    };
    const document = {
      documentElement: { classList: { add() {} } },
      querySelectorAll: () => [], getAnimations: () => active,
    };
    const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
    page.Stillmotion.installCapture({ duration: 2000, update(t) {
      if (t === 300) active.push(animation);
      if (t === 600) animation.playbackRate = -rate;
    } });
    for (const [t, expected] of [[300, boundary], [400, boundary], [600, boundary], [700, boundary - 100 * rate]]) {
      page.capture.renderAt(t);
      assert.equal(animation.currentTime, expected, 'frame ' + t);
    }
  });
}
