import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { audio } = loadScripts(['audio.js']).Stillmotion;

// A recording voice table: each call logs (kind, at, dur)
function recorder() {
  const calls = [];
  const voice = (kind) => (ctx, out, at, cue) => calls.push({ kind, at, dur: cue.dur });
  return { calls, voices: { blip: voice('blip'), drone: voice('drone') } };
}

test('schedule offsets instant cues by base and skips cues before `from`', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  audio.schedule(out, 10, [{ t: 0.5, kind: 'blip' }, { t: 2, kind: 'blip' }], voices, 1);
  assert.deepEqual(calls, [{ kind: 'blip', at: 10 + 2 - 1, dur: undefined }]);
});

test('schedule trims sustained cues that already started and drops finished ones', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  const cues = [{ t: 0, kind: 'drone', dur: 4 }, { t: 0, kind: 'drone', dur: 1 }, { t: 3, kind: 'drone', dur: 2 }];
  audio.schedule(out, 0, cues, voices, 2);
  assert.deepEqual(calls, [
    { kind: 'drone', at: 0, dur: 2 },
    { kind: 'drone', at: 1, dur: 2 },
  ]);
});

test('zero-length sustained cues stay silent without suppressing instant cues', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  audio.schedule(out, 0, [
    { t: 0, kind: 'drone', dur: 0 },
    { t: 1, kind: 'drone', dur: 0 },
    { t: 2, kind: 'blip' },
  ], voices);
  assert.deepEqual(calls, [{ kind: 'blip', at: 2, dur: undefined }]);
});

test('seeking to a decimal cue end does not restart the motor tail', () => {
  const { voices } = loadScripts(['audio.js', 'voices.js']).Stillmotion;
  const ctx = new FakeAudioContext();
  audio.schedule(ctx.createGain(), 2, [{ t: 0.1, dur: 0.2, kind: 'motor' }], voices, 0.3);
  assert.deepEqual(ctx.starts, []);
});

test('seeking keeps real remainders and cues starting at the boundary', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  audio.schedule(out, 2, [
    { t: 0.1, kind: 'drone', dur: 0.2 + 1 / 44100 },
    { t: 0.3, kind: 'blip' },
    { t: 0.3, kind: 'drone', dur: 0.1 },
  ], voices, 0.3);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].at, 2);
  assert.ok(Math.abs(calls[0].dur - 1 / 44100) < 1e-15);
  assert.deepEqual(calls[1], { kind: 'blip', at: 2, dur: undefined });
  assert.deepEqual(calls[2], { kind: 'drone', at: 2, dur: 0.1 });
});

test('schedule rejects unknown voices with a clear error', () => {
  const out = new FakeAudioContext().createGain();
  assert.throws(() => audio.schedule(out, 0, [{ t: 0, kind: 'nope' }], {}), /Unknown voice "nope"/);
});

test('encodeWav writes a valid 16-bit stereo header and clamps samples', () => {
  const L = Float32Array.from([0, 0.5, 2, -2]), R = Float32Array.from([0, -0.5, 1, -1]);
  const b64 = audio.encodeWav({ sampleRate: 44100, length: 4, getChannelData: (i) => (i ? R : L) });
  const buf = Buffer.from(b64, 'base64');
  assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
  assert.equal(buf.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(buf.readUInt16LE(22), 2);
  assert.equal(buf.readUInt32LE(24), 44100);
  assert.equal(buf.readUInt16LE(34), 16);
  assert.equal(buf.readUInt32LE(40), 16);
  assert.equal(buf.length, 44 + 16);
  const sample = (frame, ch) => buf.readInt16LE(44 + frame * 4 + ch * 2);
  assert.equal(sample(1, 0), Math.trunc(0.5 * 0x7fff));
  assert.equal(sample(2, 0), 0x7fff);
  assert.equal(sample(3, 0), -0x7fff);
  assert.equal(sample(1, 1), Math.trunc(-0.5 * 0x7fff));
});

test('offline WAV length rounds up only for genuine partial samples', async () => {
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      this.buffer = this.createBuffer(channels, length, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  for (const [seconds, sampleRate, frames] of [
    [0.07, 44100, 3087],
    [0.017, 48000, 816],
    [0.070001, 44100, 3088],
    [0.069999, 44100, 3087],
  ]) {
    const wav = Buffer.from(await audio.renderWavBase64(seconds, [], {}, sampleRate), 'base64');
    assert.equal(wav.readUInt32LE(40), frames * 4);
    assert.equal(wav.length, 44 + frames * 4);
  }
});

test('LivePlayer stays silent until toggled on', () => {
  const { calls, voices } = recorder();
  const player = new audio.LivePlayer(voices);
  player.play([{ t: 0, kind: 'blip' }]);
  assert.equal(calls.length, 0);
});

test('encodeWav duplicates a mono AudioBuffer into both stereo channels', () => {
  const mono = {
    sampleRate: 8000, numberOfChannels: 1, length: 3,
    getChannelData(channel) {
      assert.equal(channel, 0);
      return Float32Array.from([0.5, -1, 0]);
    },
  };
  const buf = Buffer.from(audio.encodeWav(mono), 'base64');
  assert.equal(buf.readUInt16LE(22), 2);
  assert.equal(buf.readUInt32LE(24), 8000);
  assert.equal(buf.readUInt32LE(40), 12);
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => buf.readInt16LE(44 + i * 2)),
    [16383, 16383, -32767, -32767, 0, 0]);
});

