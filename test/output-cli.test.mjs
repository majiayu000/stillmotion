import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('CLI refuses metadata and still-image outputs before they can replace an asset', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-nonvideo-'));
  try {
    for (const output of ['clip.ffmeta', 'cover.PNG', 'frame.jpg', 'poster.tiff']) {
      writeFileSync(path.join(dir, output), 'existing asset');
      const result = spawnSync(process.execPath, [cli, '--page', 'absent.html', '--root', '.', '--out', output],
        { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /^stillmotion: --out must name a video format/, output);
      assert.equal(readFileSync(path.join(dir, output), 'utf8'), 'existing asset');
    }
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

test('CLI resolves intermediate output parents through the filesystem on POSIX',
  { skip: process.platform === 'win32' }, () => {
    const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
    const dir = mkdtempSync(path.join(tmpdir(), 'stillmotion-physical-output-'));
    try {
      mkdirSync(path.join(dir, 'exports', 'nested'), { recursive: true });
      symlinkSync('exports/nested', path.join(dir, 'alias'));
      mkdirSync(path.join(dir, 'exports', 'occupied.mp4'));
      writeFileSync(path.join(dir, 'occupied.mp4'), 'previous recording');
      writeFileSync(path.join(dir, 'regular-file'), '');
      symlinkSync('regular-file', path.join(dir, 'file-alias'));

      const diagnose = (out) => {
        // A missing page ends valid output cases without launching the browser.
        const result = spawnSync(process.execPath, [cli, '--page', 'absent.html', '--root', '.', '--out', out],
          { cwd: dir, encoding: 'utf8', timeout: 5000 });
        assert.equal(result.error, undefined);
        assert.equal(result.status, 1);
        return result.stderr.trim();
      };
      // alias/.. refers to exports. Resolving it lexically would select a
      // replaceable recording instead of detecting the intended directory.
      assert.equal(diagnose('alias/../occupied.mp4'), 'stillmotion: --out must name a file, not a directory');
      for (const parent of ['missing', 'regular-file', 'file-alias']) {
        assert.match(diagnose(`${parent}/../occupied.mp4`), /^stillmotion: --out needs an existing parent directory/);
        assert.match(diagnose(`${dir}/${parent}/../occupied.mp4`), /^stillmotion: --out needs an existing parent directory/);
      }
      assert.equal(diagnose('exports/nested/../free.mp4'), 'stillmotion: --page must name an existing file');
      assert.equal(readFileSync(path.join(dir, 'occupied.mp4'), 'utf8'), 'previous recording');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test('CLI diagnoses incompatible containers before checking the page', () => {
  const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const [output, expected] of [
    ...[['webm', 'WebM'], ['gif', 'GIF'], ['apng', 'APNG'], ['webp', 'WebP']].flatMap(([ext, format]) =>
      [ext, ext.toUpperCase()].map(suffix => [`clip.${suffix}`,
        `stillmotion: --out cannot use ${format} with the recorder's H.264 video codec; use an MP4 or MKV filename`])),
    ['clip.mp4', 'stillmotion: --page must name an existing file'],
    ['clip.mkv', 'stillmotion: --page must name an existing file'],
    ['clip.mov', 'stillmotion: --page must name an existing file'],
    ['clip', 'stillmotion: --page must name an existing file'],
  ]) {
    const result = spawnSync(process.execPath, [cli, '--page', 'absent-webm-preflight-fixture.html', '--root', '.', '--out', output],
      { cwd: root, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, output);
    assert.equal(result.stderr.trim(), expected, output);
  }
});
