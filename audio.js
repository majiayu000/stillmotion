// Synthesized audio helpers: a cue list + a voice table → live playback (LivePlayer) or an offline-rendered WAV.
// cue:   { t: seconds from the track start, kind: voice name, dur?: length of a sustained sound, ...voice params }
// voice: (ctx, out, at, cue) => void — starts making sound at absolute context time `at`
// Loaded as a classic script; attaches itself to window.Stillmotion.audio.
(() => {
  function env(g, at, attack, peak, decay) {
    if (peak === 0) {
      g.gain.setValueAtTime(0, at);
      return;
    }
    // At or below the exponential floor, fade to silence linearly instead
    // of turning the requested attack and decay into a dip and a swell.
    const quiet = peak > 0 && peak <= 0.0001;
    g.gain.setValueAtTime(quiet ? 0 : 0.0001, at);
    g.gain.linearRampToValueAtTime(peak, at + attack);
    if (quiet) g.gain.linearRampToValueAtTime(0, at + attack + decay);
    else g.gain.exponentialRampToValueAtTime(0.0001, at + attack + decay);
  }

  function osc(ctx, out, type, f, at, stop) {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = f;
    o.connect(out);
    o.start(at);
    o.stop(stop);
    return o;
  }

  // 2-second looping white noise from a seeded generator, so renders are reproducible
  const buffers = new WeakMap();
  function noise(ctx, out, at, stop) {
    if (!buffers.has(ctx)) {
      const n = ctx.sampleRate * 2, buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
      let s = 12345;
      for (let i = 0; i < n; i++) {
        s = (s * 16807) % 2147483647;
        d[i] = (s / 2147483647) * 2 - 1;
      }
      buffers.set(ctx, buf);
    }
    const src = ctx.createBufferSource();
    src.buffer = buffers.get(ctx);
    src.loop = true;
    src.connect(out);
    src.start(at);
    src.stop(stop);
    return src;
  }

  function resolveCues(cues, voices) {
    const list = Object(cues);
    const iterator = list[Symbol.iterator];
    let source;
    if (iterator != null) {
      if (typeof iterator !== 'function') throw new TypeError('Cues must be an iterable or an array-like list');
      source = { [Symbol.iterator]: () => Reflect.apply(iterator, list, []) };
    } else {
      if (typeof cues === 'function' || !('length' in list)) throw new TypeError('Cues must be an iterable or an array-like list');
      // Array.from silently drops every cue for NaN or negative lengths and
      // truncates fractional ones. Read an array-like getter exactly once.
      const length = +list.length;
      if (!Number.isSafeInteger(length) || length < 0) throw new TypeError('Cue list length must be a non-negative integer');
      source = { length };
    }
    return Array.from(source, (value, index) => {
      const c = iterator == null ? list[index] : value;
      // Sparse lists and missing items otherwise throw a generic property-read
      // error without identifying the cue that needs correction.
      if (c == null) throw new TypeError(`Cue ${index + 1}: cue is missing`);
      // Schedule with the values validated at this yield. Later iterator steps
      // or voice callbacks can change the source cue before its turn.
      const start = c.t;
      if (!Number.isFinite(start)) throw new TypeError(`Cue ${index + 1}: t must be a finite number`);
      const duration = c.dur;
      if (duration != null && !Number.isFinite(duration)) throw new TypeError(`Cue ${index + 1}: dur must be a finite number`);
      const kind = c.kind;
      // Object methods aren't fallback voices. A table may explicitly register
      // one of those names; ordinary inherited voice names remain supported.
      const voice = Object.hasOwn(Object.prototype, kind) && !Object.hasOwn(voices, kind)
        ? undefined : voices[kind];
      if (!voice) throw new Error(`Unknown voice "${kind}"`);
      if (typeof voice !== 'function') throw new TypeError(`Voice "${kind}" must be a function`);
      return { cue: c, voice, kind, start, duration };
    });
  }

  // Schedule cues starting `from` seconds into the track. Sustained cues that already began are trimmed.
  function schedule(out, base, cues, voices, from = 0) {
    if (!Number.isFinite(base)) throw new TypeError("Schedule base must be a finite number");
    if (!Number.isFinite(from)) throw new TypeError("Schedule from must be a finite number");
    scheduleResolved(out, base, resolveCues(cues, voices), voices, from);
  }

  function sustainedCue(cue, kind, start, duration) {
    const entries = [];
    // Preserve the scheduling fields resolved during preflight, including inherited ones.
    const fields = { t: start, kind, dur: duration };
    for (const key of Reflect.ownKeys(Object(cue))) {
      if (Object.prototype.propertyIsEnumerable.call(cue, key)) {
        entries.push([key, Object.hasOwn(fields, key) ? fields[key] : cue[key]]);
      }
    }
    entries.push(...Object.entries(fields));
    return Object.fromEntries(entries);
  }

  function scheduleResolved(out, base, resolved, voices, from, renderWindow) {
    const ctx = out.context;
    for (const { cue: c, voice, kind, start, duration } of resolved) {
      const delay = start - from;
      const at = base + Math.max(0, delay);
      // An offline voice starting at the exclusive end cannot contribute a sample.
      // Keep an overlapping voice's envelope intact; the render clips its tail.
      if (renderWindow) {
        const { end, lastSample } = renderWindow;
        // Adding a positive offset may round one ULP below the endpoint.
        if (at >= end || (at > lastSample && end - at <= Number.EPSILON * end)) continue;
        // Subtracting the seek offset can lose several ULPs of a short excerpt.
        // Use the track times' precision only after the last output sample: at
        // large offsets a genuine final sample can be within that tolerance.
        if (from > 0 && at > lastSample &&
            end - at <= Number.EPSILON * Math.max(from, start)) continue;
      }
      if (duration != null) {
        // At a decimal end (e.g. 0.1 + 0.2 vs 0.3), a rounding residue
        // must not fire the voice again with a fresh release tail.
        const elapsed = Math.max(0, -delay);
        const dur = duration - elapsed;
        const roundoff = Number.EPSILON * Math.max(Math.abs(from), Math.abs(start), duration);
        if (dur <= 0 || (elapsed > 0 && dur <= roundoff)) continue;
        Reflect.apply(voice, voices, [ctx, out, at, sustainedCue(c, kind, start, dur)]);
      } else {
        // A computed seek time and a decimal cue start may differ by a
        // rounding residue. Treat the onset as current, but skip real past cues.
        const roundoff = Number.EPSILON * Math.max(Math.abs(from), Math.abs(start));
        if (delay >= -roundoff) {
          Reflect.apply(voice, voices, [ctx, out, at, c]);
        }
      }
    }
  }

  function makeMaster(ctx, gain = 0.9) {
    const comp = ctx.createDynamicsCompressor(), g = ctx.createGain();
    g.gain.value = gain;
    g.connect(comp).connect(ctx.destination);
    return g;
  }

  // Live playback: each play() gets a fresh bus; the previous bus fades out and disconnects.
  // Browsers require a user gesture before audio starts, so call toggle() from a click/keypress.
  class LivePlayer {
    #ready = Promise.resolve();
    get ready() { return this.#ready; }
    constructor(voices) {
      this.voices = voices;
      this.ctx = null;
      this.bus = null;
      this.on = false;
    }
    play(cues, from = 0) {
      if (!this.on) return;
      if (!Number.isFinite(from)) throw new TypeError("Schedule from must be a finite number");
      this.#playResolved(resolveCues(cues, this.voices), from);
    }
    #playResolved(resolved, from) {
      const next = this.ctx.createGain();
      scheduleResolved(next, this.ctx.currentTime + 0.02, resolved, this.voices, from);
      next.connect(this.master);
      this.stop();
      this.bus = next;
    }
    stop() {
      if (!this.bus) return;
      const old = this.bus;
      old.gain.setTargetAtTime(0, this.ctx.currentTime, 0.04);
      setTimeout(() => old.disconnect(), 300);
      this.bus = null;
    }
    toggle(cues, from = 0) {
      if (!this.on && !Number.isFinite(from)) throw new TypeError("Schedule from must be a finite number");
      const resolved = this.on ? null : resolveCues(cues, this.voices);
      if (!this.ctx) {
        this.ctx = new AudioContext();
        this.master = makeMaster(this.ctx);
      }
      if (!this.on) {
        // Keep toggle() synchronous, but expose the browser's completion and
        // undo this activation if it fails. An older rejection cannot stop a retry.
        const ready = this.#ready = Promise.resolve(this.ctx.resume());
        ready.catch(() => {
          if (this.#ready !== ready || !this.on) return;
          this.on = false;
          this.bus?.disconnect();
          this.bus = null;
        });
        this.#playResolved(resolved, from);
        this.on = true;
      } else {
        this.on = false;
        this.stop();
      }
      return this.on;
    }
    // Let callers wait for the audio state transition and handle browser errors.
    pause(paused) {
      if (!this.ctx) return Promise.resolve();
      return paused ? this.ctx.suspend() : this.ctx.resume();
    }
  }

  function wavSampleRate(rate) {
    if (!Number.isFinite(rate) || rate <= 0) throw new TypeError('WAV sample rate must be a positive finite number');
    // PCM stores both whole samples/second and bytes/second as uint32.
    const hz = Math.round(rate);
    if (hz < 1 || hz * 4 > 0xffffffff) throw new RangeError('WAV sample rate cannot be represented in a stereo PCM header');
    return hz;
  }

  function checkWavLength(length) {
    // Stereo PCM uses four bytes per frame, plus 36 in the RIFF chunk size.
    if (length > Math.floor((0xffffffff - 36) / 4)) {
      throw new RangeError('WAV frame count exceeds the RIFF size limit');
    }
  }

  // 16-bit stereo PCM WAV, base64-encoded (so it can cross the Puppeteer boundary as a string)
  function encodeWav(buf) {
    const sr = wavSampleRate(buf.sampleRate), n = buf.length;
    checkWavLength(n);
    const data = new DataView(new ArrayBuffer(44 + n * 4));
    const str = (o, s) => [...s].forEach((ch, k) => data.setUint8(o + k, ch.charCodeAt(0)));
    str(0, 'RIFF'); data.setUint32(4, 36 + n * 4, true); str(8, 'WAVEfmt ');
    data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 2, true);
    data.setUint32(24, sr, true); data.setUint32(28, sr * 4, true); data.setUint16(32, 4, true);
    data.setUint16(34, 16, true); str(36, 'data'); data.setUint32(40, n * 4, true);
    const L = buf.getChannelData(0), R = buf.numberOfChannels === 1 ? null : buf.getChannelData(1);
    for (let k = 0; k < n; k++) {
      const left = Math.max(-1, Math.min(1, L[k])) * 0x7fff;
      const right = R === null ? left : Math.max(-1, Math.min(1, R[k])) * 0x7fff;
      // Each little-endian PCM frame is two signed 16-bit samples. Pack
      // their truncated integer bits so one write emits the same four bytes.
      data.setUint32(44 + k * 4, (left & 0xffff) | (right << 16), true);
    }
    const bytes = new Uint8Array(data.buffer);
    // Avoid a second, full-length binary string on browsers with direct encoding.
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    // Each non-final chunk must contain a multiple of three bytes so that
    // independently encoded chunks concatenate without interior padding.
    // Never materialize a full-length binary string on older browsers.
    const chunkSize = 0x7ffe;
    let encoded = '';
    for (let k = 0; k < bytes.length; k += chunkSize) {
      encoded += btoa(String.fromCharCode(...bytes.subarray(k, k + chunkSize)));
    }
    return encoded;
  }

  // tracks: [{ base: start second, cues }] — rendered offline in one pass
  async function renderWavBase64(totalSec, tracks, voices, sampleRate = 44100) {
    if (!Number.isFinite(totalSec) || totalSec <= 0) throw new TypeError('WAV duration must be a positive finite number of seconds');
    const sr = wavSampleRate(sampleRate);
    // Keep partial samples, but don't add a whole sample when the product
    // rounds slightly above a boundary (e.g. 0.07 * 44100).
    const nearest = Math.round(sr * totalSec);
    const length = nearest / sr < totalSec ? nearest + 1 : nearest;
    checkWavLength(length);
    if (!Array.isArray(tracks)) throw new TypeError('Tracks must be an array');
    const resolvedTracks = [];
    // Array#map skips holes. Validate each original slot before allocating the context.
    for (let index = 0, count = tracks.length; index < count; index++) {
      const track = tracks[index];
      if (track == null) throw new TypeError(`Track ${index + 1}: track is missing`);
      const { base, cues } = track;
      if (!Number.isFinite(base)) throw new TypeError(`Track ${index + 1}: base must be a finite number`);
      resolvedTracks.push([base, resolveCues(cues, voices)]);
    }
    const oc = new OfflineAudioContext(2, length, sr);
    const master = makeMaster(oc);
    // If the track started before this render, resume it at timeline zero.
    // Passing the negative base to Web Audio would produce invalid start times.
    const renderWindow = { end: totalSec, lastSample: (length - 1) / sr };
    resolvedTracks.forEach(([base, resolved]) =>
      scheduleResolved(master, Math.max(0, base), resolved, voices, Math.max(0, -base), renderWindow));
    return encodeWav(await oc.startRendering());
  }

  window.Stillmotion = Object.assign(window.Stillmotion || {}, {
    audio: { env, osc, noise, schedule, makeMaster, LivePlayer, encodeWav, renderWavBase64 },
  });
})();
