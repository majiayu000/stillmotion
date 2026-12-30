import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request, Server } from 'node:http';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveInside, startStaticServer } from '../server.mjs';

test('resolveInside keeps paths inside root', () => {
  assert.equal(resolveInside('/srv/site', '/a/b.html'), path.resolve('/srv/site/a/b.html'));
  assert.equal(resolveInside('/srv/site', '/../etc/passwd'), null);
  assert.equal(resolveInside('/srv/site', '/%2e%2e/etc/passwd'), null);
  // A sibling directory sharing the root's prefix must not count as inside
  assert.equal(resolveInside('/srv/site', '/../site-secrets/key'), null);
});

test('static server rejects a failed bind', { timeout: 5000 }, async (t) => {
  const occupied = createServer();
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  t.after(() => new Promise((resolve) => occupied.close(resolve)));

  // Force the normal ephemeral-port request to collide with a real listener.
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (_port, ...args) {
    return listen.call(this, occupied.address().port, ...args);
  });
  await assert.rejects(startStaticServer(tmpdir()), { code: 'EADDRINUSE' });
});

// Raw request so the client does not normalise "../" before sending
function get(origin, rawPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = request(`${origin}${rawPath}`, { method }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body, ...(method === 'HEAD' ? { length: res.headers['content-length'] } : {}), ...(!['GET', 'HEAD'].includes(method) ? { allow: res.headers.allow } : {}) }));
    });
    req.path = rawPath;
    req.setTimeout(2000, () => req.destroy(new Error('HTTP request timed out')));
    req.on('error', reject);
    req.end();
  });
}

test('static server serves files, 404s missing ones and refuses traversal', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-test-'));
  await mkdir(path.join(dir, 'site'));
  await writeFile(path.join(dir, 'site', 'index.html'), '<p>hi</p>');
  await writeFile(path.join(dir, 'secret.txt'), 'nope');
  const { server, origin } = await startStaticServer(path.join(dir, 'site'));
  try {
    const ok = await get(origin, '/index.html');
    assert.equal(ok.status, 200);
    assert.equal(ok.type, 'text/html');
    assert.equal(ok.body, '<p>hi</p>');
    assert.equal((await get(origin, '/missing.js')).status, 404);
    assert.equal((await get(origin, '/..%2fsecret.txt')).status, 403);
  } finally {
    server.close();
  }
});

