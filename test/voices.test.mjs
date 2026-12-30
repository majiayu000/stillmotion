import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

const { voices, audio } = loadScripts(['audio.js', 'voices.js']).Stillmotion;

// Minimal parameters each voice needs
const CUES = {
  pad: { dur: 3, f: [220, 330], g: 0.05 },
  whoosh: { dur: 1, g: 0.1 },
  chime: { f: 880, g: 0.1 },
  pluck: { f: 523, g: 0.1 },
  thump: {},
  motor: { dur: 4.3 },
  wind: { dur: 5 },
  road: { dur: 2 },
  door: {},
  whir: { dur: 0.6 },
  thud: {},
  click: {},
  hum: { dur: 3 },
  boom: {},
};

test('every bundled voice is covered by this test', () => {
  assert.deepEqual(Object.keys(voices).sort(), Object.keys(CUES).sort());
});

for (const [kind, params] of Object.entries(CUES)) {
  test(`voice "${kind}" schedules sound starting at the requested time`, () => {
    const ctx = new FakeAudioContext();
    voices[kind](ctx, ctx.createGain(), 2.5, { t: 0, kind, ...params });
    assert.ok(ctx.starts.length > 0, 'starts at least one source');
    assert.ok(ctx.starts.every((s) => s.t === 2.5), 'all sources start at `at`');
  });
}

test('wind sweeps inside short and long cues even at time zero', () => {
  for (const [start, dur] of [[0, 0.2], [2, 0.5], [0, 5]]) {
    const ctx = new FakeAudioContext();
    const filter = ctx.createBiquadFilter();
    ctx.createBiquadFilter = () => filter;
    voices.wind(ctx, ctx.createGain(), start, { dur });
    const [, , when] = filter.frequency.events.find(([type]) => type === 'exp');
    assert.ok(when > start && when <= start + dur, 'the sweep must occur during the cue');
    if (dur === 5) assert.equal(when, 4.3);
  }
});

for (const kind of ['whoosh', 'wind', 'thump', 'door', 'motor', 'whir', 'thud']) {
  test(`delaying "${kind}" does not advance its frequency sweep`, () => {
    const ctx = new FakeAudioContext();
    const params = [];
    for (const factory of ['createOscillator', 'createBiquadFilter']) {
      const create = ctx[factory].bind(ctx);
      ctx[factory] = () => {
        const node = create();
        params.push(node.frequency);
        return node;
      };
    }
    const at = 2.5;
    voices[kind](ctx, ctx.createGain(), at, { t: 0, kind, ...CUES[kind] });
    const ramps = params.filter(p => p.events.some(([type]) => type === 'exp' || type === 'linear'));
    assert.equal(ramps.length, kind === 'motor' ? 2 : 1);
    for (const p of ramps) {
      assert.deepEqual(p.events[0], ['set', p.value, at]);
      assert.ok(p.events[1][2] > at);
    }
  });
}

test('quiet pad and whoosh envelopes fade in and out without exceeding the cue gain', () => {
  for (const kind of ['pad', 'whoosh']) {
    for (const g of [0.000001, 0.2]) {
      const ctx = new FakeAudioContext();
      const out = ctx.createGain();
      const envelope = ctx.createGain();
      ctx.createGain = () => envelope;
      audio.schedule(out, 2, [{ t: 0, kind, dur: 1, f: [440], g }], voices);
      const values = envelope.gain.events.map(([, value]) => value);
      assert.ok(ctx.starts.length > 0);
      assert.equal(values[0], 0);
      assert.equal(Math.max(...values), g);
      assert.equal(values.at(-1), 0);
    }
  }
});

for (const [kind, ratio] of [['chime', 2.01], ['pluck', 1.003]]) {
  test(`a computed ${kind} cue uses one pitch and gain for both components`, () => {
    const ctx = new FakeAudioContext(), out = ctx.createGain();
    const envelope = ctx.createGain(), oscillators = [];
    ctx.createGain = () => envelope;
    const create = ctx.createOscillator.bind(ctx);
    ctx.createOscillator = () => {
      const node = create();
      oscillators.push(node);
      return node;
    };
    let pitches = 0, gains = 0;
    audio.schedule(out, 0, [{
      t: 0, kind,
      get f() { return ++pitches * 200; },
      get g() { return ++gains * 0.25; },
    }], voices);
    assert.deepEqual(oscillators.map(node => node.frequency.value), [200, 200 * ratio]);
    assert.equal(envelope.gain.events.find(([type]) => type === 'linear')[1], 0.25);
    assert.deepEqual([pitches, gains], [1, 1]);
  });

  test(`a muted ${kind} does not need its computed pitch`, () => {
    const ctx = new FakeAudioContext();
    audio.schedule(ctx.createGain(), 0, [{
      t: 0, kind, g: 0,
      get f() { throw new Error('muted pitch must not be evaluated'); },
    }], voices);
    assert.equal(ctx.starts.length, 0);
  });
}
