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

test('a cue factory cannot silently clear playback or start an offline render', async () => {
  let built = 0, contexts = 0, calls = 0;
  const { audio } = loadScripts(['audio.js'], {
    AudioContext: class extends FakeAudioContext { resume() {} },
    OfflineAudioContext: class {
      constructor() { contexts++; throw new Error('unexpected offline context'); }
    },
    setTimeout() {},
  }).Stillmotion;
  const voices = { mark() { calls++; } };
  const makeCues = () => { built++; return [cue]; };
  const expected = /Cues must be an iterable or an array-like list/;
  const player = new audio.LivePlayer(voices);
  player.toggle([cue]);
  const bus = player.bus;
  assert.throws(() => player.play(makeCues), expected);
  assert.equal(player.bus, bus);
  assert.equal(player.on, true);
  assert.throws(() => audio.schedule(bus, 0, makeCues, voices), expected);
  await assert.rejects(audio.renderWavBase64(1, [{ base: 0, cues: makeCues }], voices), expected);
  assert.equal(contexts, 0);
  assert.equal(built, 0);
  assert.equal(calls, 1);
});

test('a callable cue iterable resolves its iterator once with the original receiver', () => {
  const list = () => { throw new Error('not a cue builder call'); };
  let reads = 0, calls = 0;
  Object.defineProperty(list, Symbol.iterator, { get() {
    reads++;
    return function* () { assert.equal(this, list); yield cue; };
  } });
  audio.schedule(new FakeAudioContext().createGain(), 0, list, { mark() { calls++; } });
  assert.equal(reads, 1);
  assert.equal(calls, 1);
});

test('a disabled iterator needs an array-like fallback before replacing a live bus', () => {
  const { audio } = loadScripts(['audio.js'], {
    AudioContext: class extends FakeAudioContext { resume() {} },
    setTimeout() {},
  }).Stillmotion;
  let calls = 0;
  const voices = { mark() { calls++; } };
  const player = new audio.LivePlayer(voices);
  player.toggle([cue]);
  const playing = player.bus;
  for (const disabled of [null, undefined]) {
    let reads = 0;
    const malformed = { get [Symbol.iterator]() { reads++; return disabled; } };
    assert.throws(() => player.play(malformed), /Cues must be an iterable or an array-like list/);
    assert.equal(reads, 1);
    assert.equal(player.bus, playing);
    assert.equal(player.on, true);
    const arrayLike = { 0: cue, length: 1, [Symbol.iterator]: disabled };
    audio.schedule(playing, 0, arrayLike, voices);
  }
  assert.equal(calls, 3);
});
