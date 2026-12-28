import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

class OfflineAudioContext extends FakeAudioContext {
  constructor(channels, length, sampleRate) {
    super(sampleRate);
    this.buffer = this.createBuffer(channels, length, sampleRate);
  }
  async startRendering() { return this.buffer; }
}
const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
const cue = (t, id, dur) => ({ t, kind: 'marker', id, dur });

test('offline scheduling skips cue starts at or beyond the render end', async () => {
  const calls = [];
  const voices = { marker(_ctx, _out, at, c) { calls.push([c.id, at, c.dur]); } };
  const wav = await audio.renderWavBase64(0.5, [
    { base: -1, cues: [cue(0.75, 'overlap', 0.5), cue(1.5, 'end at negative offset')] },
    { base: 0.25, cues: [cue(0.125, 'tail', 1), cue(0.25, 'end'), cue(1, 'later', 0.25)] },
    { base: 1, cues: [cue(0, 'later track')] },
  ], voices, 8000);
  assert.deepEqual(calls, [['overlap', 0, 0.25], ['tail', 0.375, 1]]);
  assert.equal(Buffer.from(wav, 'base64').readUInt32LE(40), 4000 * 4);
});

test('an out-of-window voice cannot abort a shorter offline render', async () => {
  const voices = { marker() { throw new Error('should not schedule this voice'); } };
  const tracks = [{ base: 0, cues: [cue(1, 'end')] }];
  await audio.renderWavBase64(1, tracks, voices, 8000);
  await assert.rejects(audio.renderWavBase64(2, tracks, voices, 8000), /should not schedule/);
  // Structural errors still belong to the authored track, even outside this window.
  await assert.rejects(audio.renderWavBase64(1, tracks, {}, 8000), /Unknown voice "marker"/);
});

test('ordinary scheduling still sends future cues to their voices', () => {
  const starts = [];
  audio.schedule(new FakeAudioContext().createGain(), 1, [cue(50, 'future')], {
    marker(_ctx, _out, at) { starts.push(at); },
  });
  assert.deepEqual(starts, [51]);
});

test('decimal track offsets keep the last sample but exclude the equivalent endpoint', async () => {
  const ids = [];
  const voices = { marker(_ctx, _out, _at, c) { ids.push(c.id); } };
  const cues = [cue(0.1 - 1 / 8000, 'last sample'), cue(0.1, 'end')];
  // 0.7 + 0.1 rounds just below the equivalent timestamp 0.8.
  await audio.renderWavBase64(0.8, [{ base: 0.7, cues }], voices, 8000);
  assert.deepEqual(ids, ['last sample']);
});

for (const [duration, end] of [[0.1, 5.5], [0.2, 5.6]]) {
  test(`an excerpt starting at 5.4 s excludes its ${end} s end cue`, async () => {
    const ids = [];
    const voices = {
      marker(_ctx, _out, _at, c) {
        ids.push(c.id);
        if (c.id === 'end') throw new Error('end cue must not run');
      },
    };
    const cues = [cue(end - 1 / 8000, 'last sample'), cue(end - 0.1 / 8000, 'inside'), cue(end, 'end')];
    // Subtraction can lose several ULPs of the short duration. Adding back
    // the duration need not give the exact authored end either (5.4 + 0.2).
    await audio.renderWavBase64(duration, [{ base: -5.4, cues }], voices, 8000);
    assert.deepEqual(ids, ['last sample', 'inside']);
  });
}

test('rounding a track endpoint onto the last sample does not discard that sample', async () => {
  const start = 2 ** 40;
  const last = 8 / 32768;
  const calls = [];
  // In track coordinates the last sample and the end round to the same time.
  assert.equal(start + last, start + 0.00026);
  await audio.renderWavBase64(0.00026, [{ base: -start, cues: [cue(start + last, 'last')] }], {
    marker(_ctx, _out, at) { calls.push(at); },
  }, 32768);
  assert.deepEqual(calls, [last]);
});

test('a cue on the final sample survives an endpoint one ULP later', async () => {
  const stop = new Error('stop after scheduling');
  let frames;
  class ProbeContext extends FakeAudioContext {
    constructor(channels, length, rate) { super(rate); frames = length; }
    startRendering() { throw stop; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext: ProbeContext }).Stillmotion;
  const end = 0.1 + 0.2, rate = 8000;
  const seen = [];
  await assert.rejects(audio.renderWavBase64(end, [{ base: 0, cues: [
    cue(0.3, 'last sample'), cue(end, 'end'),
  ] }], { marker(_ctx, _out, at, c) { seen.push([c.id, at]); } }, rate), e => e === stop);
  assert.equal(frames, 2401);
  assert.deepEqual(seen, [['last sample', (frames - 1) / rate]]);
});
