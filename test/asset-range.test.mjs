import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { startStaticServer } from '../server.mjs';

test('asset loaders can read one byte range at a time', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-range-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = Buffer.from([0, 255, 42, 128, 12, 0, 17, 99]);
  await writeFile(path.join(dir, 'scene.bin'), bytes);
  await writeFile(path.join(dir, 'empty.bin'), '');
  const { origin, server } = await startStaticServer(dir);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = origin + '/scene.bin';

  await t.test('closed, open and suffix ranges return exactly the selected bytes', async () => {
    for (const [value, start, end] of [
      ['bytes=2-4', 2, 4], ['BYTES=1-1', 1, 1], ['bytes=5-', 5, 7],
      ['bytes=-2', 6, 7], ['bytes=3-99999999999999999999', 3, 7],
      ['bytes=-99999999999999999999', 0, 7],
    ]) {
      const response = await fetch(url, { headers: { Range: value } });
      const received = Buffer.from(await response.arrayBuffer());
      assert.equal(response.status, 206, value);
      assert.equal(response.headers.get('accept-ranges'), 'bytes');
      assert.equal(response.headers.get('content-range'), `bytes ${start}-${end}/8`);
      assert.equal(response.headers.get('content-length'), String(end - start + 1));
      assert.equal(response.headers.get('content-type'), 'application/octet-stream');
      assert.deepEqual(received, bytes.subarray(start, end + 1));
    }
  });

  await t.test('unsatisfiable ranges report the file size', async () => {
    for (const value of ['bytes=8-', 'bytes=99999999999999999999-', 'bytes=-0']) {
      const response = await fetch(url, { headers: { Range: value } });
      assert.equal((await response.arrayBuffer()).byteLength, 0, value);
      assert.equal(response.status, 416);
      assert.equal(response.headers.get('content-range'), 'bytes */8');
    }
  });

  await t.test('unsupported ranges and unverifiable If-Range requests keep the full response', async () => {
    for (const headers of [
      {}, { Range: 'items=1-2' }, { Range: 'bytes=5-2' }, { Range: 'bytes=-' },
      { Range: 'bytes=0-1,4-5' }, { Range: 'bytes=0-1', 'If-Range': '"previous"' },
    ]) {
      const response = await fetch(url, { headers });
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-range'), null);
    }
    const empty = await fetch(origin + '/empty.bin', { headers: { Range: 'bytes=-1' } });
    assert.equal(empty.status, 200);
    assert.equal((await empty.arrayBuffer()).byteLength, 0);
  });

  await t.test('HEAD advertises support without applying Range', async () => {
    const response = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=3-4' } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-length'), '8');
    assert.equal(response.headers.get('content-range'), null);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  });
});
