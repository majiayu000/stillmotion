import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

function encoder(native) {
  const writes = { int16: 0, packed: 0 };
  class View extends DataView {
    setInt16(offset, value, endian) {
      if (offset >= 44) writes.int16++;
      return super.setInt16(offset, value, endian);
    }
    setUint32(offset, value, endian) {
      if (offset >= 44) writes.packed++;
      return super.setUint32(offset, value, endian);
    }
  }
  class Bytes extends Uint8Array {}
  // Force each supported base64 path independently of the Node version.
  Bytes.prototype.toBase64 = native ? function () { return Buffer.from(this).toString('base64'); } : undefined;
  const { audio } = loadScripts(['audio.js'], { DataView: View, Uint8Array: Bytes }).Stillmotion;
  return { encode: audio.encodeWav, writes };
}

test('WAV packs each stereo frame with one write and preserves signed PCM bytes', () => {
  const boundary = [-Infinity, -2, -1, -0.999, -0.5, -1 / 32767, -0, 0,
    0.00001, 1 / 32767, 0.5, 0.999, 1, 2, Infinity, NaN, undefined];
  for (const direct of [false, true]) {
    for (const channels of [1, 2, 3, 6]) {
      const { encode, writes } = encoder(direct);
      // Cross the binary-string fallback's chunk boundary, including negative
      // values, clipping and conversion of non-finite values to PCM integers.
      const length = 8193;
      const left = Array.from({ length }, (_, i) => boundary[i % boundary.length]);
      const right = Array.from({ length }, (_, i) => boundary[(i * 7 + 3) % boundary.length]);
      const wav = encode({ sampleRate: 48000, length, numberOfChannels: channels,
        getChannelData: i => {
          assert.ok(i < Math.min(channels, 2), 'WAV exports only the first two channels');
          return i ? right : left;
        } });
      const pcm = Buffer.from(wav, 'base64').subarray(44);
      const expected = new DataView(new ArrayBuffer(length * 4));
      for (let i = 0; i < length; i++) {
        const sample = v => Math.max(-1, Math.min(1, v)) * 0x7fff;
        expected.setInt16(i * 4, sample(left[i]), true);
        expected.setInt16(i * 4 + 2, sample(channels === 1 ? left[i] : right[i]), true);
      }
      assert.deepEqual(pcm, Buffer.from(expected.buffer));
      assert.deepEqual(writes, { int16: 0, packed: length });
    }
  }
});
