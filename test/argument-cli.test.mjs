import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../record.mjs', import.meta.url));
function run(args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.error, undefined);
  return result;
}

for (const [args, diagnostic] of [
  [['--fp=24'], /Unknown option '--fp'/],
  [['--fps'], /Option '--fps <value>' argument missing/],
  [['fixture.html'], /Unexpected argument 'fixture.html'/],
  [['--help=true'], /Option '(?:-h, )?--help' does not take an argument/],
]) {
  test(`CLI reports malformed arguments without a runtime stack (${args.join(' ')})`, () => {
    const result = run(args);
    const [first, second, end] = result.stderr.split('\n');
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(first, /^stillmotion: /);
    assert.match(first, diagnostic);
    assert.equal(second, 'Run stillmotion --help for usage.');
    assert.equal(end, '');
  });
}

test('CLI preserves help and no-argument exit codes', () => {
  for (const [args, status] of [[['-h'], 0], [['--help'], 0], [[], 1]]) {
    const result = run(args);
    assert.equal(result.status, status);
    assert.match(result.stdout, /^Usage: stillmotion --page /);
    assert.equal(result.stderr, '');
  }
});

for (const flag of ['page', 'root', 'chrome', 'out']) {
  test(`CLI rejects an explicitly empty --${flag} path`, () => {
    const result = run(flag === 'page' ? ['--page='] : ['--page', 'missing-fixture.html', `--${flag}=`]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr,
      `stillmotion: --${flag} needs a non-empty path\nRun stillmotion --help for usage.\n`);
  });
}

for (const [flag, args] of [
  ['--page', ['--page', 'first.html', '--page=second.html']],
  ['--out', ['--page=fixture.html', '--out=first.mp4', '--out', 'second.mp4']],
  ['--fps', ['--page=fixture.html', '--fps=24', '--fps=30']],
]) {
  test(`CLI rejects duplicate scalar option ${flag}`, () => {
    const result = run(args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr,
      `stillmotion: ${flag} may only be supplied once\nRun stillmotion --help for usage.\n`);
  });
}
