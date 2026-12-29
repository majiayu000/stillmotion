import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function fakePage(search) {
  const animations = [];
  const classes = new Set();
  const svgCalls = [];
  const document = {
    getAnimations: () => animations,
    querySelectorAll: () => [],
    documentElement: { classList: { add: (c) => classes.add(c) } },
  };
  const svg = { pauseAnimations: () => svgCalls.push('pause'), setCurrentTime: (s) => svgCalls.push(s) };
  const anim = () => ({ paused: false, currentTime: null, pause() { this.paused = true; } });
  const sandbox = loadScripts(['capture.js'], { document, location: { search } });
  return { sandbox, animations, classes, svg, svgCalls, anim };
}

test('isCapture reflects the ?capture query flag', () => {
  assert.equal(fakePage('?capture=1').sandbox.Stillmotion.isCapture, true);
  assert.equal(fakePage('').sandbox.Stillmotion.isCapture, false);
});

test('a new capture has its own clock for retained animations', () => {
  const page = fakePage('?capture=1');
  const install = () => {
    page.sandbox.Stillmotion.installCapture({ duration: 3000, update() {} });
    return page.sandbox.capture;
  };
  const first = install();
  first.renderAt(0);
  const retained = page.anim();
  page.animations.push(retained);
  first.renderAt(500);
  first.renderAt(600);
  assert.equal(retained.currentTime, 100);

  const second = install();
  second.renderAt(0);
  assert.equal(retained.currentTime, 0);
  second.renderAt(50);
  assert.equal(retained.currentTime, 50);
  first.renderAt(700);
  assert.equal(retained.currentTime, 200);
});

test('renderAt seeks each animation relative to when it first appeared', () => {
  const page = fakePage('?capture=1');
  const updates = [];
  page.sandbox.Stillmotion.installCapture({ duration: 3000, update: (t) => updates.push(t), svg: page.svg });
  const early = page.anim();
  page.animations.push(early);
  page.sandbox.capture.renderAt(0);
  const late = page.anim();
  page.animations.push(late);
  page.sandbox.capture.renderAt(500);
  page.sandbox.capture.renderAt(1000);

  assert.deepEqual(updates, [0, 500, 1000]);
  assert.equal(early.currentTime, 1000);
  assert.equal(late.currentTime, 500);
  assert.ok(early.paused && late.paused);
  assert.deepEqual(page.svgCalls.slice(-2), ['pause', 1]);
  assert.equal(page.sandbox.capture.duration, 3000);
  assert.ok(page.classes.has('capture'));
});

test('renderAt waits for an async update before post-update seeking', async () => {
  const page = fakePage('?capture=1');
  const pending = Promise.withResolvers();
  const late = page.anim();
  page.sandbox.Stillmotion.installCapture({
    duration: 1000, svg: page.svg,
    async update(t) {
      if (t === 200) {
        await pending.promise;
        page.animations.push(late);
      }
    },
  });
  const frame = page.sandbox.capture.renderAt(200);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.2]);
  pending.resolve();
  await frame;
  assert.ok(late.paused);
  assert.equal(late.currentTime, 0);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.2, 'pause', 0.2]);
  await page.sandbox.capture.renderAt(350);
  assert.equal(late.currentTime, 150);
});

test('renderAt propagates failed updates without post-update seeking a partial frame', async () => {
  const page = fakePage('?capture=1');
  const error = new Error('frame not ready');
  const pending = Promise.withResolvers();
  page.sandbox.Stillmotion.installCapture({
    duration: 1000, svg: page.svg, update: () => pending.promise,
  });
  const frame = page.sandbox.capture.renderAt(300);
  assert.equal(typeof frame?.then, 'function');
  pending.reject(error);
  await assert.rejects(frame, err => err === error);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.3]);
});

