import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeAudioContext, loadScripts } from './helpers.mjs';

function makePlayer() {
  class AudioContext extends FakeAudioContext { resume() { return Promise.resolve(); } }
  const { LivePlayer } = loadScripts(['audio.js'], { AudioContext }).Stillmotion.audio;
  return new LivePlayer({});
}

for (const [paused, method] of [[true, 'suspend'], [false, 'resume']]) {
  test(`LivePlayer.pause(${paused}) waits for ${method} and forwards its errors`, async () => {
    const player = makePlayer();
    player.toggle([]);
    const pending = Promise.withResolvers();
    player.ctx[method] = () => pending.promise;
    let done = false;
    const completion = Promise.resolve(player.pause(paused)).then(() => { done = true; });
    await Promise.resolve();
    assert.equal(done, false);
    pending.resolve();
    await completion;
    assert.equal(done, true);

    const failure = new Error('audio context is closed');
    player.ctx[method] = () => Promise.reject(failure);
    await assert.rejects(player.pause(paused), (reason) => reason === failure);
  });
}

test('pause and resume before first playback return fulfilled promises', async () => {
  const player = makePlayer();
  await assert.doesNotReject(player.pause(true));
  await assert.doesNotReject(player.pause(false));
  assert.equal(player.ctx, null);
});
