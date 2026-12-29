import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

test('delayed cleanup disconnects each replaced live bus without muting the current one', async () => {
  const retire = [];
  class AudioContext extends FakeAudioContext { resume() {} }
  const { audio } = loadScripts(['audio.js'], { AudioContext, setTimeout: fn => retire.push(fn) }).Stillmotion;
  const player = new audio.LivePlayer({});
  player.toggle([]);
  await player.ready;
  const first = player.bus;
  player.play([]);
  const second = player.bus;
  player.play([]);
  const current = player.bus;
  assert.equal(retire.length, 2);
  for (const bus of [first, second, current]) assert.deepEqual(bus.outputs, [player.master]);

  retire[0]();
  assert.deepEqual(first.outputs, []);
  assert.deepEqual(second.outputs, [player.master]);
  assert.deepEqual(current.outputs, [player.master]);
  retire[1]();
  assert.deepEqual(second.outputs, []);
  assert.equal(player.bus, current);
  assert.deepEqual(current.outputs, [player.master]);
});
