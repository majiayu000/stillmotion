import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

test('CLI does not normalize an output directory suffix into a filename', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-output-suffix-test-'));
  try {
    const filename = 'ordinary.mp4';
    writeFileSync(path.join(dir, filename), '');
    for (const separator of new Set(['/', path.sep])) {
      const result = spawnSync(process.execPath, [
        cli, '--page', 'absent.html', '--root', '.', `--out=${filename}${separator}`,
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --out must name a file, not a directory/);
    }
    const control = spawnSync(process.execPath, [
      cli, '--page', 'absent.html', '--root', '.', `--out=${filename}`,
    ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    assert.equal(control.error, undefined);
    assert.equal(control.status, 1);
    assert.match(control.stderr, /^stillmotion: --page must name an existing file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI rejects segmented outputs before launching Chrome or replacing a file', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-segmented-output-test-'));
  try {
    for (const output of ['clip.m3u8', 'clip.MPD']) {
      writeFileSync(path.join(dir, output), 'previous output');
      const result = spawnSync(process.execPath, [
        cli, '--page', 'absent.html', '--root', '.', `--out=${output}`,
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --out must use a single-file format/);
      assert.equal(readFileSync(path.join(dir, output), 'utf8'), 'previous output');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
