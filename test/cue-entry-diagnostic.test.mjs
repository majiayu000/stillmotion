import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const cue = { t: 0, kind: 'marker' };
const malformed = [
  ['null entry', () => [cue, null]],
  ['undefined entry', () => [cue, undefined]],
  ['sparse array entry', () => { const list = [cue]; list.length = 2; return list; }],
  ['array-like missing entry', () => ({0: cue, length: 2})],
  ['iterator null entry', function* () { yield cue; yield null; }],
];

for (const [name, makeList] of malformed) {
  test(`schedule identifies a ${name} before invoking a voice`, () => {
    const { audio } = loadScripts(['audio.js']).Stillmotion;
    let calls = 0;
    assert.throws(() => audio.schedule(new FakeAudioContext().createGain(), 0, makeList(), { marker() { calls++; } }), /Cue 2: cue is missing/);
    assert.equal(calls, 0);
  });
}

test('live replacement keeps its previous bus after a missing cue diagnostic', () => {
  const { audio } = loadScripts(['audio.js'], {AudioContext: class extends FakeAudioContext { resume() {} }, setTimeout() {}}).Stillmotion;
  let calls = 0;
  const player = new audio.LivePlayer({marker() { calls++; }});
  player.toggle([cue]);
  const bus = player.bus;
  assert.throws(() => player.play([cue, null]), /Cue 2: cue is missing/);
  assert.equal(player.bus, bus);
  assert.equal(player.on, true);
  assert.equal(calls, 1);
});

test('offline validation identifies a missing cue before allocating its context', async () => {
  const { audio } = loadScripts(['audio.js'], {OfflineAudioContext: class { constructor() { assert.fail('must validate before allocating context'); } }}).Stillmotion;
  await assert.rejects(audio.renderWavBase64(0.1, [{base: 0, cues: [cue, null]}], {marker() { assert.fail('must not start a voice'); }}, 8000), /Cue 2: cue is missing/);
});
