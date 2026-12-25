import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));

test('CLI rejects a final dot directory component instead of normalizing it to a file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-dot-directory-'));
  try {
    mkdirSync(path.join(dir, 'site'));
    const input = '<!doctype html><title>silent fixture</title>';
    writeFileSync(path.join(dir, 'site', 'fixture.html'), input);
    writeFileSync(path.join(dir, 'existing.mp4'), 'preserve existing');
    const run = (page, out) => {
      const result = spawnSync(process.execPath, [cli, '--page', page, '--root', '.', '--out', out,
        '--chrome', './nonexistent-synthetic-chromium'], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      return result.stderr.trim();
    };
    const failures = [];
    for (const separator of new Set(['/', path.sep])) {
      for (const spelling of ['.', '.' + separator + '.', 'unused' + separator + '..']) {
        const page = ['site', 'fixture.html'].join(separator) + separator + spelling;
        const out = 'existing.mp4' + separator + spelling;
        if (run(page, 'unused.mp4') !== 'stillmotion: --page must name an existing file') failures.push(page);
        if (run('absent.html', out) !== 'stillmotion: --out must name a file, not a directory') failures.push(out);
        if (run('absent.html', 'new.mp4' + separator + spelling) !== 'stillmotion: --out must name a file, not a directory') failures.push('new.mp4' + separator + spelling);
      }
    }
    assert.deepEqual(failures, []);
    assert.match(run('site/./fixture.html', 'existing.mp4'), /Browser was not found|Could not find Chrome/);
    assert.equal(run('absent.html', 'ordinary.'), 'stillmotion: --page must name an existing file');
    assert.equal(readFileSync(path.join(dir, 'existing.mp4'), 'utf8'), 'preserve existing');
    assert.equal(readFileSync(path.join(dir, 'site', 'fixture.html'), 'utf8'), input);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