test('an unknown voice leaves the whole schedule silent', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  assert.throws(() => audio.schedule(out, 2, [
    { t: 0, kind: 'blip' },
    { t: 1, kind: 'missing' },
  ], voices), /Unknown voice "missing"/);
  assert.deepEqual(calls, []);
  audio.schedule(out, 2, [{ t: 0, kind: 'blip' }], voices);
  assert.deepEqual(calls, [{ kind: 'blip', at: 2, dur: undefined }]);
});

test('LivePlayer keeps the current bus when a replacement voice is unknown', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const timers = [];
  const { audio: liveAudio } = loadScripts(['audio.js'], {
    AudioContext,
    setTimeout: (fn) => timers.push(fn),
  }).Stillmotion;
  const player = new liveAudio.LivePlayer(voices);
  assert.equal(player.toggle([{ t: 0, kind: 'blip' }]), true);
  const playing = player.bus;
  assert.throws(() => player.play([{ t: 0, kind: 'missing' }]), /Unknown voice "missing"/);
  assert.equal(player.bus === playing, true);
  assert.equal(timers.length, 0);
  assert.equal(calls.length, 1);
  // An authored voice table can contain metadata instead of a voice function.
  voices.metadata = { label: 'soft' };
  assert.throws(() => player.play([{ t: 0, kind: 'metadata' }]), /Voice "metadata" must be a function/);
  assert.equal(player.bus, playing);
  assert.equal(timers.length, 0);
  assert.equal(calls.length, 1);
  player.play([{ t: 0, kind: 'drone' }]);
  assert.notEqual(player.bus, playing);
  assert.equal(timers.length, 1);
  assert.equal(calls.at(-1).kind, 'drone');
});

test('an invalid first toggle leaves playback off and a corrected toggle starts it', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const { audio: liveAudio } = loadScripts(['audio.js'], { AudioContext, setTimeout() {} }).Stillmotion;
  const player = new liveAudio.LivePlayer(voices);
  assert.throws(() => player.toggle([{ t: 0, kind: 'missing' }]), /Unknown voice "missing"/);
  assert.equal(player.on, false);
  assert.equal(player.ctx, null);
  assert.equal(player.bus, null);
  assert.deepEqual(calls, []);
  assert.equal(player.toggle([{ t: 0, kind: 'blip' }]), true);
  assert.equal(calls.length, 1);
  assert.ok(player.bus);
  assert.equal(player.toggle([{ t: 0, kind: 'missing' }]), false);
  assert.equal(player.bus, null);
});

test('offline rendering validates every track before scheduling any voice', async () => {
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      this.buffer = this.createBuffer(channels, length, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  const { calls, voices } = recorder();
  const first = { base: 0, cues: [{ t: 0.01, kind: 'blip' }] };
  await assert.rejects(audio.renderWavBase64(0.1, [
    first, { base: 0.05, cues: [{ t: 0.01, kind: 'unknown' }] },
  ], voices, 8000), /Unknown voice "unknown"/);
  assert.deepEqual(calls, []);
  const wav = Buffer.from(await audio.renderWavBase64(0.1, [
    first, { base: 0.05, cues: [{ t: 0.01, kind: 'drone' }] },
  ], voices, 8000), 'base64');
  assert.deepEqual(calls.map(({ kind, at }) => [kind, at]), [['blip', 0.01], ['drone', 0.05 + 0.01]]);
  assert.equal(wav.readUInt32LE(40), 800 * 4);
});

test('a throwing replacement voice does not stop the active bus', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const timers = [];
  const { audio: liveAudio } = loadScripts(['audio.js'], {
    AudioContext, setTimeout: (fn) => timers.push(fn),
  }).Stillmotion;
  const player = new liveAudio.LivePlayer(voices);
  player.toggle([{ t: 0, kind: 'blip' }]);
  const playing = player.bus;
  voices.broken = () => { throw new Error('cannot schedule this cue'); };
  assert.throws(() => player.play([{ t: 0, kind: 'broken' }]), /cannot schedule this cue/);
  assert.equal(player.bus === playing, true);
  assert.equal(timers.length, 0);
  player.play([{ t: 0, kind: 'drone' }]);
  assert.notEqual(player.bus, playing);
  assert.equal(timers.length, 1);
  assert.deepEqual(calls.map(({ kind }) => kind), ['blip', 'drone']);
});

