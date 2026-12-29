import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers.mjs';

test('root discovery reads the DOM properties only once per element per full scan', () => {
  let reads = { name: 0, shadow: 0 };
  const roots = [];
  const child = () => {
    const animation = { playState: 'running', currentTime: null,
      pause() { this.playState = 'paused'; } };
    const root = { getAnimations: () => [animation], querySelectorAll: () => [] };
    roots.push(animation);
    return root;
  };
  const element = (name, shadowRoot, doc) => ({
    get localName() { reads.name++; return name; },
    get shadowRoot() { reads.shadow++; return shadowRoot; },
    contentDocument: name === 'embed' ? undefined : doc,
    getSVGDocument: name === 'embed' ? () => doc : undefined,
  });
  const elements = Array.from({ length: 1024 }, () => element('div'));
  elements.push(element('div', child()), element('iframe', undefined, child()),
    element('object', undefined, child()), element('embed', undefined, child()),
    element('iframe', undefined, null));
  const document = {
    documentElement: { classList: { add() {} } },
    querySelectorAll: () => elements, getAnimations: () => [],
  };
  const page = loadScripts(['capture.js'], { document, location: { search: '?capture=1' } });
  page.Stillmotion.installCapture({ duration: 1000, update() {} });
  page.capture.renderAt(100);
  page.capture.renderAt(200);
  assert.deepEqual(roots.map(a => [a.playState, a.currentTime]), Array(4).fill(['paused', 200]));
  // Install plus two post-update scans, not the pre-update existing-root pass.
  const expected = elements.length * 3;
  console.log('root discovery getter calls:', reads, 'full-scan elements:', expected);
  assert.deepEqual(reads, { name: expected, shadow: expected });
});
