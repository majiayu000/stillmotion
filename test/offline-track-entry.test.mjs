import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const first = { base: 0, cues: [{ t: 0, kind: 'mark' }] };

for (const [shape, tracks] of [
  ['sparse', Object.assign(Array(2), { 0: first })],
  ['undefined', [first, undefined]],
  ['null', [first, null]],
]) {
  test(`rejects ${shape} track entries before allocating or scheduling`, async () => {
    let contexts = 0, renders = 0, voices = 0;
    class OfflineAudioContext extends FakeAudioContext {
      constructor(channels, length, rate) {
        super(rate);
        contexts++;
        this.buffer = this.createBuffer(channels, length, rate);
      }
      async startRendering() { renders++; return this.buffer; }
    }
    const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
    await assert.rejects(
      audio.renderWavBase64(0.01, tracks, { mark() { voices++; } }, 8000),
      { name: 'TypeError', message: 'Track 2: track is missing' },
    );
    assert.deepEqual([contexts, renders, voices], [0, 0, 0]);
  });
}
