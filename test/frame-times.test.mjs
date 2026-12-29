import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertFrameTimes } from '../scripts/frame-times.mjs';

const frames = values => values.map(pts => ({ media_type: 'video', pts }));

test('accepts presentation timestamps rounded to the nearest tick and ignores audio frames', () => {
  const mixed = frames([0, 33, 67, 100]);
  mixed.splice(1, 0, { media_type: 'audio', pts: -1024 });
  assertFrameTimes(mixed, '1/1000', 30, 4);
});

test('rejects bad frame timestamps even with the same frame count and duration', () => {
  for (const values of [
    [0, 150, 200, 300], [0, 100, 100, 300], [0, 200, 100, 300],
    [10, 110, 210, 310], [null, 100, 200, 300], [0, undefined, 200, 300],
  ]) {
    assert.throws(() => assertFrameTimes(frames(values), '1/1000', 10, 4), /Video frame/);
  }
  assert.throws(() => assertFrameTimes(frames([0, 100, 300]), '1/1000', 10, 4), /frame count/);
});