test('synchronous updates still seek immediately and throw synchronously', () => {
  const page = fakePage('?capture=1');
  page.sandbox.Stillmotion.installCapture({
    duration: 1000, svg: page.svg,
    update(t) {
      if (t === 300) throw new Error('sync failure');
      return 42;
    },
  });
  assert.equal(page.sandbox.capture.renderAt(100), undefined);
  assert.throws(() => page.sandbox.capture.renderAt(300), /sync failure/);
  // The already-paused clock advances before a later failing update; no post-update seek occurs.
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.1, 'pause', 0.1, 0.3]);
});

test('renderAt reads an asynchronous update thenable once and preserves its receiver', async () => {
  const page = fakePage('?capture=1');
  const pending = Promise.withResolvers();
  let reads = 0;
  const result = {
    get then() {
      assert.equal(++reads, 1, 'then must not be read twice');
      return function (resolve, reject) {
        assert.equal(this, result);
        pending.promise.then(resolve, reject);
      };
    },
  };
  page.sandbox.Stillmotion.installCapture({ duration: 1000, svg: page.svg, update: () => result });
  const frame = page.sandbox.capture.renderAt(250);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.25]);
  pending.resolve();
  await frame;
  assert.equal(reads, 1);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.25, 'pause', 0.25]);
});

test('renderAt rejects a non-finite clock before changing the page', () => {
  const page = fakePage('?capture=1');
  const updates = [];
  page.sandbox.Stillmotion.installCapture({ duration: 1000, update: (t) => updates.push(t), svg: page.svg });
  const animation = page.anim();
  page.animations.push(animation);
  for (const time of [NaN, Infinity, -Infinity]) {
    assert.throws(() => page.sandbox.capture.renderAt(time), /renderAt time must be a finite number/);
  }
  assert.deepEqual(updates, []);
  assert.deepEqual(page.svgCalls, ['pause', 0]);
  assert.equal(animation.currentTime, null);
  page.sandbox.capture.renderAt(250);
  assert.deepEqual(updates, [250]);
  assert.equal(animation.currentTime, 0);
  assert.deepEqual(page.svgCalls, ['pause', 0, 0.25, 'pause', 0.25]);
});

test('capture installation rejects a nonfunction update without changing page state', () => {
  const page = fakePage('?capture=1');
  const install = page.sandbox.Stillmotion.installCapture;
  assert.throws(() => install({ duration: 1000 }), /capture.update must be a function/);
  assert.equal(page.sandbox.capture, undefined);
  assert.equal(page.classes.has('capture'), false);

  install({ duration: 1000, update() {} });
  const installed = page.sandbox.capture;
  assert.throws(() => install({ duration: 1000, update: 'draw' }), /capture.update must be a function/);
  assert.equal(page.sandbox.capture, installed);
});

test('installCapture rejects invalid durations without replacing an existing capture', () => {
  const page = fakePage('?capture=1');
  const install = (duration) => page.sandbox.Stillmotion.installCapture({ duration, update() {} });

  for (const duration of [undefined, 0, -1, Infinity, NaN, '1000']) {
    assert.throws(() => install(duration), /duration must be a positive finite number/);
  }
  assert.ok(!page.classes.has('capture'));
  install(0.5);
  const original = page.sandbox.capture;
  assert.equal(original.duration, 0.5);
  assert.throws(() => install(0), /duration must be a positive finite number/);
  assert.equal(page.sandbox.capture, original);
});

test('installCapture rejects a nonfunction soundtrack without replacing the capture', () => {
  const page = fakePage('?capture=1');
  const install = (audio) => page.sandbox.Stillmotion.installCapture({ duration: 1000, update() {}, audio });
  for (const bad of [null, false, '', 42, {}]) {
    assert.throws(() => install(bad), /capture.audio must be a function when provided/);
    assert.equal(page.sandbox.capture, undefined);
    assert.equal(page.classes.has('capture'), false);
  }
  install(undefined);
  const silent = page.sandbox.capture;
  assert.equal(silent.audioWav, undefined);
  assert.throws(() => install('soundtrack.wav'), /capture.audio must be a function when provided/);
  assert.equal(page.sandbox.capture, silent);
  const soundtrack = () => Promise.resolve('wav');
  install(soundtrack);
  assert.equal(page.sandbox.capture.audioWav, soundtrack);
});

