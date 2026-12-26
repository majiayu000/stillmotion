import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI resolves parent components in page and root arguments on the filesystem', { skip: process.platform === 'win32' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-input-parent-'));
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  try {
    mkdirSync(path.join(dir, 'scenes', 'nested'), { recursive: true });
    symlinkSync('scenes/nested', path.join(dir, 'alias'), 'dir');
    writeFileSync(path.join(dir, 'scenes', 'scene.html'), '<!doctype html>');
    writeFileSync(path.join(dir, 'decoy.html'), '<!doctype html>');
    symlinkSync('decoy.html', path.join(dir, 'file-alias'));
    const run = (page, root) => {
      const result = spawnSync(process.execPath, [cli, '--page', page, '--root', root,
        '--chrome', './nonexistent-synthetic-chromium'], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      return result.stderr.trim();
    };
    assert.match(run('alias/../scene.html', '.'), /Browser was not found|executablePath/);
    // When both candidates exist, the requested page is still inside scenes.
    writeFileSync(path.join(dir, 'scene.html'), '<!doctype html>');
    assert.match(run('alias/../scene.html', 'scenes'), /Browser was not found|executablePath/);
    symlinkSync('scenes', path.join(dir, 'scenes-alias'), 'dir');
    assert.match(run('alias/../scene.html', 'scenes-alias'), /Browser was not found|executablePath/);
    assert.match(run('scenes/scene.html', 'alias/..'), /Browser was not found|executablePath/);
    assert.match(run('decoy.html', 'alias/..'), /^stillmotion: --page must be inside --root/);
    for (const bad of ['absent', 'decoy.html', 'file-alias']) {
      assert.equal(run(`${bad}/../decoy.html`, '.'), 'stillmotion: --page must name an existing file');
      assert.equal(run('decoy.html', `${bad}/..`), 'stillmotion: --root must name an existing directory');
      // Preserve the literal parent walk in absolute arguments too. path.join
      // would erase the invalid component while forming this fixture.
      assert.equal(run(`${dir}/${bad}/../decoy.html`, '.'), 'stillmotion: --page must name an existing file');
      assert.equal(run('decoy.html', `${dir}/${bad}/..`), 'stillmotion: --root must name an existing directory');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
