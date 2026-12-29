import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const html = readFileSync(new URL('../examples/basic/index.html', import.meta.url), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];

function example(resume = () => {}, bounceLead = null) {
  let elapsed = 0, frame, click;
  const notes = [];
  const clock = {};
  const hint = {
    pressed: null,
    setAttribute(name, value) { if (name === 'aria-pressed') this.pressed = value; },
  };
  const page = loadScripts(['audio.js', 'capture.js'], {
    performance: { now: () => 123 + elapsed },
    document: {
      getElementById: (id) => id === 'hint' ? hint : clock,
      querySelector: () => ({ getAnimations: () => bounceLead === null ? [] : [{ get currentTime() { return elapsed + bounceLead; } }] }),
    },
    addEventListener(name, fn) { if (name === 'click') click = fn; },
    requestAnimationFrame(fn) { frame = fn; },
    AudioContext: class extends FakeAudioContext { resume() { return resume(); } },
    setTimeout(fn) { fn(); },
  });
  page.Stillmotion.voices = { pluck(ctx, out, at, cue) { notes.push(cue.t); } };
  vm.runInContext(script, page);
  return {
    notes, clock, hint,
    tick(ms) { elapsed = ms; frame(); },
    toggle(ms) { elapsed = ms; click(); },
  };
}

test('the basic example keeps scheduling sound after the clock wraps', () => {
  const page = example();
  page.toggle(1000);
  page.tick(3999);
  assert.deepEqual(page.notes, [1.5, 2.5, 3.5]);
  page.tick(4000);
  page.tick(4016);
  assert.deepEqual(page.notes.slice(3), [0.5, 1.5, 2.5, 3.5]);
  assert.equal(page.clock.textContent, '0.02 s');
  // Skip several loops, including a first beat that has already passed.
  page.tick(16900);
  assert.deepEqual(page.notes.slice(7), [1.5, 2.5, 3.5]);
});

test('the clock and sound follow a bounce that started before scripts finished loading', () => {
  const page = example(undefined, 750);
  assert.equal(page.clock.textContent, '0.75 s');
  page.toggle(0);
  assert.deepEqual(page.notes, [1.5, 2.5, 3.5]);
  page.tick(3250);
  assert.equal(page.clock.textContent, '0.00 s');
  assert.deepEqual(page.notes.slice(3), [0.5, 1.5, 2.5, 3.5]);
});

test('clicking before a loop’s first frame schedules once and muting survives later loops', () => {
  const page = example();
  page.tick(3999);
  page.toggle(4001);
  page.tick(4016);
  assert.deepEqual(page.notes, [0.5, 1.5, 2.5, 3.5]);
  page.toggle(8000);
  page.tick(8016);
  page.tick(12000);
  assert.equal(page.notes.length, 4);
});

test('sound has a native toggle button that reports the player state', () => {
  const button = html.match(/<button\b([^>]+)>Sound<\/button>/i);
  assert.ok(button, 'keyboard users need a focusable native sound button');
  assert.match(button[1], /\bid="hint"/);
  assert.match(button[1], /\baria-pressed="false"/);
  const page = example();
  page.toggle(1000);
  assert.equal(page.hint.pressed, 'true');
  page.tick(4000);
  assert.equal(page.hint.pressed, 'true');
  page.toggle(4500);
  assert.equal(page.hint.pressed, 'false');
});

test('the sound button resets if the browser cannot resume the context', async () => {
  const startup = Promise.withResolvers();
  const settled = startup.promise.catch(() => {});
  const page = example(() => startup.promise);
  page.toggle(1000);
  assert.equal(page.hint.pressed, 'true');
  startup.reject(new Error('synthetic resume failure'));
  await settled;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.hint.pressed, 'false');
});

test('capture exports the four audible bounce cues on the same timeline', async () => {
  const voices = { pluck() {} };
  const rendered = Symbol('rendered soundtrack');
  let hook, calls = 0;
  const audio = { renderWavBase64(total, tracks, table) {
    calls++;
    assert.equal(total * 1000, hook.duration);
    assert.equal(table, voices);
    assert.equal(tracks.length, 1);
    const [{ base, cues }] = tracks;
    assert.equal(base, 0);
    assert.deepEqual(Array.from(cues, c => c.t), [0.5, 1.5, 2.5, 3.5]);
    assert.ok(cues.every(c => c.kind === 'pluck' && c.g > 0 && Number.isFinite(c.f) && c.f > 0));
    return rendered;
  } };
  vm.runInNewContext(script, { document: { getElementById: () => ({}) },
    Stillmotion: { isCapture: true, voices, audio, installCapture(value) { hook = value; } },
  });
  assert.equal(await hook.audio(), rendered);
  assert.equal(calls, 1);
});