test('static server recognizes uppercase module suffixes and common asset extensions', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-mime-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    for (const [file, type] of [
      ['scene.MJS', 'text/javascript'],
      ['scene.GLTF', 'model/gltf+json'],
      ['atlas.XML', 'application/xml'],
      ['credits.TXT', 'text/plain'],
      ['..draft.html', 'text/html'],
      ['photo.JPEG', 'image/jpeg'],
      ['graphic.webp', 'image/webp'],
      ['portrait.AVIF', 'image/avif'],
      ['animation.gif', 'image/gif'],
      ['font.woff', 'font/woff'],
      ['unknown.asset', 'application/octet-stream'],
    ]) {
      await writeFile(path.join(dir, file), 'fixture');
      assert.deepEqual(await get(origin, '/' + file), { status: 200, type, body: 'fixture' }, file);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server labels video and soundtrack assets for recording pages', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-mime-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    for (const [file, type] of [
      ['background.MP4', 'video/mp4'],
      ['overlay.webm', 'video/webm'],
      ['soundtrack.WAV', 'audio/wav'],
      ['music.MP3', 'audio/mpeg'],
      ['narration.m4a', 'audio/mp4'],
      ['master.FLAC', 'audio/flac'],
      ['unknown.asset', 'application/octet-stream'],
    ]) {
      await writeFile(path.join(dir, file), 'fixture');
      assert.deepEqual(await get(origin, '/' + file), { status: 200, type, body: 'fixture' }, file);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server labels TrueType and OpenType fonts for recording pages', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-font-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    for (const [file, type] of [
      ['heading.TTF', 'font/ttf'],
      ['body.otf', 'font/otf'],
      ['existing.WOFF2', 'font/woff2'],
      ['unrecognized.asset', 'application/octet-stream'],
    ]) {
      await writeFile(path.join(dir, file), 'fixture');
      assert.deepEqual(await get(origin, '/' + file), { status: 200, type, body: 'fixture' }, file);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server treats .htm recording pages as HTML documents', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-html-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    const body = '<!doctype html><title>Animation</title>';
    for (const file of ['scene.htm', 'SCENE.HTM', 'control.html']) {
      await writeFile(path.join(dir, file), body);
      assert.deepEqual(await get(origin, '/' + file + '?capture=1'), {
        status: 200, type: 'text/html', body,
      }, file);
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server sends XHTML pages as XML documents, including for HEAD', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-xhtml-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    const body = '<html xmlns="http://www.w3.org/1999/xhtml"><body>Scene</body></html>';
    for (const file of ['panel.xhtml', 'PANEL.XHT']) {
      await writeFile(path.join(dir, file), body);
      const url = '/' + file + '?capture=1';
      assert.deepEqual(await get(origin, url), { status: 200, type: 'application/xhtml+xml', body });
      assert.deepEqual(await get(origin, url, 'HEAD'), {
        status: 200, type: 'application/xhtml+xml', body: '', length: String(Buffer.byteLength(body)),
      });
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('malformed asset URLs return 400 without stopping the server', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-url-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    await writeFile(path.join(dir, '100% café.html'), '<p>fixture</p>');
    for (const rawPath of ['/100%.html', '/bad%G0.png', '/incomplete%E2%82.svg', '/invalid%FF.js', '//[broken']) {
      assert.equal((await get(origin, rawPath)).status, 400, rawPath);
      assert.deepEqual(await get(origin, '/100%25%20caf%C3%A9.html?capture=1&unused=%'), {
        status: 200, type: 'text/html', body: '<p>fixture</p>',
      });
    }
    assert.equal((await get(origin, '/missing.js')).status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server checks the resolved target of symlinked assets', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-links-'));
  const root = path.join(dir, 'site');
  await mkdir(root);
  await mkdir(path.join(dir, 'site-other'));
  await writeFile(path.join(root, 'inside.txt'), 'inside');
  await writeFile(path.join(dir, 'site-other', 'outside.txt'), 'outside synthetic');
  await symlink('inside.txt', path.join(root, 'inside.html'));
  await symlink('../site-other/outside.txt', path.join(root, 'outside.html'));
  await symlink('../site-other', path.join(root, 'outside-dir'), 'dir');
  await symlink('missing.txt', path.join(root, 'broken.html'));
  await symlink(root, path.join(dir, 'alias'), 'dir');
  const { server, origin } = await startStaticServer(path.join(dir, 'alias'));
  try {
    assert.deepEqual(await get(origin, '/inside.html'), { status: 200, type: 'text/html', body: 'inside' });
    assert.equal((await get(origin, '/outside.html')).status, 403);
    assert.equal((await get(origin, '/outside-dir/outside.txt')).status, 403);
    assert.equal((await get(origin, '/broken.html')).status, 404);
    assert.equal((await get(origin, '/inside.txt')).status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('HEAD describes a regular asset without sending its body', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-head-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    const body = 'héllo 🌍';
    await writeFile(path.join(dir, 'scene.html'), body);
    await mkdir(path.join(dir, 'folder.html'));
    await symlink('scene.html', path.join(dir, 'alias.svg'));
    await writeFile(path.join(dir, 'empty.txt'), '');
    assert.deepEqual(await get(origin, '/scene.html', 'HEAD'), {
      status: 200, type: 'text/html', body: '', length: String(Buffer.byteLength(body)),
    });
    assert.deepEqual(await get(origin, '/alias.svg', 'HEAD'), {
      status: 200, type: 'image/svg+xml', body: '', length: String(Buffer.byteLength(body)),
    });
    assert.deepEqual(await get(origin, '/empty.txt', 'HEAD'), {
      status: 200, type: 'text/plain', body: '', length: '0',
    });
    for (const missing of ['/missing.html', '/folder.html']) {
      assert.equal((await get(origin, missing, 'HEAD')).status, 404);
    }
    assert.deepEqual(await get(origin, '/scene.html'), { status: 200, type: 'text/html', body });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server rejects unsupported methods without returning asset content', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-methods-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    const body = '<p>fixture</p>';
    await writeFile(path.join(dir, 'scene.html'), body);
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
      assert.deepEqual(await get(origin, '/scene.html', method), {
        status: 405, type: undefined, body: '', allow: 'GET, HEAD',
      }, method);
    }
    assert.deepEqual(await get(origin, '/scene.html'), { status: 200, type: 'text/html', body });
    assert.deepEqual(await get(origin, '/scene.html', 'HEAD'), {
      status: 200, type: 'text/html', body: '', length: String(Buffer.byteLength(body)),
    });
    assert.equal((await get(origin, '/missing.html')).status, 404);
    assert.equal((await get(origin, '/bad%G0.html')).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('GET serves a large regular asset without buffering the entire file', async () => {
  const fs = await import('node:fs/promises');
  const { syncBuiltinESMExports } = await import('node:module');
  const { createHash } = await import('node:crypto');
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-stream-'));
  const asset = path.join(dir, 'large.bin');
  const fixture = Buffer.alloc(4 * 1024 * 1024 + 19, 0x71);
  const expected = createHash('sha256').update(fixture).digest('hex');
  await writeFile(asset, fixture);
  await mkdir(path.join(dir, 'folder.bin'));
  const fsDefault = fs.default;
  const readFile = fsDefault.readFile;
  let bufferedBytes = 0;
  fsDefault.readFile = async (...args) => {
    const result = await readFile(...args);
    if (path.basename(String(args[0])) === 'large.bin') bufferedBytes += result.length;
    return result;
  };
  syncBuiltinESMExports();
  const { server, origin } = await startStaticServer(dir);
  try {
    const actual = await new Promise((resolve, reject) => {
      const req = request(origin + '/large.bin', (res) => {
        const hash = createHash('sha256');
        res.on('data', (chunk) => hash.update(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, digest: hash.digest('hex') }));
      });
      req.on('error', reject);
      req.end();
    });
    assert.deepEqual(actual, { status: 200, digest: expected });
    assert.equal((await get(origin, '/folder.bin')).status, 404);
    assert.equal((await get(origin, '/missing.bin')).status, 404);
    assert.equal(bufferedBytes, 0, 'whole-file read bytes');
  } finally {
    fsDefault.readFile = readFile;
    syncBuiltinESMExports();
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static asset requests preserve trailing directory separators', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-asset-suffix-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    await writeFile(path.join(dir, 'fixture.html'), '<p>fixture</p>');
    await mkdir(path.join(dir, 'folder'));
    for (const method of ['GET', 'HEAD']) {
      for (const suffix of ['/', '/.', '%2F', '%2f?capture=1']) {
        const result = await get(origin, '/fixture.html' + suffix, method);
        assert.equal(result.status, 404, method + ' ' + suffix);
        assert.equal(result.body, '');
      }
      assert.equal((await get(origin, '/folder/', method)).status, 404);
      assert.equal((await get(origin, '/fixture.html?capture=1', method)).status, 200);
      assert.equal((await get(origin, '/missing.html/', method)).status, 404);
    }
    assert.equal((await get(origin, '/fixture.html/', 'POST')).status, 405);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('static server preserves repeated leading slashes in origin-form HTTP paths', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-leading-slashes-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    await mkdir(path.join(dir, 'folder'));
    await writeFile(path.join(dir, 'folder', 'scene.html'), 'nested');
    await writeFile(path.join(dir, 'scene.html'), 'root');
    for (const raw of ['//folder/scene.html', '///folder/scene.html?capture=1']) {
      assert.deepEqual(await get(origin, raw), { status: 200, type: 'text/html', body: 'nested' }, raw);
      assert.deepEqual(await get(origin, raw, 'HEAD'), {
        status: 200, type: 'text/html', body: '', length: '6',
      }, raw);
    }
    assert.deepEqual(await get(origin, '/scene.html'), { status: 200, type: 'text/html', body: 'root' });
    assert.equal((await get(origin, '//folder/missing.html')).status, 404);
    assert.equal((await get(origin, '//[broken')).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('repeated slash origin paths can start with a filesystem name that is not a host', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-asset-names-'));
  const { server, origin } = await startStaticServer(dir);
  try {
    for (const folder of ['My slides', '100% ready', 'v1.2']) {
      await mkdir(path.join(dir, folder));
      await writeFile(path.join(dir, folder, 'slide.html'), 'scene');
      const name = encodeURIComponent(folder);
      for (const prefix of ['/', '//', '///']) {
        const raw = prefix + name + '/slide.html?capture=1';
        assert.deepEqual(await get(origin, raw), { status: 200, type: 'text/html', body: 'scene' }, raw);
        assert.deepEqual(await get(origin, raw, 'HEAD'), {
          status: 200, type: 'text/html', body: '', length: '5',
        }, raw);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('map scenes get a JSON module media type for GeoJSON routes', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-geojson-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const body = JSON.stringify({ type: 'LineString', coordinates: [[0, 0], [1, 1]] });
  await writeFile(path.join(dir, 'route.GEOJSON'), body);
  const { server, origin } = await startStaticServer(dir);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.deepEqual(await get(origin, '/route.GEOJSON'), { status: 200, type: 'application/geo+json', body });
  assert.deepEqual(await get(origin, '/route.GEOJSON', 'HEAD'), {
    status: 200, type: 'application/geo+json', body: '', length: String(Buffer.byteLength(body)),
  });
});

test('the recording server labels WebVTT caption tracks', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'stillmotion-captions-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const body = 'WEBVTT\n\n00:00.000 --> 00:01.000\nScene one\n';
  await writeFile(path.join(dir, 'captions.VTT'), body);
  const { server, origin } = await startStaticServer(dir);
  t.after(() => new Promise(resolve => server.close(resolve)));
  assert.deepEqual(await get(origin, '/captions.VTT'), { status: 200, type: 'text/vtt', body });
  assert.deepEqual(await get(origin, '/captions.VTT', 'HEAD'), {
    status: 200, type: 'text/vtt', body: '', length: String(Buffer.byteLength(body)),
  });
});
