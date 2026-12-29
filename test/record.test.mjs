import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import vm from 'node:vm';
import { loadScripts } from './helpers.mjs';

// Run the CLI body with its imports supplied by the sandbox. No browser,
// encoder, HTTP server or filesystem writes are started by these tests.
const source = readFileSync(new URL('../record.mjs', import.meta.url), 'utf8')
  .replace(/^#!.*\n/, '\n')
  .replace(/^import .*;$/gm, '');

function record(audio, { pageError, updateError, writeFrame, duration = 100, navigationStatus = 200, pageOpenError, pageTarget = 'fixture.html', endInput, metadataError, metadataErrorAt, fps = 30, seconds, width, out, encoderSignal, stagedCleanupError, stagedEntries, stagedFileType = "file", stagedSize = 100, deferredFrameFonts, updatePage, screenshotPage, shadowCapture, inspectStaging, waitForHook, startupFonts = Promise.resolve() } = {}) {
  const state = { writes: [], encoders: [], frames: [], screenshots: 0, progress: [], closed: [], published: [] };
  const document = {
    fonts: { ready: startupFonts },
    getAnimations: () => [],
    querySelectorAll: () => [],
    documentElement: { classList: { add() {} } },
  };
  const sandbox = loadScripts(['capture.js'], { document });
  sandbox.Stillmotion.installCapture({ duration: 100, update: (t) => {
    state.frames.push(t);
    if (updateError) state.onPageError(updateError);
    updatePage?.(sandbox, t);
    if (deferredFrameFonts) document.fonts.ready = deferredFrameFonts.promise;
  }, audio: typeof audio === 'function' ? audio : undefined });
  // Pages can supply properties independently of the helper contract.
  sandbox.capture.duration = duration;
  sandbox.capture.audioWav = audio;
  // Classic-script lexical bindings coexist with properties on the browser window.
  if (shadowCapture) vm.runInContext('const capture = false', sandbox);
  const installedHook = sandbox.capture;
  if (waitForHook) sandbox.capture = undefined;
  let evaluations = 0;
  const events = new EventEmitter();
  // Puppeteer's event emitter allows page crashes without a subscriber.
  events.on('error', () => {});
  state.onPageError = error => events.emit('pageerror', error);
  state.emitPage = (name, error) => events.emit(name, error);
  const page = {
    on: (name, fn) => events.on(name, fn),
    async setViewport(v) { state.viewport = v; },
    async goto() { return { ok: () => navigationStatus >= 200 && navigationStatus < 300, status: () => navigationStatus }; },
    async evaluate(fn, arg) {
      const result = fn(arg);
      if (++evaluations === metadataErrorAt) state.onPageError(metadataError);
      return result;
    },
    async waitForFunction(predicate, options) {
      state.hookTimeout = options.timeout;
      await waitForHook(() => { sandbox.capture = installedHook; }, state);
      if (!predicate()) throw Object.assign(new Error('Timed out'), { name: 'TimeoutError' });
      return { dispose() { state.releasedHookResult = true; } };
    },
    async screenshot() {
      state.screenshots++;
      if (pageError) state.onPageError(pageError);
      return screenshotPage ? screenshotPage(state.screenshots) : Buffer.from('synthetic PNG');
    },
  };
  const stdout = Object.assign(new EventEmitter(), { write: value => state.progress.push(value) });
  state.process = Object.assign(new EventEmitter(), { platform: 'linux', stdout });
  Object.assign(sandbox, {
    AbortController, Buffer, once, path,
    console: { log() {}, error: message => { state.diagnostic = message; } },
    process: Object.assign(state.process, { exit: code => { throw Object.assign(new Error('CLI exit'), { exitCode: code }); } }),
    parseArgs: (options) => parseArgs({ ...options, args: ['--page', 'fixture.html', '--root', '.', '--fps', String(fps), ...(out === undefined ? [] : ['--out', out]), ...(width === undefined ? [] : ['--width', String(width)]), ...(seconds === undefined ? [] : ['--seconds', String(seconds)])] }),
    tmpdir: () => '/tmp',
    mkdtemp: async (prefix) => path.basename(prefix) === '.stillmotion-'
      ? path.join(path.dirname(prefix), '.stillmotion-export-test') : '/tmp/stillmotion-test',
    realpath: async (file) => path.resolve(file) === path.resolve('fixture.html') ? path.resolve(pageTarget) : path.resolve(file),
    open: async (file, mode) => {
      assert.equal(file, path.resolve(pageTarget));
      assert.equal(mode, 'r');
      if (pageOpenError) throw pageOpenError;
      return { close: async () => { state.pageFileClosed = true; } };
    },
    lstat: async (file) => ({ isDirectory: () => false, isFile: () => file !== state.encoders.at(-1)?.args.at(-1) || stagedFileType === "file", size: stagedSize }),
    stat: async (file) => ({
      isDirectory: () => path.resolve(file) === path.resolve('.'),
      isFile: () => file === path.resolve('fixture.html'),
    }),

    readdir: async () => {
      inspectStaging?.();
      return stagedEntries ?? [path.basename(state.encoders.at(-1).args.at(-1))];
    },
    rename: async (from, to) => state.published.push([from, to]),
    writeFile: async (file, bytes) => state.writes.push({ file, bytes }),
    rm: async (dir) => {
      if (path.basename(dir) === '.stillmotion-export-test') {
        if (stagedCleanupError) throw stagedCleanupError;
        state.stagingRemoved = true;
      }
      else state.closed.push('tmp');
    },
    startStaticServer: async () => ({
      origin: 'http://127.0.0.1:1234', server: { close: () => state.closed.push('server') },
    }),
    puppeteer: { launch: async options => {
      state.launchOptions = options;
      return { newPage: async () => page, close: async () => state.closed.push('browser') };
    } },
    spawn(command, args) {
      state.encoders.push({ command, args: Array.from(args) });
      const ff = new EventEmitter();
      ff.exitCode = ff.signalCode = null;
      ff.kill = () => { ff.exitCode = 1; ff.emit('close', 1); };
      ff.stdin = Object.assign(new EventEmitter(), {
        write: () => writeFrame ? writeFrame(ff) : true,
        end: () => endInput ? endInput(ff) : ff.emit('close', encoderSignal ? null : 0, encoderSignal),
        destroy() {},
      });
      return ff;
    },
  });
  return { state, finished: vm.runInContext(`(async () => {\n${source}\n})()`, sandbox) };
}

for (const failure of ['output staging', 'launch', 'mkdtemp']) {
  test(`recorder releases initialized resources if ${failure} fails`, async () => {
    const error = new Error('synthetic startup failure');
    const closed = [];
    const sandbox = {
      path, AbortController,
      process: Object.assign(new EventEmitter(), { platform: 'linux' }),
      parseArgs: () => ({ tokens: [], values: { page: 'fixture.html', root: '.', out: 'out.mp4' } }),
      startStaticServer: async () => ({ server: { close: () => closed.push('server') } }),
      puppeteer: {
        async launch() {
          if (failure === 'output staging') assert.fail('Chrome started before output staging');
          if (failure === 'launch') throw error;
          return { close: async () => closed.push('browser') };
        },
      },
      realpath: async (file) => path.resolve(file),
      open: async () => ({ close: async () => {} }),
      lstat: async () => ({ isDirectory: () => false, isFile: () => true }),
      stat: async (file) => ({
        isDirectory: () => path.resolve(file) === path.resolve('.'),
        isFile: () => file === path.resolve('fixture.html'),
      }),
      tmpdir: () => '/tmp',
      mkdtemp: async prefix => {
        if (path.basename(prefix) === '.stillmotion-' && failure !== 'output staging') return '/staged';
        throw error;
      },
      rm: async dir => { assert.equal(dir, '/staged'); closed.push('staging'); },
    };
    const finished = vm.runInNewContext(`(async () => {\n${source}\n})()`, sandbox);
    await assert.rejects(finished, (actual) => actual === error);
    assert.deepEqual(closed, failure === 'output staging' ? ['server'] :
      failure === 'launch' ? ['server', 'staging'] : ['browser', 'server', 'staging']);
  });
}

test('recorder never publishes over the regular file behind its HTML entry alias', async () => {
  for (const out of [undefined, 'source']) {
    const { state, finished } = record(undefined, { out, pageTarget: out ?? 'out.mp4' });
    await assert.rejects(finished, { exitCode: 1 });
    assert.equal(state.diagnostic, 'stillmotion: --out must not replace the recording page');
    assert.equal(state.launchOptions, undefined);
    assert.deepEqual(state.published, []);
  }
  const separate = record(undefined, { out: 'out.mp4', pageTarget: 'inputs/out.mp4' });
  await separate.finished;
  assert.equal(separate.state.published.length, 1);
});

test('recorder diagnoses unreadable entry pages before starting Chrome', async () => {
  for (const code of ['EACCES', 'EPERM']) {
    const { state, finished } = record(undefined, {
      pageOpenError: Object.assign(new Error('denied'), { code }),
      navigationStatus: 404,
    });
    await assert.rejects(finished, { exitCode: 1 });
    assert.equal(state.diagnostic, 'stillmotion: --page must name a readable file');
    assert.equal(state.launchOptions, undefined);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.published, []);
  }
});

