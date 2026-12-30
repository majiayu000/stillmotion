import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { loadScripts } from './helpers.mjs';

test('the README page contract runs without an authored soundtrack', async () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const section = readme.split('## Page contract\n')[1].split('\n## ')[0];
  const example = section.match(/```js\n([\s\S]*?)\n```/)[1];
  const document = {
    documentElement: { classList: { add() {} } },
    querySelector: () => null, querySelectorAll: () => [], getAnimations: () => [],
  };
  const page = loadScripts(['capture.js'], {
    location: { search: '?capture=1' }, document,
    Stillmotion: { audio: { renderWavBase64: () => assert.fail('unexpected audio render') } },
  });
  vm.runInContext(example, page);
  // The recorder invokes any supplied callback before capturing the first frame.
  assert.equal(await page.capture.audioWav?.(), undefined);
  await page.capture.renderAt(0);
});
