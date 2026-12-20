import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI rejects an output directory before launching Chrome', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-output-test-'));
  try {
    for (const value of ['.', 'existing output']) {
      if (value !== '.') mkdirSync(path.join(dir, value));
      const result = spawnSync(process.execPath, [
        cli, '--page', 'fixture.html', '--root', '.', '--chrome',
        './nonexistent-synthetic-chromium', `--out=${value}`,
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --out must name a file, not a directory/);
      assert.doesNotMatch(result.stderr, /Browser was not found|Error:/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const output of ['missing/nested/output.mp4', 'ordinary-file/output.mp4']) {
  test(`CLI explains why the output parent is unusable: ${output}`, () => {
    const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
    const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-output-parent-test-'));
    try {
      writeFileSync(path.join(dir, 'ordinary-file'), '');
      // A missing page ensures even the baseline exits without starting the server or a browser.
      const result = spawnSync(process.execPath, [
        cli, '--page', 'absent.html', '--root', '.', '--chrome',
        './nonexistent-synthetic-chromium', `--out=${output}`,
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --out needs an existing parent directory/);
      assert.doesNotMatch(result.stderr, /Browser was not found|Error:/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
