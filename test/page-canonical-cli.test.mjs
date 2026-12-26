import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI accepts pages under a root alias and rejects symlinks leading outside it', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'stillmotion-page-canonical-')));
  try {
    mkdirSync(path.join(dir, 'site'));
    mkdirSync(path.join(dir, 'site-other'));
    writeFileSync(path.join(dir, 'site', 'inside.html'), '<!doctype html>');
    writeFileSync(path.join(dir, 'site-other', 'outside.html'), '<!doctype html>');
    symlinkSync('inside.html', path.join(dir, 'site', 'internal.html'));
    symlinkSync('../site-other/outside.html', path.join(dir, 'site', 'external.html'));
    symlinkSync('../site-other', path.join(dir, 'site', 'external-dir'), 'dir');
    symlinkSync('site', path.join(dir, 'alias'), 'dir');
    const run = (root, page) => spawnSync(process.execPath, [
      cli, '--root', root, '--page', page, '--chrome', './nonexistent-synthetic-chromium',
    ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    const mismatched = [];
    for (const root of ['site', 'alias']) {
      for (const page of ['external.html', 'external-dir/outside.html']) {
        const result = run(root, `${root}/${page}`);
        assert.equal(result.error, undefined);
        assert.equal(result.status, 1);
        if (result.stderr.trim() !== `stillmotion: --page must be inside --root (${path.join(dir, root)})`) mismatched.push(`${root}/${page}`);
      }
      for (const page of ['inside.html', 'internal.html']) {
        const result = run(root, `${root}/${page}`);
        assert.equal(result.error, undefined);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Browser was not found|executablePath/);
      }
    }
    // A caller can spell the page under the physical directory even when the
    // HTTP root is its alias; checking the final symlink target still matters.
    for (const page of ['inside.html', 'internal.html']) {
      const result = run('alias', `site/${page}`);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /Browser was not found|executablePath/);
    }
    const outside = run('alias', 'site/external.html');
    assert.equal(outside.error, undefined);
    assert.equal(outside.status, 1);
    assert.equal(outside.stderr.trim(), `stillmotion: --page must be inside --root (${path.join(dir, 'alias')})`);
    assert.deepEqual(mismatched, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
