import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function scene() {
  const active = [];
  const document = {
    getAnimations: () => active, querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  const animation = {
    currentTime: 250, playbackRate: 0, playState: 'running',
    effect: { getComputedTiming: () => ({ endTime: 1000 }) },
    pause() { this.playState = 'paused'; },
  };
  const install = (update = () => {}) => page.Stillmotion.installCapture({ duration: 1000, update });
  return { active, animation, install, render: t => page.capture.renderAt(t) };
}

test('a running zero-rate animation keeps its authored time on discovery', () => {
  for (const presentAtInstall of [true, false]) {
    const { active, animation, install, render } = scene();
    if (presentAtInstall) active.push(animation);
    install(t => { if (!presentAtInstall && t === 50) active.push(animation); });
    render(50);
    render(100);
    assert.equal(animation.currentTime, 250);
    animation.playbackRate = -1;
    render(150);
    render(200);
    assert.equal(animation.currentTime, 200);
  }
});

test('a scrub at zero rate holds until the page changes speed', () => {
  const { active, animation, install, render } = scene();
  animation.playbackRate = 1;
  active.push(animation);
  install(t => {
    if (t === 100) animation.playbackRate = 0;
    if (t === 200) animation.currentTime = 450;
    if (t === 400) animation.playbackRate = 2;
  });
  for (const [t, expected] of [[0, 0], [100, 100], [200, 450], [300, 450], [400, 450], [500, 650]]) {
    render(t);
    assert.equal(animation.currentTime, expected, 'frame ' + t);
  }
});

test('reinstalling starts a fresh clock for a recorder-paused zero-rate animation', () => {
  const { active, animation, install, render } = scene();
  animation.playbackRate = 1;
  active.push(animation);
  install(t => { if (t === 200) animation.playbackRate = 0; });
  render(200);
  render(300);
  assert.equal(animation.currentTime, 200);
  install();
  assert.equal(animation.currentTime, 0);
});

for (const [rate, endTime] of [[0, 1000], [-1, Infinity]]) {
  test('reinstall keeps a resumed animation\'s authored playhead at rate ' + rate, () => {
    for (const pending of [true, false]) {
      const { active, animation, install, render } = scene();
      animation.playbackRate = 1;
      animation.effect.getComputedTiming = () => ({ endTime });
      active.push(animation);
      install();
      render(100);
      assert.equal(animation.playState, 'paused');

      // The page seeks and plays the same animation before installing the next capture.
      animation.currentTime = 480;
      animation.playbackRate = rate;
      animation.playState = 'running';
      animation.pending = pending;
      animation.startTime = pending ? null : 0;
      install();
      assert.equal(animation.currentTime, 480);
      render(100);
      assert.equal(animation.currentTime, 480 + 100 * rate);
    }
  });
}