test('renderAt advances existing CSS transitions before update can retarget them', () => {
  const page = fakePage('?capture=1');
  const original = page.anim();
  const replacement = page.anim();
  page.sandbox.Stillmotion.installCapture({ duration: 1000, update(t) {
    if (t === 100) page.animations.push(original);
    if (t === 600) {
      assert.equal(original.currentTime, 500, 'retarget from current virtual time, not the previous frame');
      page.animations[0] = replacement;
    }
  } });
  for (let t = 0; t < 600; t += 100) page.sandbox.capture.renderAt(t);
  assert.equal(original.currentTime, 400);
  page.sandbox.capture.renderAt(600);
  assert.equal(replacement.currentTime, 0);
  page.sandbox.capture.renderAt(700);
  assert.equal(replacement.currentTime, 100);
});

test('renderAt advances an already paused SVG clock before sampling animated geometry', async () => {
  const page = fakePage('?capture=1');
  const seen = [];
  page.sandbox.Stillmotion.installCapture({ duration: 1000, svg: page.svg, async update(t) {
    if (t > 0) seen.push(page.svgCalls.at(-1));
  } });
  await page.sandbox.capture.renderAt(0);
  await page.sandbox.capture.renderAt(400);
  await page.sandbox.capture.renderAt(500);
  assert.deepEqual(seen, [0.4, 0.5]);
  assert.equal(page.svgCalls.at(-1), 0.5);
});

test('startup animations stay seekable while the recorder prepares audio', () => {
  const page = fakePage('?capture=1');
  const initial = page.anim();
  page.animations.push(initial);
  page.sandbox.Stillmotion.installCapture({ duration: 300, update() {} });
  // A finite animation without forwards fill disappears once its wall-clock
  // duration elapses, unless it was paused before audio preparation.
  if (!initial.paused) page.animations.length = 0;
  page.sandbox.capture.renderAt(0);
  page.sandbox.capture.renderAt(100);
  assert.equal(initial.currentTime, 100);
});

test('initial SMIL geometry is frozen before audio preparation and sampled at frame zero', () => {
  const page = fakePage('?capture=1');
  const seen = [];
  let clock = 0.4;
  page.svg.setCurrentTime = (t) => { clock = t; };
  page.sandbox.Stillmotion.installCapture({
    duration: 1000, svg: page.svg, update: () => seen.push(clock),
  });
  assert.equal(clock, 0);
  page.sandbox.capture.renderAt(0);
  page.sandbox.capture.renderAt(500);
  assert.deepEqual(seen, [0, 0.5]);
});

test('ordinary playback keeps capture-only styles inactive while registering the hook', () => {
  const page = fakePage('');
  const animation = page.anim();
  animation.currentTime = 375;
  page.animations.push(animation);
  page.sandbox.Stillmotion.installCapture({ duration: 1000, svg: page.svg, update() {} });
  assert.equal(page.classes.has('capture'), false);
  assert.equal(typeof page.sandbox.capture.renderAt, 'function');
  assert.deepEqual(page.svgCalls, []);
  assert.equal(animation.paused, false);
  assert.equal(animation.currentTime, 375);
});

test('finite animations started by an async update are frozen while it waits', async () => {
  const page = fakePage('?capture=1');
  const pending = Promise.withResolvers();
  const animation = page.anim();
  page.sandbox.Stillmotion.installCapture({ duration: 1000, async update(t) {
    if (t === 200) {
      page.animations.push(animation);
      await pending.promise;
    }
  } });
  const frame = page.sandbox.capture.renderAt(200);
  assert.ok(animation.paused);
  assert.equal(animation.currentTime, 0);
  pending.resolve();
  await frame;
  await page.sandbox.capture.renderAt(350);
  assert.equal(animation.currentTime, 150);
});

