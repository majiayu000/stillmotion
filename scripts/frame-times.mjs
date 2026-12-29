import assert from 'node:assert/strict';

// ffprobe lists decoded frames in presentation order. Compare their PTS to
// the capture clock, allowing half a tick when the time base needs rounding.
export function assertFrameTimes(frames, timeBase, fps, count) {
  assert.match(timeBase, /^[1-9]\d*\/[1-9]\d*$/, 'invalid video time base');
  const [num, den] = timeBase.split('/').map(Number);
  const video = frames.filter(frame => frame.media_type === 'video');
  assert.equal(video.length, count, 'decoded video frame count');
  let previous = -Infinity;
  for (const [i, { pts }] of video.entries()) {
    const expected = i * den / (fps * num);
    assert.ok(Number.isSafeInteger(pts) && pts > previous && Math.abs(pts - expected) <= 0.5,
      `Video frame ${i}: expected PTS ${expected} ticks, got ${pts}`);
    previous = pts;
  }
}