test('recorder reports a failed main-document response before inspecting the page contract', async () => {
  for (const navigationStatus of [403, 404]) {
    const { state, finished } = record(undefined, { navigationStatus });
    await assert.rejects(finished, { message: `Could not load recording page: HTTP ${navigationStatus}` });
    assert.equal(state.pageFileClosed, true);
    assert.equal(state.screenshots, 0);
    assert.equal(state.encoders.length, 0);
    assert.deepEqual(state.published, []);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  }
});

test('a scene can finish initializing its capture hook after document load', async () => {
  const { state, finished } = record(undefined, {
    waitForHook: async install => { await new Promise(resolve => setImmediate(resolve)); install(); },
  });
  await finished;
  assert.equal(state.releasedHookResult, true);
  assert.deepEqual(state.frames, [0, 1000 / 30, 2000 / 30]);
  assert.equal(state.published.length, 1);
});

test('an absent capture hook times out without encoding or publishing', async () => {
  const { state, finished } = record(undefined, { waitForHook() {} });
  await assert.rejects(finished, /did not call Stillmotion\.installCapture\(\) within 30 seconds/);
  assert.equal(state.hookTimeout, 30_000);
  assert.equal(state.encoders.length, 0);
  assert.deepEqual(state.published, []);
});

test('startup fonts cannot postpone the missing capture hook timeout', async () => {
  const fonts = Promise.withResolvers();
  const { state, finished } = record(undefined, { startupFonts: fonts.promise, waitForHook() {} });
  const rejected = assert.rejects(finished, /did not call Stillmotion\.installCapture\(\) within 30 seconds/);
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.hookTimeout, 30_000);
    await rejected;
    assert.equal(state.encoders.length, 0);
    assert.deepEqual(state.published, []);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  } finally {
    fonts.resolve();
    await rejected;
  }
});

