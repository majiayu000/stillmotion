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

// The audio smoke fixtures supply a soundtrack for the entire selected window.
// AAC priming and MP4 edit lists can move an edge by one packet plus a muxer tick.
export function assertAudioWindow(stream, seconds) {
  const rate = Number(stream.sample_rate);
  const start = Number.parseFloat(stream.start_time), duration = Number.parseFloat(stream.duration);
  assert.ok(Number.isFinite(rate) && rate > 0, 'invalid audio sample rate');
  const slack = 1024 / rate + 0.001;
  assert.ok(Math.abs(start) <= slack && duration > 0 && Math.abs(start + duration - seconds) <= slack,
    `Expected audio to cover 0..${seconds}s, got start=${start}s duration=${duration}s`);
}
