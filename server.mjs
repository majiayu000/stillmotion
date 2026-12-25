// Minimal static file server used by the exporter. ES modules cannot load from file://,
// so pages are served over http from `root`. Requests that resolve outside `root` are rejected.
import { createServer } from 'node:http';
import { access, open, realpath, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { constants } from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.avif': 'image/avif', '.gif': 'image/gif',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',

  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

function isInside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveDecodedInside(root, urlPath) {
  const file = path.resolve(root, `.${urlPath}`);
  return isInside(root, file) ? file : null;
}

export function resolveInside(root, urlPath) {
  return resolveDecodedInside(root, decodeURIComponent(urlPath));
}

// Resolves to { server, origin } once listening on a random free port
export async function startStaticServer(root) {
  const base = await realpath(root);
  const server = createServer(async (req, res) => {
    let file, directoryPath;
    try {
      const parsed = new URL(req.url, 'http://local');
      // A raw origin-form request beginning with multiple slashes still names
      // a local path. Do not let URL's network-path interpretation drop its
      // first segment. Keep the existing malformed URL validation above.
      const pathname = req.url.startsWith('//')
        ? new URL(`http://local${req.url}`).pathname : parsed.pathname;
      const urlPath = decodeURIComponent(pathname);
      // path.resolve strips trailing separators. Keep the request's directory intent.
      directoryPath = urlPath.endsWith('/') || urlPath.endsWith(path.sep);
      file = resolveDecodedInside(base, urlPath);
    } catch (error) {
      if (!(error instanceof URIError) && error.code !== 'ERR_INVALID_URL') throw error;
      res.writeHead(400).end();
      return;
    }
    if (!file) {
      res.writeHead(403).end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    try {
      // The lexical path check alone cannot constrain a symbolic link.
      // Use the canonical target, retaining the requested asset's MIME type.
      const target = await realpath(file);
      if (!isInside(base, target)) {
        res.writeHead(403).end();
        return;
      }
      if (directoryPath) {
        res.writeHead(404).end();
        return;
      }
      const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
      if (req.method === 'HEAD') {
        const info = await stat(target);
        if (!info.isFile()) {
          res.writeHead(404).end();
          return;
        }
        await access(target, constants.R_OK);
        res.writeHead(200, { 'Content-Type': type, 'Content-Length': info.size }).end();
        return;
      }
      // Stream large assets with backpressure instead of allocating their full
      // contents. Open before committing the response so missing/unreadable
      // assets still receive a 404.
      if (!(await stat(target)).isFile()) {
        res.writeHead(404).end();
        return;
      }
      const handle = await open(target, 'r');
      try {
        res.writeHead(200, { 'Content-Type': type });
        await pipeline(handle.createReadStream(), res);
      } finally {
        await handle.close();
      }
    } catch {
      // A client may disconnect during streaming. Never send another status
      // line after the response has started.
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else res.writeHead(404).end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
