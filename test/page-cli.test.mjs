import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

test('CLI explains a mismatched recording root without a stack trace', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-root-test-'));
  try {
    mkdirSync(path.join(dir, 'site'));
    writeFileSync(path.join(dir, 'demo.html'), '<!doctype html><title>Demo</title>');
    const run = (page) => spawnSync(process.execPath, [
      cli, '--page', page, '--root', 'site', '--chrome', './nonexistent-synthetic-chromium',
    ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    const mismatched = run('demo.html');
    assert.equal(mismatched.error, undefined);
    assert.equal(mismatched.status, 1);
    assert.equal(mismatched.stderr.trim(), `stillmotion: --page must be inside --root (${path.join(realpathSync(dir), 'site')})`);

    const matched = run('site/absent.html');
    assert.equal(matched.error, undefined);
    assert.equal(matched.status, 1);
    assert.equal(matched.stderr.trim(), 'stillmotion: --page must name an existing file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI preserves directory intent in a page path with a trailing separator', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-page-suffix-'));
  try {
    writeFileSync(path.join(dir, 'fixture.html'), '<!doctype html>');
    for (const separator of new Set(['/', path.sep])) {
      const result = spawnSync(process.execPath, [
        cli, '--page', `fixture.html${separator}`, '--root', '.',
        '--chrome', './nonexistent-synthetic-chromium',
      ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), 'stillmotion: --page must name an existing file');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI validates the recording root before trying to launch Chrome', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-invalid-root-'));
  try {
    writeFileSync(path.join(dir, 'fixture.html'), '<!doctype html>');
    mkdirSync(path.join(dir, 'site'));
    const run = (root, page) => spawnSync(process.execPath, [
      cli, '--page', page, '--root', root, '--chrome', './nonexistent-synthetic-chromium',
    ], { cwd: dir, encoding: 'utf8', timeout: 5000 });
    for (const [root, page] of [
      ['fixture.html', 'fixture.html'],
      ['fixture.html', 'fixture.html/child.html'],
      ['missing', 'missing/child.html'],
    ]) {
      const result = run(root, page);
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), 'stillmotion: --root must name an existing directory');
    }
    const outOfRoot = run('site', 'fixture.html');
    assert.match(outOfRoot.stderr, /^stillmotion: --page must be inside --root/);
    const missingPage = run('site', 'site/child.html');
    assert.equal(missingPage.stderr.trim(), 'stillmotion: --page must name an existing file');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
