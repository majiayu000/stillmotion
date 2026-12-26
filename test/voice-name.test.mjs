import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const cue = kind => ({ t: 0, kind });

test('object method names are not implicit voices during preflight', async () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  let calls = 0;
  const voices = { marker() { calls++; } };
  const out = new FakeAudioContext().createGain();
  for (const kind of ['toString', 'valueOf', 'constructor']) {
    const cues = [cue('marker'), cue(kind)];
    const error = { message: `Unknown voice "${kind}"` };
    assert.throws(() => audio.schedule(out, 0, cues, voices), error);
    // Invalid tracks fail before an OfflineAudioContext is needed.
    await assert.rejects(audio.renderWavBase64(1, [{ base: 0, cues }], voices), error);
    assert.equal(calls, 0);
  }
});

test('an undeclared object method cannot silence active live playback', () => {
  class AudioContext extends FakeAudioContext { resume() {} }
  const { audio } = loadScripts(['audio.js'], { AudioContext, setTimeout() {} }).Stillmotion;
  const player = new audio.LivePlayer({ marker() {} });
  player.toggle([cue('marker')]);
  const original = player.bus;
  assert.throws(() => player.play([cue('toString')]), /Unknown voice "toString"/);
  assert.equal(player.bus, original);
  assert.equal(player.on, true);
});

test('explicit object method names and ordinary inherited voices still work', () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  const out = new FakeAudioContext().createGain();
  const calls = [];
  const voices = Object.create({ inherited() { calls.push(this); } });
  let reads = 0;
  Object.defineProperty(voices, 'toString', { get() {
    reads++;
    return function () { calls.push(this); };
  } });
  audio.schedule(out, 0, [cue('toString'), cue('inherited')], voices);
  assert.equal(reads, 1);
  assert.deepEqual(calls, [voices, voices]);
});
