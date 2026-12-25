import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { lstatSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));

test('CLI rejects existing special output entries before attempting recording', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'sm-special-'));
  const socketPath = path.join(dir, 'bound.sock');
  const fifoPath = path.join(dir, 'named.pipe');
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, resolve);
    });
    const fifo = spawnSync('mkfifo', [fifoPath], { encoding: 'utf8' });
    assert.equal(fifo.status, 0, fifo.stderr);
    writeFileSync(path.join(dir, 'regular.mp4'), 'keep');
    symlinkSync('regular.mp4', path.join(dir, 'link.mp4'));
    symlinkSync('missing.mp4', path.join(dir, 'dangling.mp4'));
    writeFileSync(path.join(dir, 'fixture.html'), '<!doctype html><title>silent</title>');
    const run = (out, page = 'absent.html') => {
      // Explicitly unavailable Chrome prevents real encoding for either path.
      const result = spawnSync(process.execPath, [cli, '--page', page, '--root', '.', '--out', out, '--chrome', './nonexistent-synthetic-chromium'],
        { cwd: dir, encoding: 'utf8', timeout: 5000 });
      assert.equal(result.error, undefined);
      assert.equal(result.status, 1);
      return result.stderr.trim();
    };
    const failures = [];
    for (const out of [socketPath, fifoPath]) {
      for (const page of ['absent.html', 'fixture.html']) {
        if (run(out, page) !== 'stillmotion: --out cannot name a special filesystem entry') failures.push(path.basename(out) + ':' + page);
      }
    }
    assert.deepEqual(failures, []);
    for (const out of ['regular.mp4', 'missing.mp4', 'link.mp4', 'dangling.mp4']) {
      assert.equal(run(out), 'stillmotion: --page must name an existing file');
    }
    assert.equal(run('.'), 'stillmotion: --out must name a file, not a directory');
    assert.ok(lstatSync(socketPath).isSocket());
    assert.ok(lstatSync(fifoPath).isFIFO());
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  }
});
