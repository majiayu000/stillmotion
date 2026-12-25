import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStaticServer } from '../server.mjs';

for (const [label, fixture] of [
  ['multi-chunk UTF-8 asset', Buffer.from('雪'.repeat(55000))],
  ['empty asset', Buffer.alloc(0)],
]) {
  test(`GET reports the byte length: ${label}`, async (t) => {
    const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-length-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    await writeFile(path.join(dir, 'scene.txt'), fixture);
    const { origin, server } = await startStaticServer(dir);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const url = origin + '/scene.txt';
    const head = await fetch(url, { method: 'HEAD' });
    const get = await fetch(url);
    const received = Buffer.from(await get.arrayBuffer());
    assert.equal(get.status, 200);
    assert.equal(head.headers.get('content-length'), String(fixture.length));
    assert.equal(get.headers.get('content-length'), String(fixture.length));
    assert.deepEqual(received, fixture);
  });
}