test('a failed first voice leaves playback off and permits retry', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const { audio } = loadScripts(['audio.js'], { AudioContext }).Stillmotion;
  const player = new audio.LivePlayer(voices);
  voices.broken = () => { throw new Error('cannot schedule this cue'); };
  assert.throws(() => player.toggle([{ t: 0, kind: 'broken' }]), /cannot schedule this cue/);
  assert.equal(player.on, false);
  assert.equal(player.bus, null);
  assert.equal(player.toggle([{ t: 0, kind: 'blip' }]), true);
  assert.deepEqual(calls.map(({ kind }) => kind), ['blip']);
});

test('live playback uses the voice returned by its preflight lookup', () => {
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  let reads = 0;
  const calls = [];
  const voices = {
    get blip() {
      if (++reads > 1) throw new Error('voice is created once per cue');
      return function (_ctx, _out, _at, cue) {
        calls.push([this === voices, cue.label]);
      };
    },
  };
  const { audio } = loadScripts(['audio.js'], { AudioContext }).Stillmotion;
  const player = new audio.LivePlayer(voices);
  assert.equal(player.toggle([{ t: 0, kind: 'blip', label: 'intro' }]), true);
  assert.deepEqual(calls, [[true, 'intro']]);
  assert.equal(reads, 1);
});

test('schedule diagnoses non-finite cue timing before starting any voices', () => {
  for (const [bad, message] of [
    [{ t: NaN }, /Cue 2: t must be a finite number/],
    [{ t: Infinity }, /Cue 2: t must be a finite number/],
    [{ t: 1, dur: Infinity }, /Cue 2: dur must be a finite number/],
  ]) {
    const { calls, voices } = recorder();
    const out = new FakeAudioContext().createGain();
    assert.throws(() => audio.schedule(out, 0, [
      { t: 0, kind: 'blip' }, { ...bad, kind: 'drone' },
    ], voices), message);
    assert.deepEqual(calls, []);
  }
});

test('schedule rejects non-finite base and seek offsets before invoking voices', () => {
  const { calls, voices } = recorder();
  const out = new FakeAudioContext().createGain();
  const cues = [{ t: 1, dur: 2, kind: 'drone' }];
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.throws(() => audio.schedule(out, bad, cues, voices), /base must be a finite number/);
    assert.throws(() => audio.schedule(out, 0, cues, voices, bad), /from must be a finite number/);
  }
  assert.deepEqual(calls, []);
});