for (const [label, duration, diagnostic] of [
  ['invalid duration', 0, /capture\.duration must be a positive finite number/],
  ['unsafe frame count', 1e20, /frame count exceeds the safe integer range/],
]) {
  test(`recorder reports ${label} without waiting for startup fonts`, async () => {
    let fontWaits = 0;
    const startupFonts = { then() { fontWaits++; throw new Error('unexpected startup font wait'); } };
    const { state, finished } = record(undefined, { duration, startupFonts });
    await assert.rejects(finished, diagnostic);
    assert.equal(fontWaits, 0);
    assert.equal(state.screenshots, 0);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.published, []);
  });
}

test('a ready hook still waits for startup fonts before encoding', async () => {
  const fonts = Promise.withResolvers();
  const { state, finished } = record(undefined, {
    startupFonts: fonts.promise, waitForHook(install) { install(); },
  });
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.releasedHookResult, true);
    assert.equal(state.encoders.length, 0);
    assert.equal(state.screenshots, 0);
  } finally {
    fonts.resolve();
    await finished;
  }
  assert.equal(state.screenshots, 3);
  assert.equal(state.published.length, 1);
});

test('a startup page error ends the hook wait without hiding the cause', async () => {
  const error = new Error('scene initialization failed');
  const { state, finished } = record(undefined, { waitForHook: (_install, state) => {
    state.onPageError(error);
    return new Promise(() => {});
  } });
  await assert.rejects(finished, actual => actual === error);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  assert.deepEqual(state.published, []);
});

