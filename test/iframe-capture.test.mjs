import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

test('capture seeks same-origin frames and leaves frame-local scroll timelines alone', () => {
  class FrameScrollTimeline {}
  class PageScrollTimeline {}
  const timed = { playState: 'running', currentTime: null, pause() { this.playState = 'paused'; } };
  const scroll = {
    timeline: new FrameScrollTimeline(),
    pause() { assert.fail('scroll progress must remain layout-driven'); },
    set currentTime(_) { assert.fail('scroll timelines do not accept a time in milliseconds'); },
  };
  const frameDocument = {
    defaultView: { ScrollTimeline: FrameScrollTimeline },
    getAnimations: () => [], querySelectorAll: () => [{ shadowRoot: shadow }],
  };
  const shadow = { ownerDocument: frameDocument, getAnimations: () => [timed, scroll], querySelectorAll: () => [] };
  const frame = { localName: 'iframe', contentDocument: null };
  const document = {
    documentElement: { classList: { add() {} } },
    getAnimations: () => [], querySelectorAll: () => [frame, { localName: 'iframe', contentDocument: null }],
  };
  const page = loadScripts(['capture.js'], { document, ScrollTimeline: PageScrollTimeline, location: { search: '?capture=1' } });
  const seen = [];
  page.Stillmotion.installCapture({ duration: 800, update(t) {
    if (t === 100) frame.contentDocument = frameDocument;
    if (t > 100) seen.push(timed.currentTime);
  } });
  page.capture.renderAt(100);
  assert.equal(timed.playState, 'paused');
  assert.equal(timed.currentTime, 0);
  page.capture.renderAt(600);
  assert.deepEqual(seen, [500]);
});
