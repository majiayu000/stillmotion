import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { audio, voices } = loadScripts(['audio.js', 'voices.js']).Stillmotion;

for (const peak of [0.000001, 0.0001]) {
  test('env fades in and out for quiet peak ' + peak, () => {
    const node = new FakeAudioContext().createGain();
    audio.env(node, 2, 0.125, peak, 0.375);
    assert.deepEqual(node.gain.events, [
      ['set', 0, 2], ['linear', peak, 2.125], ['linear', 0, 2.5],
    ]);
  });
}

for (const kind of ['pluck', 'chime']) {
  test('a quiet ' + kind + ' never schedules gain above the requested peak', () => {
    const ctx = new FakeAudioContext();
    const out = ctx.createGain(), envelope = ctx.createGain();
    ctx.createGain = () => envelope;
    const peak = 0.000001;
    audio.schedule(out, 2, [{ t: 0, kind, f: 440, g: peak }], voices);
    assert.ok(ctx.starts.length > 0);
    const values = envelope.gain.events.map(([, value]) => value);
    assert.deepEqual(values, [0, peak, 0]);
  });
}

test('mute and peaks above the floor retain their original events', () => {
  for (const peak of [0, 0.00010001, 0.25]) {
    const node = new FakeAudioContext().createGain();
    audio.env(node, 2, 0.125, peak, 0.375);
    assert.deepEqual(node.gain.events, peak === 0 ? [['set', 0, 2]] : [
      ['set', 0.0001, 2], ['linear', peak, 2.125], ['exp', 0.0001, 2.5],
    ]);
  }
});