test('a closed progress pipe does not interrupt the file export', async () => {
  const { state, finished } = record(undefined, { duration: 2500, fps: 1 });
  let writes = 0;
  state.process.stdout.write = () => {
    writes++;
    state.process.stdout.emit('error', Object.assign(new Error('reader closed'), { code: 'EPIPE' }));
    return false;
  };
  await finished;
  assert.equal(writes, 1);
  assert.equal(state.screenshots, 3);
  assert.equal(state.published.length, 1);
  assert.equal(state.stagingRemoved, true);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('a non-pipe progress error remains a recording failure', async () => {
  const failure = Object.assign(new Error('log volume full'), { code: 'ENOSPC' });
  const { state, finished } = record();
  state.process.stdout.write = () => {
    state.process.stdout.emit('error', failure);
    return false;
  };
  await assert.rejects(finished, error => error === failure);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('a broken encoder input still fails the recording', async () => {
  const failure = Object.assign(new Error('encoder closed'), { code: 'EPIPE' });
  const { state, finished } = record(undefined, {
    writeFrame(ff) { ff.stdin.emit('error', failure); return false; },
  });
  await assert.rejects(finished, error => error === failure);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('recorder exports frames without a soundtrack when audio is omitted', async () => {
  const { state, finished } = record();
  await finished;
  assert.equal(state.writes.length, 0);
  assert.equal(state.encoders.length, 1);
  const { command, args } = state.encoders[0];
  assert.equal(command, 'ffmpeg');
  assert.deepEqual(args.filter((arg, i) => args[i - 1] === '-i'), ['-']);
  assert.deepEqual(args.filter((arg, i) => args[i - 1] === '-map'), ['0:v:0']);
  assert.ok(!args.includes('-c:a'));
  assert.ok(!args.includes('-b:a'));
  assert.deepEqual(state.frames, [0, 1000 / 30, 2000 / 30]);
  assert.equal(state.screenshots, 3);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('recorder encodes and signals a consistent limited-range BT.709 color matrix', async () => {
  const { state, finished } = record();
  await finished;
  const { args } = state.encoders[0];
  assert.equal(args[args.indexOf('-vf') + 1], 'scale=out_color_matrix=bt709:out_range=tv');
  assert.equal(args[args.indexOf('-colorspace') + 1], 'bt709');
  assert.equal(args[args.indexOf('-color_range') + 1], 'tv');
});

test('recorder uses the window hook when a page declares its own capture binding', async () => {
  const bytes = Buffer.from('synthetic WAV');
  const { state, finished } = record(() => bytes.toString('base64'), { shadowCapture: true });
  await finished;
  assert.deepEqual(state.frames, [0, 1000 / 30, 2000 / 30]);
  assert.deepEqual(state.writes, [{ file: '/tmp/stillmotion-test/audio.wav', bytes }]);
  assert.equal(state.published.length, 1);
});

test('recorder still renders and muxes a supplied soundtrack', async () => {
  const bytes = Buffer.from('synthetic WAV');
  let calls = 0;
  const { state, finished } = record(async () => { calls++; return bytes.toString('base64'); });
  await finished;
  assert.equal(calls, 1);
  assert.deepEqual(state.writes, [{ file: '/tmp/stillmotion-test/audio.wav', bytes }]);
  const { args } = state.encoders[0];
  assert.deepEqual(args.filter((arg, i) => args[i - 1] === '-i'), ['-', '/tmp/stillmotion-test/audio.wav']);
  assert.deepEqual(args.filter((arg, i) => args[i - 1] === '-map'), ['0:v:0', '1:a:0']);
  assert.equal(args[args.indexOf('-c:a') + 1], 'aac');
  assert.equal(args[args.indexOf('-b:a') + 1], '192k');
  assert.equal(args[args.indexOf('-t') + 1], '0.1');
  assert.equal(state.screenshots, 3);
});

for (const asynchronous of [false, true]) {
  test(`recorder propagates ${asynchronous ? 'rejected' : 'thrown'} audio errors`, async () => {
    const error = new Error('synthetic audio failure');
    const audio = asynchronous ? async () => { throw error; } : () => { throw error; };
    const { state, finished } = record(audio);
    await assert.rejects(finished, (actual) => actual === error);
    assert.equal(state.writes.length, 0);
    assert.equal(state.encoders.length, 0);
    assert.equal(state.screenshots, 0);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  });
}

test('recorder does not treat a malformed audio callback as an omitted soundtrack', async () => {
  const { state, finished } = record('invalid callback');
  await assert.rejects(finished, /audioWav is not a function/);
  assert.equal(state.encoders.length, 0);
});

test('recorder publishes only completed encodes without page errors', async () => {
  const out = path.resolve('out.mp4');
  const pageError = new Error('frame exception');
  const failed = record(undefined, { pageError });
  await assert.rejects(failed.finished, error => error === pageError);
  assert.notEqual(failed.state.encoders[0].args.at(-1), out);
  assert.deepEqual(failed.state.published, []);
  assert.equal(failed.state.stagingRemoved, true);
  const good = record();
  await good.finished;
  const target = good.state.encoders[0].args.at(-1);
  assert.equal(path.dirname(path.dirname(target)), path.dirname(out));
  assert.deepEqual(good.state.published, [[target, out]]);
  assert.equal(good.state.stagingRemoved, true);
});

for (const phase of ['update', 'screenshot']) {
  test(`recorder stops on the first page error during ${phase}`, async () => {
    const error = new Error('synthetic page error');
    let writes = 0;
    const { state, finished } = record(undefined, {
      [phase === 'update' ? 'updateError' : 'pageError']: error,
      writeFrame() { writes++; return true; },
    });
    await assert.rejects(finished, actual => actual === error);
    assert.deepEqual(state.frames, [0]);
    assert.equal(state.screenshots, phase === 'update' ? 0 : 1);
    assert.equal(writes, 0);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  });
}

for (const mode of ['exit', 'pipe error']) {
  test(`recorder stops waiting for drain on an encoder ${mode}`, async () => {
    const { state, finished } = record(undefined, {
      writeFrame(ff) {
        queueMicrotask(() => {
          if (mode === 'exit') {
            ff.exitCode = 17;
            ff.emit('close', 17);
          } else {
            ff.stdin.emit('error', new Error('synthetic broken pipe'));
          }
        });
        return false;
      },
    });
    // A blocked write must settle without a drain event.
    const deadline = new Promise((_, reject) => setImmediate(() => reject(new Error('stuck waiting for drain'))));
    await assert.rejects(Promise.race([finished, deadline]),
      mode === 'exit' ? /ffmpeg exited with code 17/ : /synthetic broken pipe/);
    assert.equal(state.screenshots, 1);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  });
}


for (const phase of ['frame preparation', 'screenshot']) {
  test(`recorder interrupts pending ${phase} when the encoder fails`, async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const pipeError = new Error('synthetic closed input');
    let encoder;
    // Complete one frame, then hold exactly the next browser operation open.
    const { state, finished } = record(undefined, {
      writeFrame(ff) { encoder = ff; return true; },
      updatePage(win, t) {
        if (phase === 'frame preparation' && t > 0) {
          win.document.fonts.ready = release.promise;
          entered.resolve();
        }
      },
      screenshotPage(count) {
        if (phase === 'screenshot' && count === 2) {
          entered.resolve();
          return release.promise;
        }
        return Buffer.from('synthetic PNG');
      },
    });
    await entered.promise;
    if (phase === 'frame preparation') {
      encoder.exitCode = 17;
      encoder.emit('close', 17);
    } else {
      encoder.stdin.emit('error', pipeError);
    }
    try {
      // No timeout tuning: a failed encoder must be observed in this turn,
      // without settling the font or screenshot promise first.
      const nextTurn = new Promise((_, reject) =>
        setImmediate(() => reject(new Error('still waiting for the browser'))));
      await assert.rejects(Promise.race([finished, nextTurn]),
        phase === 'frame preparation' ? /ffmpeg exited with code 17/ : error => error === pipeError);
      assert.deepEqual(state.published, []);
      assert.equal(state.stagingRemoved, true);
      assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
    } finally {
      release.resolve(Buffer.from('synthetic PNG'));
      await finished.catch(() => {});
    }
  });
}

test('recorder resumes after a normal drain and publishes once', async () => {
  const { state, finished } = record(undefined, {
    writeFrame(ff) {
      queueMicrotask(() => ff.stdin.emit('drain'));
      return false;
    },
  });
  await finished;
  assert.equal(state.screenshots, 3);
  assert.equal(state.published.length, 1);
});


test('recorder rejects invalid capture duration before audio, frames or encoding', async () => {
  for (const duration of [0, -100, NaN, Infinity, '100']) {
    const { state, finished } = record(() => assert.fail('audio should not render'), { duration });
    await assert.rejects(finished, /capture.duration must be a positive finite number of milliseconds/);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.frames, []);
    assert.deepEqual(state.published, []);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  }
});

test('recorder sends the initial frame for a positive sub-half-frame capture', async () => {
  const { state, finished } = record(undefined, { duration: 10 });
  await finished;
  assert.deepEqual(state.frames, [0]);
  assert.equal(state.screenshots, 1);
  const { args } = state.encoders[0];
  assert.equal(args[args.indexOf('-t') + 1], '0.01');
});

for (const [fps, expected] of [[29.97, [0, 30, 60]], [30, [0, 30, 60]], [0.5, [0, 1, 2]]]) {
  test(`recorder reports progress at crossed timeline seconds at ${fps} fps`, async () => {
    const duration = fps < 1 ? 6200 : 2200;
    const { state, finished } = record(undefined, { duration, fps });
    await finished;
    const frames = Math.round(duration * fps / 1000);
    assert.deepEqual(state.progress.map(line => /^\r(\d+)\/(\d+) frames, \d+s elapsed$/.exec(line)?.slice(1)),
      expected.map(frame => [String(frame), String(frames)]));
    assert.deepEqual(state.frames, Array.from({ length: frames }, (_, f) => f * 1000 / fps));
    assert.equal(state.published.length, 1);
  });
}

test('recorder rejects an unrepresentable frame count before audio or encoding', async () => {
  for (const [duration, fps] of [[1e20, 30], [1e308, 1e308]]) {
    const { state, finished } = record(() => assert.fail('audio should not render'), { duration, fps });
    await assert.rejects(finished, /frame count exceeds the safe integer range/);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.frames, []);
    assert.deepEqual(state.published, []);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  }
});

test('recorder accepts a short prefix of a long authored timeline', async () => {
  const { state, finished } = record(undefined, { duration: 1e20, seconds: 0.05, fps: 30 });
  await finished;
  assert.deepEqual(state.frames, [0, 1000 / 30]);
  assert.equal(state.published.length, 1);
});

test('recorder derives an even height compatible with the MP4 encoder', async () => {
  for (const [width, height] of [[1920, 1080], [320, 180], [250, 140], [2, 2]]) {
    const { state, finished } = record(undefined, { width });
    await finished;
    assert.equal(state.viewport.width, width);
    assert.equal(state.viewport.height, height);
  }
});

test('frame planning preserves half-frame boundaries in both input units', async () => {
  for (const [duration, seconds, fps, expected] of [
    [10000, 3.2532532532532534, 29.97, 98],
    [10000, 3.253253253253253, 29.97, 97],
    [10000, 2.4512, 78.125, 192],
    [10000, 2.4511999999999996, 78.125, 191],
    [2451.2, undefined, 78.125, 192],
    [2451.1999999999994, undefined, 78.125, 191],
  ]) {
    const { state, finished } = record(undefined, { duration, seconds, fps });
    await finished;
    assert.equal(state.screenshots, expected);
    assert.equal(state.frames.at(-1), (expected - 1) * 1000 / fps);
  }
});

test('encoder cutoff does not round a selected final frame out of the movie', async () => {
  for (const [seconds, fps, count, expected] of [
    [0.0833334, 30, 3, '0.083334'],
    [0.0833332, 30, 2, '0.083334'], // A longer encoder cutoff cannot add a screenshot.
    [1 / 60, 90, 2, '0.016667'],
    [0.000123, 30, 1, '0.000123'], // Do not extend a boundary already on a microsecond.
  ]) {
    const { state, finished } = record(undefined, { seconds, duration: 1000, fps });
    await finished;
    assert.equal(state.screenshots, count);
    const { args } = state.encoders[0];
    assert.equal(args[args.indexOf('-t') + 1], expected);
  }
});

test('recorder keeps the first frame for durations below ffmpeg time resolution', async () => {
  for (const [options, expected] of [
    [{ duration: 0.0001 }, '1us'],
    [{ duration: 100, seconds: 1e-7 }, '1us'],
    [{ duration: 0.001 }, '0.000001'],
    [{ duration: 0.01 }, '0.00001'],
  ]) {
    const { state, finished } = record(undefined, options);
    await finished;
    assert.deepEqual(state.frames, [0]);
    const { args } = state.encoders[0];
    assert.equal(args[args.indexOf('-t') + 1], expected);
    assert.equal(state.published.length, 1);
  }
});


test('suffixless output defaults to MP4 without changing named formats', async () => {
  for (const [out, expected] of [['clip', ['-f', 'mp4']], ['clip.mp4', []], ['clip.mkv', []]]) {
    const {state, finished} = record(undefined, {out});
    await finished;
    const args = state.encoders[0].args;
    assert.deepEqual(args.slice(args.indexOf('+faststart') + 1, -1), expected);
    assert.equal(path.basename(state.published[0][1]), out);
  }
});

test('a page error during soundtrack rendering stops before writing audio or encoding', async () => {
  const audioError = new Error('soundtrack page error');
  const { state, finished } = record(async () => {
    state.onPageError(audioError);
    return Buffer.from('synthetic WAV').toString('base64');
  });
  await assert.rejects(finished, (actual) => actual === audioError);
  assert.equal(state.writes.length, 0);
  assert.equal(state.encoders.length, 0);
  assert.equal(state.screenshots, 0);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('recorder explains a signal exit after sending the final frame', async () => {
  const { state, finished } = record(undefined, { encoderSignal: 'SIGTERM' });
  await assert.rejects(finished, /ffmpeg terminated by signal SIGTERM/);
  assert.equal(state.screenshots, 3);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
});

test('recorder attempts workspace cleanup when staging cleanup fails', async () => {
  const error = new Error('synthetic staging cleanup failure');
  const { state, finished } = record(undefined, { stagedCleanupError: error });
  await assert.rejects(finished, (actual) => actual === error);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('recorder retains both recording and cleanup failures', async () => {
  const renderError = new Error('synthetic scene update failure');
  const cleanupError = new Error('synthetic staging cleanup failure');
  const { state, finished } = record(undefined, { updateError: renderError, stagedCleanupError: cleanupError });
  await assert.rejects(finished, actual => {
    assert.equal(actual.name, 'AggregateError');
    assert.equal(actual.cause, renderError);
    assert.deepEqual(Array.from(actual.errors), [renderError, cleanupError]);
    return true;
  });
  assert.deepEqual(state.frames, [0]);
  assert.equal(state.screenshots, 0);
  assert.deepEqual(state.published, []);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  assert.equal(state.process.listenerCount('SIGINT'), 0);
});

test('cancelled recorder still reports a cleanup failure', async () => {
  const cleanupError = new Error('synthetic staging cleanup failure');
  const { state, finished } = record(undefined, {
    stagedCleanupError: cleanupError,
    inspectStaging() { state.process.emit('SIGINT'); },
  });
  await assert.rejects(finished, actual => actual === cleanupError);
  assert.equal(state.process.exitCode, 130);
  assert.equal(state.process.listenerCount('SIGINT'), 0);
  assert.deepEqual(state.published, []);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

for (const asynchronous of [false, true]) {
  test(`recorder skips unnecessary frame work after a ${asynchronous ? 'scheduled' : 'synchronous'} pipe error`, async () => {
    const error = new Error('synthetic pipe failure with no backpressure');
    let writes = 0;
    const { state, finished } = record(undefined, {
      writeFrame(ff) {
        writes++;
        const fail = () => ff.stdin.emit('error', error);
        if (asynchronous) queueMicrotask(fail);
        else fail();
        return true;
      },
    });
    await assert.rejects(finished, actual => actual === error);
    assert.equal(writes, 1);
    assert.equal(state.screenshots, 1);
    assert.deepEqual(state.frames, asynchronous ? [0, 1000 / 30] : [0]);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
  });
}

for (const metadataErrorAt of [2, 3, 4]) {
  for (const withAudio of [false, true]) {
    test(`a page error at capture metadata evaluation ${metadataErrorAt} stops early (audio=${withAudio})`, async () => {
      const metadataError = new Error('synthetic capture metadata page error');
      let audioCalls = 0;
      const audio = withAudio ? () => {
        audioCalls++;
        return Buffer.from('synthetic WAV').toString('base64');
      } : undefined;
      const { state, finished } = record(audio, { metadataErrorAt, metadataError });
      await assert.rejects(finished, (actual) => actual === metadataError);
      assert.equal(audioCalls, 0);
      assert.deepEqual(state.writes, []);
      assert.deepEqual(state.encoders, []);
      assert.deepEqual(state.frames, []);
      assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
    });
  }
}

test('recorder waits for fonts loaded by a frame update before screenshot', async () => {
  const fonts = Promise.withResolvers();
  const { state, finished } = record(undefined, { duration: 10, deferredFrameFonts: fonts });
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.deepEqual(state.frames, [0]);
    assert.equal(state.screenshots, 0, 'font loading started by renderAt must settle before screenshot');
  } finally {
    fonts.resolve();
    await finished;
  }
  assert.equal(state.screenshots, 1);
});

test('recorder waits for fonts introduced in nested same-origin frames', async () => {
  const fonts = Promise.withResolvers();
  const { state, finished } = record(undefined, { duration: 10, updatePage(win) {
    // An inaccessible sibling must neither abort recording nor hide later frames.
    win.length = 2;
    win[0] = { get document() { throw new DOMException('Blocked', 'SecurityError'); } };
    win[1] = { document: { fonts: { ready: Promise.resolve() } }, length: 1,
      0: { document: { fonts: { ready: fonts.promise } }, length: 0 } };
  } });
  await new Promise(resolve => setImmediate(resolve));
  try {
    assert.deepEqual(state.frames, [0]);
    assert.equal(state.screenshots, 0, 'nested frame fonts must settle before screenshot');
  } finally {
    fonts.resolve();
    await finished;
  }
  assert.equal(state.screenshots, 1);
});

for (const stagedEntries of [[], ['segment.bin'], ['out.mp4', 'segment.bin']]) {
  test(`recorder refuses incomplete single-file publication: ${JSON.stringify(stagedEntries)}`, async () => {
    const { state, finished } = record(undefined, { stagedEntries });
    await assert.rejects(finished, /Encoder did not produce a single output file/);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  });
}

for (const stagedFileType of ['directory', 'symlink', 'fifo']) {
  test(`recorder rejects a staged ${stagedFileType} rather than publishing it`, async () => {
    const { state, finished } = record(undefined, { stagedFileType });
    await assert.rejects(finished, /Encoder did not produce a single output file/);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
  });
}

test('recorder rejects an empty staged file even when the encoder succeeds', async () => {
  const { state, finished } = record(undefined, { stagedSize: 0 });
  await assert.rejects(finished, /Encoder produced an empty recording/);
  assert.equal(state.encoders.length, 1);
  assert.equal(state.screenshots, 3);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('recorder publishes a regular nonempty staged file', async () => {
  const { state, finished } = record(undefined, { stagedSize: 1 });
  await finished;
  assert.equal(state.published.length, 1);
});

const pendingPhases = ['soundtrack', 'frame preparation', 'screenshot', 'encoder drain', 'encoder exit'];
for (const [phase, event] of pendingPhases.flatMap(phase => ['pageerror', 'error'].map(event => [phase, event]))) {
  test(`Puppeteer ${event} interrupts pending ${phase} without publishing`, async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const block = () => {
      entered.resolve();
      return release.promise;
    };
    const failure = new Error(event === 'error' ? 'synthetic renderer crash' : 'synthetic uncaught page exception');
    const { state, finished } = record(phase === 'soundtrack' ? block : undefined, {
      updatePage(win) {
        if (phase === 'frame preparation') win.document.fonts.ready = block();
      },
      screenshotPage: phase === 'screenshot' ? block : undefined,
      endInput: phase === 'encoder exit' ? ff => {
        entered.resolve();
        release.promise.then(() => ff.emit('close', 0));
      } : undefined,
      writeFrame(ff) {
        if (phase !== 'encoder drain') return true;
        entered.resolve();
        release.promise.then(() => ff.stdin.emit('drain'));
        return false;
      },
    });
    await entered.promise;
    state.emitPage(event, failure);
    try {
      const deadline = new Promise((_, reject) =>
        setImmediate(() => reject(new Error('still waiting for ' + phase))));
      await assert.rejects(Promise.race([finished, deadline]), error => error === failure);
      assert.deepEqual(state.published, []);
      assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
      if (phase === 'soundtrack') assert.deepEqual(state.encoders, []);
      else assert.equal(state.stagingRemoved, true);
    } finally {
      release.resolve(phase === 'soundtrack' ? '' : Buffer.from('synthetic PNG'));
      await finished.catch(() => {});
    }
  });
}

test('a renderer crash reported at encoder completion prevents publication', async () => {
  const failure = new Error('synthetic renderer crash');
  const { state, finished } = record(undefined, {
    endInput(ff) {
      state.emitPage('error', failure);
      ff.emit('close', 0);
    },
  });
  await assert.rejects(finished, error => error === failure);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
  assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
});

test('a JavaScript dialog interrupts a blocked frame without replacing the recording', async () => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { state, finished } = record(undefined, {
    screenshotPage() {
      entered.resolve();
      return release.promise;
    },
  });
  await entered.promise;
  state.emitPage('dialog', { type: () => 'alert' });
  try {
    const deadline = new Promise((_, reject) =>
      setImmediate(() => reject(new Error('still waiting for the dialog'))));
    await assert.rejects(Promise.race([finished, deadline]), /Cannot record a page with an open JavaScript alert dialog/);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  } finally {
    release.resolve(Buffer.from('synthetic PNG'));
    await finished.catch(() => {});
  }
});

for (const phase of ['soundtrack', 'screenshot', 'encoder exit']) {
  test(`Ctrl+C during ${phase} unwinds the export and preserves the destination`, async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const block = () => { entered.resolve(); return release.promise; };
    const { state, finished } = record(phase === 'soundtrack' ? block : undefined, {
      screenshotPage: phase === 'screenshot' ? block : undefined,
      endInput: phase === 'encoder exit' ? ff => block().then(() => ff.emit('close', 0)) : undefined,
    });
    await entered.promise;
    try {
      state.process.emit('SIGINT');
      await Promise.race([finished, new Promise((_, reject) =>
        setImmediate(() => reject(new Error('interrupted export is still blocked'))))]);
      // Puppeteer's default SIGINT handler calls process.exit(130) before cleanup.
      assert.equal(state.launchOptions.handleSIGINT, false);
      assert.equal(state.launchOptions.signal.aborted, true);
      assert.equal(state.process.exitCode, 130);
      assert.equal(state.process.listenerCount('SIGINT'), 0);
      assert.deepEqual(state.published, []);
      assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
      if (phase === 'soundtrack') assert.deepEqual(state.encoders, []);
      else assert.equal(state.stagingRemoved, true);
    } finally {
      release.resolve(phase === 'soundtrack' ? '' : Buffer.from('synthetic PNG'));
      await finished.catch(() => {});
    }
  });
}

test('Ctrl+C after encoding and before publication leaves the destination intact', async () => {
  const { state, finished } = record(undefined, {
    inspectStaging() { state.process.emit('SIGINT'); },
  });
  await finished;
  assert.equal(state.process.exitCode, 130);
  assert.deepEqual(state.published, []);
  assert.equal(state.stagingRemoved, true);
});

for (const [name, code] of [['SIGTERM', 143], ['SIGHUP', 129]]) {
  test(name + ' stops a pending encoder after the last screenshot', async () => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const { state, finished } = record(undefined, {
      endInput(ff) { entered.resolve(); release.promise.then(() => ff.emit('close', 0)); },
    });
    await entered.promise;
    try {
      state.process.emit(name);
      await Promise.race([finished, new Promise((_, reject) =>
        setImmediate(() => reject(new Error(name + ' did not stop the encoder wait'))))]);
      assert.equal(state.launchOptions['handle' + name], false);
      assert.equal(state.process.exitCode, code);
      assert.deepEqual(state.published, []);
      assert.equal(state.stagingRemoved, true);
      assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) assert.equal(state.process.listenerCount(signal), 0);
    } finally {
      release.resolve();
      await finished.catch(() => {});
    }
  });

  test(name + ' before rename preserves the existing recording', async () => {
    const { state, finished } = record(undefined, {
      inspectStaging() { state.process.emit(name); },
    });
    await finished;
    assert.deepEqual(state.published, []);
    assert.equal(state.process.exitCode, code);
    assert.equal(state.stagingRemoved, true);
  });
}

test('raw-pixel output names cannot publish compressed H.264 packets', async () => {
  for (const out of ['clip.yuv', 'clip.RGB']) {
    const { state, finished } = record(undefined, { out });
    await assert.rejects(finished, { exitCode: 1 });
    assert.match(state.diagnostic, /raw-pixel filename for H\.264 video/);
    assert.equal(state.launchOptions, undefined);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.published, []);
  }
  for (const out of ['clip.mp4', 'clip.mkv']) {
    const { state, finished } = record(undefined, { out });
    await finished;
    assert.equal(state.published.length, 1);
  }
});

test('audio-only output aliases cannot publish a video recording', async () => {
  for (const out of ['clip.M4A', 'clip.m4b', 'clip.mka', 'clip.isma', 'clip.wma', 'clip.ra']) {
    const { state, finished } = record(undefined, { out });
    await assert.rejects(finished, { exitCode: 1 });
    assert.match(state.diagnostic, /audio-only filename/);
    assert.equal(state.launchOptions, undefined);
    assert.deepEqual(state.encoders, []);
    assert.deepEqual(state.published, []);
  }
  for (const out of ['clip.m4v', 'clip.ismv', 'clip.mkv', 'clip.mp4']) {
    const { state, finished } = record(undefined, { out });
    await finished;
    assert.equal(state.published.length, 1);
  }
});

test('cancelling an export releases resources when the encoder ignores SIGTERM', async () => {
  const requested = Promise.withResolvers();
  const signals = [];
  let encoder;
  const { state, finished } = record(undefined, {
    writeFrame(ff) {
      encoder = ff;
      ff.kill = (signal = 'SIGTERM') => {
        signals.push(signal);
        if (signal === 'SIGKILL') {
          ff.signalCode = signal;
          ff.emit('close', null, signal);
        }
        requested.resolve();
        return true;
      };
      state.process.emit('SIGINT');
      return false;
    },
  });
  try {
    await requested.promise;
    assert.deepEqual(signals, ['SIGKILL']);
    await finished;
    assert.equal(state.process.exitCode, 130);
    assert.deepEqual(state.published, []);
    assert.equal(state.stagingRemoved, true);
    assert.deepEqual(state.closed, ['browser', 'server', 'tmp']);
  } finally {
    if (encoder && encoder.signalCode === null) {
      encoder.signalCode = 'SIGKILL';
      encoder.emit('close', null, 'SIGKILL');
    }
    await finished;
  }
});
