import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { audio, voices } = loadScripts(['audio.js', 'voices.js']).Stillmotion;
for (const [kind, params] of Object.entries({
  whoosh: { dur: 1 }, pad: { dur: 1, f: [0] }, chime: { f: 0 }, pluck: { f: 0 },
})) {
  test(`zero gain mutes ${kind} without suppressing an adjacent nonzero cue`, () => {
    const ctx = new FakeAudioContext();
    const out = ctx.createGain();
    audio.schedule(out, 0, [
      { t: 0, kind, g: 0, ...params },
      { t: 2, kind, g: 0.2, ...params },
    ], voices);
    assert.ok(ctx.starts.length > 0, 'the nonzero cue must still schedule its sources');
    assert.ok(ctx.starts.every(({ t }) => t === 2), 'the muted cue must not start sources');
  });
}

test('custom voices receive their own zero-valued parameters', () => {
  const calls = [];
  const out = new FakeAudioContext().createGain();
  audio.schedule(out, 0, [{ t: 0.5, kind: 'marker', g: 0 }], {
    marker(ctx, bus, at, cue) { calls.push([at, cue.g]); },
  });
  assert.deepEqual(calls, [[0.5, 0]]);
});

test('the public envelope helper keeps a custom zero-peak cue silent', () => {
  const ctx = new FakeAudioContext();
  const envelopes = [];
  audio.schedule(ctx.createGain(), 1, [
    { t: 0, kind: 'marker', g: 0 },
    { t: 2, kind: 'marker', g: 0.25 },
  ], {
    marker(ctx, _out, at, cue) {
      const node = ctx.createGain();
      audio.env(node, at, 0.25, cue.g, 0.5);
      envelopes.push(node.gain.events);
    },
  });
  assert.deepEqual(envelopes, [
    [['set', 0, 1]],
    [['set', 0.0001, 3], ['linear', 0.25, 3.25], ['exp', 0.0001, 3.75]],
  ]);
});