test('offline WAV rejects invalid durations before constructing an audio context', async () => {
  let contexts = 0;
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, _length, sampleRate) {
      super(sampleRate);
      contexts++;
      this.buffer = this.createBuffer(channels, 1, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  for (const duration of [0, -1, NaN, Infinity, '0.1']) {
    await assert.rejects(audio.renderWavBase64(duration, [], {}), /duration must be a positive finite number/);
  }
  assert.equal(contexts, 0);
});

test('offline WAV rejects non-finite track offsets before rendering', async () => {
  let contexts = 0;
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      contexts++;
      this.buffer = this.createBuffer(channels, length, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  const cue = { t: 0, kind: 'tone' };
  const offsets = [];
  const voices = { tone: (_ctx, _out, at) => offsets.push(at) };
  for (const base of [NaN, Infinity, -Infinity]) {
    await assert.rejects(audio.renderWavBase64(0.01, [{ base: 0, cues: [cue] }, { base, cues: [cue] }], voices),
      /track 2: base must be a finite number/i);
  }
  assert.equal(contexts, 0);
  assert.deepEqual(offsets, []);
  await audio.renderWavBase64(0.01, [{ base: -0.001, cues: [{ ...cue, t: 0.003 }] }, { base: 0, cues: [cue] }], voices);
  assert.equal(contexts, 1);
  assert.deepEqual(offsets, [0.002, 0]);
});

test('offline WAV diagnoses invalid sample rates before constructing a context', async () => {
  const rates = [];
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, _length, sampleRate) {
      super(sampleRate);
      rates.push(sampleRate);
      this.buffer = this.createBuffer(channels, 1, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  for (const rate of [0, -1, NaN, Infinity, '48000']) {
    await assert.rejects(audio.renderWavBase64(0.01, [], {}, rate),
      /WAV sample rate must be a positive finite number/);
  }
  assert.deepEqual(rates, []);
  await audio.renderWavBase64(0.01, [], {}, 48000);
  assert.deepEqual(rates, [48000]);
});

test('LivePlayer rejects nonfinite seek offsets without replacing audio', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const { audio: liveAudio } = loadScripts(['audio.js'], { AudioContext }).Stillmotion;
  const player = new liveAudio.LivePlayer(voices);
  const cues = [{ t: 0, kind: 'drone', dur: 1 }];
  assert.throws(() => player.toggle(cues, NaN), /Schedule from must be a finite number/);
  assert.equal(player.ctx, null);
  assert.equal(player.toggle(cues, 0.5), true);
  assert.equal(calls[0].dur, 0.5);
  const playing = player.bus;
  assert.throws(() => player.play(cues, Infinity), /Schedule from must be a finite number/);
  assert.equal(player.bus, playing);
  assert.equal(calls.length, 1);
});

test('offline WAV rejects frame counts that cannot fit the RIFF size field', async () => {
  const lengths = [];
  class ObservedOfflineContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      lengths.push(length);
      this.buffer = this.createBuffer(channels, 1, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { Stillmotion: { audio } } = loadScripts(['audio.js'], { OfflineAudioContext: ObservedOfflineContext });
  const maxFrames = Math.floor((0xffffffff - 36) / 4);
  await assert.rejects(audio.renderWavBase64((maxFrames + 1) / 8000, [], {}, 8000),
    /WAV frame count exceeds the RIFF size limit/);
  await assert.rejects(audio.renderWavBase64(Number.MAX_VALUE, [], {}, 8000),
    /WAV frame count exceeds the RIFF size limit/);
  assert.deepEqual(lengths, []);
  await audio.renderWavBase64(maxFrames / 8000, [], {}, 8000);
  assert.deepEqual(lengths, [maxFrames]);
});

test('live seek preserves a one-shot cue at an equivalent decimal boundary', () => {
  const { calls, voices } = recorder();
  class AudioContext extends FakeAudioContext {
    resume() {}
  }
  const { audio: liveAudio } = loadScripts(['audio.js'], {
    AudioContext, setTimeout() {},
  }).Stillmotion;
  const player = new liveAudio.LivePlayer(voices);
  const from = 0.1 + 0.2;
  assert.equal(player.toggle([
    { t: 0.3 - 1 / 44100, kind: 'blip' }, // genuinely in the past
    { t: 0.3, kind: 'blip' }, // arithmetically the same seek time
    { t: 0.3 + 1 / 44100, kind: 'blip' }, // genuinely in the future
  ], from), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].at, 0.02);
  assert.ok(Math.abs(calls[1].at - (0.02 + 1 / 44100)) < 1e-15);
});

test('offline tracks beginning before zero clip to the export timeline', async () => {
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, sampleRate) {
      super(sampleRate);
      this.buffer = this.createBuffer(channels, length, sampleRate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  const calls = [];
  const voices = { silent(_ctx, _out, at, cue) {
    // Web Audio source.start(when) rejects negative times.
    if (at < 0) throw new RangeError('negative source start');
    calls.push([cue.id, at, cue.dur]);
  } };
  const cues = [
    { id: 'past one-shot', t: 0 },
    { id: 'ends at origin', t: 0, dur: 0.5 },
    { id: 'spans origin', t: 0.25, dur: 0.5 },
    { id: 'starts at origin', t: 0.5 },
    { id: 'later', t: 0.625 },
  ].map(cue => ({ ...cue, kind: 'silent' }));
  await audio.renderWavBase64(0.5, [{ base: -0.5, cues }], voices, 8000);
  assert.deepEqual(calls, [
    ['spans origin', 0, 0.25],
    ['starts at origin', 0, undefined],
    ['later', 0.125, undefined],
  ]);
});
