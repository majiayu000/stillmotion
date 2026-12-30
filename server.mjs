// Minimal static file server used by the exporter. ES modules cannot load from file://,
// so pages are served over http from `root`. Requests that resolve outside `root` are rejected.
import { once } from 'node:events';
import { createServer } from 'node:http';
import { access, open, realpath, stat } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { constants } from 'node:fs';
import path from 'node:path';

const MIME = {
  '.html': 'text/html', '.htm': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.txt': 'text/plain',
  '.xml': 'application/xml', '.xhtml': 'application/xhtml+xml', '.xht': 'application/xhtml+xml',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.avif': 'image/avif', '.gif': 'image/gif', '.svgz': 'image/svg+xml',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.flac': 'audio/flac',

  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm', '.gltf': 'model/gltf+json',
  '.geojson': 'application/geo+json', '.vtt': 'text/vtt',
};

function isInside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveDecodedInside(root, urlPath) {
  const file = path.resolve(root, `.${urlPath}`);
  return isInside(root, file) ? file : null;
}

// undefined: serve the whole file; null: a valid range selects no bytes.
function singleByteRange(value, size) {
  if (!value || !size) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return;
  // Only convert offsets to Number after bounding them by the file size.
  if (!match[1]) {
    const count = BigInt(match[2]);
    if (count === 0n) return null;
    return { start: count >= size ? 0 : size - Number(count), end: size - 1 };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : undefined;
  if (end !== undefined && end < start) return;
  if (start >= size) return null;
  return { start: Number(start), end: end === undefined || end >= size ? size - 1 : Number(end) };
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
      const local = 'http://local';
      let target = req.url;
      if (target.startsWith('//')) {
        // Origin-form starts with a path, even after repeated slashes. A valid
        // path segment (e.g. "My%20slides" or "v1.2") need not be a valid host.
        const first = target.replace(/^\/+/, '').split(/[/?#]/, 1)[0];
        // Retain the existing URL validation for non-path spellings such as "//[broken".
        if (!/^[a-z\d._~!$&'()*+,;=:@%-]*$/i.test(first)) new URL(target, local);
        target = local + target;
      }
      const pathname = new URL(target, local).pathname;
      const urlPath = decodeURIComponent(pathname);
      // A decoded separator may expose a final dot component that URL
      // parsing has not normalized. Preserve the request's directory intent
      // before path.resolve discards the separator or final dot components.
      directoryPath = ['/', path.sep].some((separator) =>
        urlPath.endsWith(separator) || urlPath.endsWith(separator + '.') || urlPath.endsWith(separator + '..'));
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
      const ext = path.extname(file).toLowerCase();
      // SVGZ is a gzip-encoded SVG representation. Its length and byte ranges
      // still describe the stored bytes; the HTTP client performs decoding.
      const assetHeaders = {
        'Accept-Ranges': 'bytes', 'Content-Type': MIME[ext] ?? 'application/octet-stream',
        ...(ext === '.svgz' && { 'Content-Encoding': 'gzip' }),
      };
      const info = await stat(target);
      if (!info.isFile()) {
        res.writeHead(404).end();
        return;
      }
      // With no entity tags, only '*' matches an existing representation.
      // Evaluate If-Match first, and both conditions before Range (RFC 9110).
      const ifMatch = req.headers['if-match'];
      const condition = ifMatch !== undefined && ifMatch !== '*' ? 412
        : req.headers['if-none-match'] === '*' ? 304 : undefined;
      if (condition || req.method === 'HEAD') {
        // Missing or unreadable assets retain their ordinary error status.
        await access(target, constants.R_OK);
        if (condition) res.writeHead(condition).end();
        else res.writeHead(200, { ...assetHeaders, 'Content-Length': info.size }).end();
        return;
      }
      // Stream large assets with backpressure. Open before committing the
      // response so missing/unreadable assets still receive a 404.
      const handle = await open(target, 'r');
      try {
        // Describe the same bytes that loaders receive, even if the file grows
        // while being served. A short read must not complete a truncated body.
        const { size } = await handle.stat();
        // No validators are emitted, so an If-Range condition cannot match.
        const range = req.headers['if-range'] === undefined ? singleByteRange(req.headers.range, size) : undefined;
        if (range === null) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
          return;
        }
        const { start, end } = range ?? { start: 0, end: size - 1 };
        const length = end - start + 1;
        res.writeHead(range ? 206 : 200, {
          ...assetHeaders, 'Content-Length': length,
          ...(range && { 'Content-Range': `bytes ${start}-${end}/${size}` }),
        });
        if (length === 0) {
          res.end();
        } else {
          const stream = handle.createReadStream({ start, end });
          stream.once('end', () => {
            if (stream.bytesRead !== length) res.destroy();
          });
          await pipeline(stream, res);
        }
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
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}
