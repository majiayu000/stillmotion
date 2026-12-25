import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStaticServer } from '../server.mjs';

function query(origin, raw, method) {
  return new Promise((resolve, reject) => {
    const req = request(origin, { path: raw, method }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve([res.statusCode, body]));
      res.on('error', reject);
    });
    req.setTimeout(2000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

test('decoded terminal dot directory components do not designate regular assets', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-encoded-dot-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    await writeFile(path.join(dir, 'fixture.html'), 'fixture');
    await writeFile(path.join(dir, 'report..html'), 'control');
    await mkdir(path.join(dir, 'folder'));
    const errors = [];
    for (const method of ['GET', 'HEAD']) {
      for (const suffix of ['%2f.', '%2F%2e', '%2f.%2F.', '%2F.%2f%2E?capture=1']) {
        const actual = await query(origin, '/fixture.html' + suffix, method);
        if (actual[0] !== 404 || actual[1] !== '') errors.push([method, suffix, actual]);
      }
      for (const [raw, body] of [['/fixture.html', 'fixture'], ['/folder%2F..%2Ffixture.html', 'fixture'], ['/report..html?capture=1', 'control']]) {
        assert.deepEqual(await query(origin, raw, method), [200, method === 'GET' ? body : '']);
      }
      assert.deepEqual(await query(origin, '/folder%2F.', method), [404, '']);
      assert.deepEqual(await query(origin, '/folder%2F..', method), [404, '']);
    }
    assert.deepEqual(errors, []);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
