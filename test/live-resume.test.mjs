import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, FakeAudioContext } from './helpers.mjs';

function setup() {
  const attempts = [];
  class Context extends FakeAudioContext {
    resume() {
      const attempt = Promise.withResolvers();
      attempts.push(attempt);
      return attempt.promise;
    }
  }
  const { Stillmotion } = loadScripts(['audio.js'], { AudioContext: Context });
  return { player: new Stillmotion.audio.LivePlayer({}), attempts };
}

test('failed audio startup turns off and disconnects the live bus', async () => {
  const { player, attempts } = setup();
  assert.equal(player.toggle([]), true);
  const bus = player.bus;
  const err = new Error('resume failed');
  const settled = attempts[0].promise.catch(() => {});
  attempts[0].reject(err);
  await settled;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(player.on, false);
  assert.equal(player.bus, null);
  assert.equal(bus.outputs.length, 0);
  await assert.rejects(player.ready, error => error === err);
});

test('a stale failure leaves the next activation and its new bus alone', async () => {
  const { player, attempts } = setup();
  assert.equal(player.toggle([]), true);
  const stale = player.ready;
  assert.equal(player.toggle([]), false);
  assert.equal(player.toggle([]), true);
  const bus = player.bus;
  const err = new Error('first attempt failed');
  const settled = attempts[0].promise.catch(() => {});
  attempts[0].reject(err);
  attempts[1].resolve();
  await settled;
  await player.ready;
  assert.equal(player.on, true);
  assert.equal(player.bus, bus);
  assert.equal(bus.outputs.length, 1);
  await assert.rejects(stale, error => error === err);
});

test('a failure stops the current activation even after its cue list changes', async () => {
  const { player, attempts } = setup();
  player.toggle([]);
  const first = player.bus;
  player.play([]);
  const replacement = player.bus;
  assert.notEqual(first, replacement);
  const settled = attempts[0].promise.catch(() => {});
  attempts[0].reject(new Error('resume failed after cue replacement'));
  await settled;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(player.on, false);
  assert.equal(player.bus, null);
  assert.equal(replacement.outputs.length, 0);
});

test('successful startup keeps the synchronous toggle and active bus', async () => {
  const { player, attempts } = setup();
  assert.equal(player.toggle([]), true);
  const bus = player.bus;
  attempts[0].resolve();
  await player.ready;
  assert.equal(player.on, true);
  assert.equal(player.bus, bus);
  assert.equal(bus.outputs.length, 1);
});

test('a rejected startup can be retried without changing the toggle contract', async () => {
  const { player, attempts } = setup();
  assert.equal(player.toggle([]), true);
  const first = attempts[0].promise.catch(() => {});
  attempts[0].reject(new Error('resume failed'));
  await first;
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(player.on, false);
  assert.equal(player.toggle([]), true);
  const bus = player.bus;
  attempts[1].resolve();
  await player.ready;
  assert.equal(player.on, true);
  assert.equal(player.bus, bus);
});
