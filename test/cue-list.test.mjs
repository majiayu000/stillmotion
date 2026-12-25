import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { audio } = loadScripts(['audio.js']).Stillmotion;
const cue = { t: 0, kind: 'mark' };

test('a misplaced single cue is diagnosed rather than silently scheduling nothing', () => {
  const out = new FakeAudioContext().createGain();
  assert.throws(() => audio.schedule(out, 0, cue, {}), /Cues must be an iterable or an array-like list/);
});

test('a malformed replacement keeps the live bus instead of muting it', () => {
  const { audio } = loadScripts(['audio.js'], {
    AudioContext: class extends FakeAudioContext { resume() {} },
    setTimeout() {},
  }).Stillmotion;
  const player = new audio.LivePlayer({ mark() {} });
  player.toggle([cue]);
  const playing = player.bus;
  assert.throws(() => player.play(cue), /Cues must be an iterable or an array-like list/);
  assert.equal(player.bus, playing);
  assert.equal(player.on, true);
});

test('empty, iterable, and array-like cue lists remain supported', () => {
  const out = new FakeAudioContext().createGain();
  let calls = 0;
  const voices = { mark() { calls++; } };
  for (const cues of [[], new Set(), { length: 0 }, new Set([cue]), { 0: cue, length: 1 }]) {
    audio.schedule(out, 0, cues, voices);
  }
  let reads = 0;
  const iterable = {
    get [Symbol.iterator]() {
      assert.equal(++reads, 1);
      return function* () { yield cue; };
    },
  };
  audio.schedule(out, 0, iterable, voices);
  assert.equal(calls, 3);
  assert.equal(reads, 1);
});
