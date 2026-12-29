import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStaticServer } from '../server.mjs';

test('conditional reads of untagged assets evaluate entity-tag preconditions before Range', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-conditions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'asset.txt'), 'abcdef');
  await writeFile(path.join(dir, 'empty.txt'), '');
  const { server, origin } = await startStaticServer(dir);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const stale = '"previous"';
  for (const [method, file, headers, status, body] of [
    ['GET', 'asset.txt', { 'If-None-Match': '*' }, 304, ''],
    ['HEAD', 'asset.txt', { 'If-None-Match': '*' }, 304, ''],
    ['GET', 'empty.txt', { 'If-None-Match': '*' }, 304, ''],
    ['GET', 'asset.txt', { 'If-Match': stale }, 412, ''],
    ['HEAD', 'asset.txt', { 'If-Match': stale }, 412, ''],
    ['GET', 'asset.txt', { 'If-Match': stale, 'If-None-Match': '*' }, 412, ''],
    ['GET', 'asset.txt', { Range: 'bytes=1-2', 'If-None-Match': '*' }, 304, ''],
    ['GET', 'asset.txt', { Range: 'bytes=20-', 'If-None-Match': '*' }, 304, ''],
    ['GET', 'asset.txt', { Range: 'bytes=1-2', 'If-Match': stale }, 412, ''],
    ['GET', 'asset.txt', { Range: 'bytes=1-2', 'If-Match': '*' }, 206, 'bc'],
    ['GET', 'asset.txt', { 'If-None-Match': stale }, 200, 'abcdef'],
    ['HEAD', 'asset.txt', { 'If-Match': '*' }, 200, ''],
    ['GET', 'missing.txt', { 'If-None-Match': '*' }, 404, ''],
    ['GET', 'missing.txt', { 'If-Match': stale }, 404, ''],
    ['POST', 'asset.txt', { 'If-None-Match': '*' }, 405, ''],
  ]) {
    await t.test(method + ' ' + file + ' ' + JSON.stringify(headers), async () => {
      const res = await fetch(origin + '/' + file, { method, headers });
      assert.deepEqual([res.status, await res.text()], [status, body]);
    });
  }
});
