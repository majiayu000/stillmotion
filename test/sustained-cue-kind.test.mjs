import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

test('a sustained cue resolves a voice-name getter once', () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  let reads = 0;
  const cue = { t: 0, dur: 2, get kind() {
    assert.equal(++reads, 1);
    return 'mark';
  } };
  const seen = [];
  audio.schedule(new FakeAudioContext().createGain(), 0, [cue], {
    mark(_ctx, _out, at, c) { seen.push([at, c.kind, c.dur]); },
  }, 1);
  assert.deepEqual(seen, [[0, 'mark', 1]]);
});

test('a reused sustained cue carries the voice name from each yield', () => {
  const { audio } = loadScripts(['audio.js']).Stillmotion;
  function* list() {
    const cue = { t: 0, dur: 1, kind: 'first' };
    yield cue;
    cue.kind = 'second';
    yield cue;
  }
  const seen = [];
  const mark = (_ctx, _out, _at, c) => seen.push(c.kind);
  audio.schedule(new FakeAudioContext().createGain(), 0, list(), { first: mark, second: mark });
  assert.deepEqual(seen, ['first', 'second']);
});

test('an offline excerpt preserves an inherited voice name on its trimmed cue', async () => {
  class Cue { get kind() { return 'mark'; } }
  class OfflineAudioContext extends FakeAudioContext {
    constructor(channels, length, rate) {
      super(rate);
      this.buffer = this.createBuffer(channels, length, rate);
    }
    async startRendering() { return this.buffer; }
  }
  const cue = Object.assign(new Cue(), { t: 0, dur: 2 });
  const { audio } = loadScripts(['audio.js'], { OfflineAudioContext }).Stillmotion;
  const seen = [];
  await audio.renderWavBase64(0.01, [{ base: -1, cues: [cue] }], {
    mark(_ctx, _out, at, c) { seen.push([at, c.kind, c.dur]); },
  }, 8000);
  assert.deepEqual(seen, [[0, 'mark', 1]]);
});
