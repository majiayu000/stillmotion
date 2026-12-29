import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const readJson = (name) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), 'utf8'));

// These packages declare simple >= floors; do not guess if either switches to a different range.
function minimumVersion(range) {
  const match = /^>=(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(range);
  assert.ok(match, `Expected a simple Node minimum, received ${range}`);
  return match.slice(1).map((part) => Number(part ?? 0));
}

test('declared Node minimum covers the locked recorder dependency', () => {
  const manifest = readJson('package.json');
  const lock = readJson('package-lock.json');
  const declared = manifest.engines.node;
  const required = lock.packages['node_modules/puppeteer-core'].engines.node;
  const floor = minimumVersion(required);
  const comparison = minimumVersion(declared)
    .reduce((result, part, index) => result || part - floor[index], 0);
  assert.ok(comparison >= 0, `Node ${declared} permits versions below puppeteer-core's ${required}`);
  assert.equal(lock.packages[''].engines.node, declared, 'Keep root lockfile engines in sync');
});

test('npm packs the quick-start scene and every script it loads', () => {
  const root = new URL('../', import.meta.url);
  const [{ files }] = JSON.parse(execSync('npm pack --offline --ignore-scripts --dry-run --json', {
    cwd: root, encoding: 'utf8',
  }));
  const packed = new Set(files.map(file => file.path));
  const demo = 'examples/basic/index.html';
  assert.ok(packed.has(demo), `Missing from npm package: ${demo}`);
  const html = readFileSync(new URL(demo, root), 'utf8');
  for (const [, src] of html.matchAll(/<script\s+src="([^"]+)"/g)) {
    const asset = path.posix.join(path.posix.dirname(demo), src);
    assert.ok(packed.has(asset), `Demo dependency missing from npm package: ${asset}`);
  }
  // Classic script URLs on a project-root page resolve from that page, not through npm.
  const readme = readFileSync(new URL('README.md', root), 'utf8');
  const contract = readme.split('## Page contract')[1].split('```html')[1].split('```')[0];
  const scripts = Array.from(contract.matchAll(/<script\s+src="([^"]+)"/g), ([, src]) =>
    new URL(src, 'http://fixture/index.html').pathname.slice(1));
  assert.equal(scripts.length, 3);
  const installed = new Set([...packed].map(name => 'node_modules/stillmotion/' + name));
  for (const script of scripts) assert.ok(installed.has(script), `Unresolvable documented script: ${script}`);
});
