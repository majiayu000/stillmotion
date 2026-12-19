import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI reports missing and non-file pages before launching Chrome', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-page-test-'));
  try {
    mkdirSync(path.join(dir, 'directory.html'));
    for (const page of ['absent.html', '..draft.html', 'directory.html']) {
      const result = spawnSync(process.execPath, [
        cli, '--page', page, '--root', '.', '--chrome', './nonexistent-synthetic-chromium',
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --page must name an existing file/);
      assert.doesNotMatch(result.stderr, /Browser was not found|Error:/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
