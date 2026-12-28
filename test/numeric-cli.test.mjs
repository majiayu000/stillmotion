import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
for (const [flag, value] of [
  ['fps', 'NaN'], ['fps', '0'], ['width', '10.5'], ['width', '0'],
  ['width', '251'], ['height', '141'], ['height', ''], ['height', '-1'], ['seconds', 'Infinity'],
  ['seconds', '1e308'], ['seconds', '0'],
]) {
  test(`CLI rejects invalid --${flag} ${JSON.stringify(value)} before launching Chrome`, () => {
    const result = spawnSync(process.execPath, [
      cli, '--page', 'fixture.html', '--root', '.', '--chrome',
      './nonexistent-synthetic-chromium', `--${flag}=${value}`,
    ], { encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(`^stillmotion: --${flag} must be`));
    assert.doesNotMatch(result.stderr, /Browser was not found|Error:/);
  });
}

for (const flag of ['width', 'height']) {
  test(`CLI honors Chrome's inclusive viewport limit for --${flag}`, () => {
    for (const [size, diagnostic] of [
      [10000000, 'stillmotion: --page must name an existing file'],
      [10000002, `stillmotion: --${flag} must be at most 10000000 pixels`],
    ]) {
      // Directory intent is rejected immediately after numeric checks.
      // This exercises both sides without creating a viewport or a recording.
      const result = spawnSync(process.execPath, [
        cli, '--page', 'fixture.html/', `--${flag}=${size}`,
      ], { encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      assert.equal(result.stderr, diagnostic + '\n');
    }
  });
}
