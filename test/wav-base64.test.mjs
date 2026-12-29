import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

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
  assert.deepEqual(legacy.calls, { direct: 0, binary: 5 });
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
    Math: Object.assign(Object.create(Math), { min(...args) { clamps++; return Math.min(...args); } }),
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

function header(wav) {
  const bytes = Buffer.from(wav, 'base64');
  assert.equal(bytes.readUInt32LE(4), bytes.length - 8, 'RIFF payload size');
  assert.equal(bytes.readUInt32LE(16), 16, 'PCM fmt chunk size');
  assert.equal(bytes.readUInt16LE(20), 1, 'integer PCM format tag');
  assert.equal(bytes.readUInt16LE(32), 4, 'stereo PCM block alignment');
  assert.equal(bytes.toString('ascii', 36, 40), 'data', 'PCM data chunk ID');
  return [bytes.readUInt32LE(24), bytes.readUInt32LE(28), bytes.readUInt32LE(40)];
}

test('encodeWav uses the same whole-Hz PCM rate for both header fields', () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  for (const [input, expected] of [[8000.25, 8000], [8000.75, 8001], [48000, 48000]]) {
    const wav = audio.encodeWav({
      sampleRate: input, length: 1, numberOfChannels: 1,
      getChannelData: () => new Float32Array(1),
    });
    assert.deepEqual(header(wav), [expected, expected * 4, 4]);
  }
});

test('offline rendering uses the encoded PCM rate for its clock and sample count', async () => {
  let context;
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      context = [sampleRate, length];
      this.buffer = this.createBuffer(channels, length, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  for (const [input, expected] of [[8000.25, 8000], [8000.75, 8001]]) {
    const wav = await audio.renderWavBase64(1, [], {}, input);
    assert.deepEqual(context, [expected, expected]);
    assert.deepEqual(header(wav), [expected, expected * 4, expected * 4]);
  }
});

test('WAV rejects rates that cannot fit its whole-Hz stereo PCM fields', async () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  for (const sampleRate of [0.25, 0x40000000]) {
    assert.throws(() => audio.encodeWav({ sampleRate, length: 1, numberOfChannels: 1, getChannelData: () => [0] }), /cannot be represented/);
    await assert.rejects(audio.renderWavBase64(0.001, [], {}, sampleRate), /cannot be represented/);
  }
});

test('legacy WAV encoding bounds each binary input while preserving full base64 bytes', () => {
  class Bytes extends Uint8Array {}
  Bytes.prototype.toBase64 = undefined;
  const inputs = [];
  const { audio } = loadScripts(['audio.js'], {
    Uint8Array: Bytes,
    btoa(bin) { inputs.push(bin.length); return btoa(bin); },
  }).Stillmotion;
  // Exercise each final padding width and both sides of multiple chunk boundaries.
  for (const length of [8180, 8181, 8182, 16372, 16373, 16374, 262144]) {
    inputs.length = 0;
    const samples = Float32Array.from({ length }, (_, i) => (i % 5 - 2) / 2);
    const buffer = { sampleRate: 48000, length, numberOfChannels: 1, getChannelData: () => samples };
    const expected = encoder(true).encode(buffer);
    assert.equal(audio.encodeWav(buffer), expected);
    assert.equal(inputs.reduce((a, b) => a + b, 0), 44 + length * 4);
    assert.ok(inputs.every(n => n <= 32766), 'binary chunks should be bounded, including long WAV exports');
    assert.ok(inputs.slice(0, -1).every(n => n % 3 === 0), 'only the final chunk may need base64 padding');
  }
});
