import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

test('CLI reports cyclic symbolic links as unusable paths rather than filesystem exceptions', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-path-loop-'));
  try {
    writeFileSync(path.join(dir, 'fixture.html'), '<!doctype html><title>Silent fixture</title>');
    symlinkSync('loop', path.join(dir, 'loop'));
    symlinkSync('second', path.join(dir, 'first'));
    symlinkSync('first', path.join(dir, 'second'));
    const run = (page, root, out = 'ordinary.mp4') => spawnSync(process.execPath, [
      cli, '--page', page, '--root', root, '--out', out,
      '--chrome', './nonexistent-synthetic-chromium',
    ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    const cases = ['loop', 'first'].flatMap(link => [
      [link, '.', 'ordinary.mp4', /^stillmotion: --page must name an existing file$/],
      [`${link}/child.html`, '.', 'ordinary.mp4', /^stillmotion: --page must name an existing file$/],
      [`${link}/child.html`, link, 'ordinary.mp4', /^stillmotion: --root must name an existing directory$/],
      ['fixture.html', '.', `${link}/out.mp4`, /^stillmotion: --out needs an existing parent directory/],
    ]);
    const mismatched = [];
    for (const [page, root, out, expected] of cases) {
      const result = run(page, root, out);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      if (!expected.test(result.stderr.trim()) || /Error:|Browser was not found/.test(result.stderr)) mismatched.push({ page, root, out });
    }
    // Direct output symlinks are replaceable entries, even when their
    // target cannot be resolved. A separate missing page ends validation.
    const replaceable = run('absent.html', '.', 'loop');
    assert.equal(replaceable.stderr.trim(), 'stillmotion: --page must name an existing file');
    assert.match(run('fixture.html', '.').stderr, /Browser was not found|executablePath/);
    assert.deepEqual(mismatched, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
