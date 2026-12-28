import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { audio } = loadScripts(['audio.js']).Stillmotion;

test('a cue iterator is scheduled from the timing validated at each yield', () => {
  let tick = 0;
  function* cues() {
    for (const name of ['first', 'second']) {
      yield { kind: 'marker', name, get t() { return tick; } };
      tick++;
    }
  }
  const marks = [];
  audio.schedule(new FakeAudioContext().createGain(), 10, cues(), {
    marker(_ctx, _out, at, c) { marks.push([c.name, at]); },
  });
  assert.deepEqual(marks, [['first', 10], ['second', 11]]);
});

test('a voice cannot change the preflight timing of a later sustained cue', () => {
  const hold = { kind: 'hold', t: 1, dur: 3 };
  const marks = [];
  audio.schedule(new FakeAudioContext().createGain(), 10, [{ kind: 'edit', t: 2 }, hold], {
    edit() { hold.t = NaN; hold.dur = 0; },
    hold(_ctx, _out, at, c) { marks.push([at, c.t, c.dur]); },
  }, 2);
  assert.deepEqual(marks, [[10, 1, 2]]);
});

test('offline clipping uses the cue start observed inside the render window', async () => {
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, rate) {
      super(rate);
      this.buffer = this.createBuffer(channels, length, rate);
    }
    async startRendering() { return this.buffer; }
  }
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  function* source() {
    const cue = { kind: 'marker', t: 0.025 };
    yield cue;
    cue.t = 1;
  }
  const starts = [];
  const wav = await audio.renderWavBase64(0.1, [{ base: 0, cues: source() }], {
    marker(_ctx, _out, at) { starts.push(at); },
  }, 8000);
  assert.deepEqual(starts, [0.025]);
  assert.equal(Buffer.from(wav, 'base64').readUInt32LE(40), 800 * 4);
});

for (const key of ['t', 'dur']) {
  test(`a sustained cue reads its ${key} getter only during preflight`, () => {
    let reads = 0;
    const meta = Symbol('custom');
    const cue = { kind: 'mark', t: 1, dur: 3, [meta]: 'ok' };
    Object.defineProperty(cue, key, {
      enumerable: true, get() {
        if (++reads !== 1) throw new Error('timing getter is no longer valid');
        return key === 't' ? 1 : 3;
      },
    });
    const marks = [];
    audio.schedule(new FakeAudioContext().createGain(), 10, [cue], {
      mark(_ctx, _out, at, c) { marks.push([at, c.t, c.dur, c[meta]]); },
    }, 2);
    assert.deepEqual(marks, [[10, 1, 2, 'ok']]);
    assert.equal(reads, 1);
  });
}
