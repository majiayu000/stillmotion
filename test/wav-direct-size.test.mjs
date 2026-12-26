import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

test('direct WAV encoding checks the RIFF frame limit before allocating', () => {
  const requested = [];
  const stopped = new Error('stopped before allocating');
  class ObservedBuffer {
    constructor(bytes) { requested.push(bytes); throw stopped; }
  }
  const { audio } = loadScripts(['audio.js'], { ArrayBuffer: ObservedBuffer }).Stillmotion;
  const maxFrames = Math.floor((0xffffffff - 36) / 4);
  const buffer = length => ({ length, sampleRate: 48000 });
  assert.throws(() => audio.encodeWav(buffer(maxFrames + 1)), /WAV frame count exceeds the RIFF size limit/);
  assert.deepEqual(requested, []);

  // The largest representable RIFF size must still reach allocation.
  assert.throws(() => audio.encodeWav(buffer(maxFrames)), error => error === stopped);
  assert.deepEqual(requested, [44 + maxFrames * 4]);
});
