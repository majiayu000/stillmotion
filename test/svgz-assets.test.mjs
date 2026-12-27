import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { startStaticServer } from '../server.mjs';

test('compressed SVG assets decode to their authored markup over HTTP', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-svgz-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"/>';
  const compressed = gzipSync(svg);
  await writeFile(path.join(dir, 'panel.SVGZ'), compressed);
  await writeFile(path.join(dir, 'plain.svg'), svg);
  const { server, origin } = await startStaticServer(dir);
  t.after(() => new Promise(resolve => server.close(resolve)));

  const url = origin + '/panel.SVGZ';
  for (const method of ['GET', 'HEAD']) {
    const response = await fetch(url, { method });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/svg+xml', method);
    assert.equal(response.headers.get('content-encoding'), 'gzip', method);
    assert.equal(response.headers.get('content-length'), String(compressed.length), method);
    assert.equal(await response.text(), method === 'GET' ? svg : '', method);
  }

  // Byte offsets and lengths refer to the file as served, before decompression.
  const piece = await new Promise((resolve, reject) => {
    get(url, { headers: { Range: 'bytes=2-5' } }, resolve).on('error', reject);
  });
  assert.equal(piece.statusCode, 206);
  assert.equal(piece.headers['content-encoding'], 'gzip');
  assert.equal(piece.headers['content-range'], `bytes 2-5/${compressed.length}`);
  const chunks = [];
  for await (const chunk of piece) chunks.push(chunk);
  assert.deepEqual(Buffer.concat(chunks), compressed.subarray(2, 6));

  const plain = await fetch(origin + '/plain.svg');
  assert.equal(plain.headers.get('content-type'), 'image/svg+xml');
  assert.equal(plain.headers.get('content-encoding'), null);
  assert.equal(await plain.text(), svg);
});