test('progress-based scroll and view animations remain driven by their own timelines', () => {
  const page = fakePage('?capture=1');
  class ScrollTimeline {}
  class ViewTimeline extends ScrollTimeline {}
  page.sandbox.ScrollTimeline = ScrollTimeline;
  const timeBased = page.anim();
  const scroll = { timeline: new ScrollTimeline(), pause() { assert.fail('must not pause scroll animation'); },
    set currentTime(value) { assert.fail('must not seek scroll animation numerically'); } };
  const view = { timeline: new ViewTimeline(), pause() { assert.fail('must not pause view animation'); },
    set currentTime(value) { assert.fail('must not seek view animation numerically'); } };
  page.animations.push(timeBased, scroll);
  page.sandbox.Stillmotion.installCapture({ duration: 300, update(t) {
    assert.equal(timeBased.currentTime, t);
    if (t === 100) page.animations.push(view);
  } });
  page.sandbox.capture.renderAt(100);
  page.sandbox.capture.renderAt(200);
  assert.equal(timeBased.currentTime, 200);
  assert.ok(timeBased.paused);
});

test('capture does not re-pause animations that are already paused', () => {
  const page = fakePage('?capture=1');
  let pauses = 0;
  const anim = {
    playState: 'running', currentTime: null,
    pause() { pauses++; this.playState = 'paused'; },
    play() { this.playState = 'running'; },
  };
  page.animations.push(anim);
  page.sandbox.Stillmotion.installCapture({
    duration: 5000,
    update(t) { if (t === 500) anim.play(); },
  });
  for (const t of [0, 100, 300, 500, 1000]) {
    page.sandbox.capture.renderAt(t);
    assert.equal(anim.currentTime, t);
    assert.equal(anim.playState, 'paused');
  }
  assert.equal(pauses, 2, 'initial pause and re-pause after authored resume');
});

test('new nested open shadow roots share frame time and keep their own animation birth times', () => {
  const page = fakePage('?capture=1');
  const animation = page.anim();
  const inner = { querySelectorAll: () => [], getAnimations: () => [animation] };
  const host = { shadowRoot: null };
  const outer = { querySelectorAll: () => [host], getAnimations: () => [] };
  page.sandbox.document.querySelectorAll = () => [{ shadowRoot: outer }];
  const seen = [];
  page.sandbox.Stillmotion.installCapture({ duration: 500, update(t) {
    if (t === 100) host.shadowRoot = inner;
    if (t > 100) seen.push(animation.currentTime);
  } });
  page.sandbox.capture.renderAt(100);
  assert.equal(animation.currentTime, 0);
  page.sandbox.capture.renderAt(300);
  assert.deepEqual(seen, [200]);
  assert.equal(animation.currentTime, 200);
});

test('a non-SMIL element cannot partially enable capture mode', () => {
  const page = fakePage('?capture=1');
  const anim = page.anim();
  page.animations.push(anim);
  const install = svg => page.sandbox.Stillmotion.installCapture({ duration: 500, update() {}, svg });

  const incomplete = { pauseAnimations() { assert.fail('must not pause an invalid SVG clock'); } };
  for (const wrongElement of [false, 0, '', NaN, {}, incomplete, { setCurrentTime() {} }]) {
    assert.throws(() => install(wrongElement), { name: 'TypeError' });
    assert.equal(page.classes.has('capture'), false);
    assert.equal(anim.paused, false);
    assert.equal(anim.currentTime, null);
    assert.equal(page.sandbox.capture, undefined);
  }

  // document.querySelector('svg') can legitimately return null on a CSS-only page.
  install(null);
  assert.equal(anim.paused, true);
  const previous = page.sandbox.capture;
  const added = page.anim();
  page.animations.push(added);
  assert.throws(() => install({}), /capture\.svg/);
  assert.throws(() => install(''), /capture\.svg/);
  assert.equal(page.sandbox.capture, previous);
  assert.equal(added.paused, false);
});
