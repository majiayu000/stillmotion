import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function encoder(native) {
  const calls = { direct: 0, binary: 0 };
  class Bytes extends Uint8Array {}
  // Exercise both paths even when the test runner predates Uint8Array.toBase64.
  Bytes.prototype.toBase64 = native ? function () {
    calls.direct++;
    return Buffer.from(this).toString('base64');
  } : undefined;
  const { audio } = loadScripts(['audio.js'], {
    Uint8Array: Bytes,
    btoa(bin) { calls.binary++; return btoa(bin); },
  }).Stillmotion;
  return { encode: audio.encodeWav, calls };
}

test('WAV export skips the binary-string conversion when direct base64 is available', () => {
  const direct = encoder(true);
  const legacy = encoder(false);
  // Include a WAV that crosses the fallback chunk boundary and every padding length.
  for (const length of [1, 2, 3, 8193]) {
    const samples = Float32Array.from({ length }, (_, i) => i % 3 - 1);
    const buffer = { sampleRate: 48000, length, numberOfChannels: 1, getChannelData: () => samples };
    assert.equal(direct.encode(buffer), legacy.encode(buffer));
  }
  assert.deepEqual(direct.calls, { direct: 4, binary: 0 });
  assert.deepEqual(legacy.calls, { direct: 0, binary: 4 });
});

test('older browsers still encode both channels and preserve standard base64 padding', () => {
  const legacy = encoder(false);
  const result = legacy.encode({
    sampleRate: 8000, length: 2, numberOfChannels: 2,
    getChannelData: (i) => i ? [-1, 1] : [1, -1],
  });
  assert.ok(result.endsWith('=='));
  assert.deepEqual([...Buffer.from(result, 'base64').subarray(44)], [255, 127, 1, 128, 1, 128, 255, 127]);
  assert.deepEqual(legacy.calls, { direct: 0, binary: 1 });
});

test('mono WAV reads and quantizes each sample once while duplicating exact PCM bytes', () => {
  const length = 8193;
  const samples = Float32Array.from({ length }, (_, i) => [-2, -0.5, 0, 0.5, 2, NaN][i % 6]);
  let reads = 0, clamps = 0;
  const mono = new Proxy(samples, {
    get(target, key) {
      reads++;
      return target[key];
    },
  });
  const { audio } = loadScripts(['audio.js'], {
    Math: { max: Math.max, min(...args) { clamps++; return Math.min(...args); } },
  }).Stillmotion;
  const encode = (numberOfChannels, getChannelData) =>
    audio.encodeWav({ sampleRate: 48000, length, numberOfChannels, getChannelData });
  const result = encode(1, (channel) => {
    assert.equal(channel, 0);
    return mono;
  });
  assert.equal(reads, length);
  assert.equal(clamps, length);
  clamps = 0;
  assert.equal(result, encode(2, () => samples));
  assert.equal(clamps, length * 2);
});
