// Frame-exact capture support. With ?capture=1 in the URL the page should drive itself from a virtual clock,
// and the exporter calls window.capture.renderAt(t) before taking each screenshot.
// Time-based CSS animations/transitions are paused and seeked at their authored playback rates;
// SMIL animations are seeked with setCurrentTime.
// Loaded as a classic script; attaches itself to window.Stillmotion.
(() => {
  const isCapture = new URLSearchParams(location.search).has('capture');
  // Reinstalling capture starts a fresh clock even if the previous hook paused it.
  const recorderPaused = new WeakSet();
  function createSeek() {
    const clocks = new WeakMap();
    let lastSeek = new Set();
    let hasPausedAnimations = false;
    let hasPausedSvg = false;

    let roots = [];
    let scrollTypes = [];
    function* animations(existingOnly) {
      if (!existingOnly) {
        // Each shadow root and frame document has its own animation list.
        // Rebuild after updates: new roots can appear on existing elements.
        roots = [{ root: document, Scroll: window.ScrollTimeline }];
        for (const { root, Scroll } of roots) {
          for (const element of root.querySelectorAll('*')) {
            // Snapshot the DOM getters once per visited element. Most elements
            // are neither hosts nor embedded documents.
            const shadow = element.shadowRoot;
            if (shadow) roots.push({ root: shadow, Scroll });
            const name = element.localName;
            if (name === 'iframe' || name === 'object' || name === 'embed') {
              // Embedded documents may be unavailable or inaccessible. Only
              // <embed> needs getSVGDocument(); it has no contentDocument attribute.
              const child = name === 'embed' ? element.getSVGDocument?.() : element.contentDocument;
              if (child) roots.push({ root: child, Scroll: child.defaultView?.ScrollTimeline });
            }
          }
        }
        scrollTypes = [...new Set(roots.map(({ Scroll }) => Scroll).filter(Scroll => typeof Scroll === 'function'))];
      }
      for (const { root } of roots) {
        const defaultTimeline = (root.ownerDocument ?? root).timeline;
        for (const animation of root.getAnimations()) {
          // Scroll and view timelines use layout progress, not milliseconds.
          // Their constructors can belong to any accessible frame, independently of the animation's target.
          const timeline = animation.timeline;
          if (timeline && timeline !== defaultTimeline &&
              (scrollTypes.some(Scroll => timeline instanceof Scroll) || timeline.duration?.unit === 'percent')) continue;
          yield animation;
        }
      }
    }

    function changedByPlay(a, written, end, rate, pose) {
      if (a.playState !== 'running') return false;
      // A pending play without a start time still reports its held position.
      // A changed value here can be an authored seek followed by play().
      if (a.pending && a.startTime === null) return true;
      // Once the timeline starts, do not adopt elapsed wall time. Only the
      // known automatic rewind at a finite playback boundary is meaningful.
      if (!Number.isFinite(end)) return false;
      return rate < 0 ? written === 0 && pose === end : written === end && pose === 0;
    }

    function seekAnimations(t, existingOnly = false, atInstall = false) {
      // cancel() makes an animation idle and removes it from getAnimations().
      // Observe the previous pass before discovering new animations, so replay
      // after an observed cancellation starts a new virtual clock.
      for (const a of lastSeek) {
        if (a.playState === 'idle') {
          clocks.delete(a);
          recorderPaused.delete(a);
        }
      }
      if (!existingOnly) lastSeek = new Set();
      for (const a of animations(existingOnly)) {
        let clock = clocks.get(a);
        const rate = a.playbackRate ?? 1;
        if (!clock && existingOnly) continue;
        // An animation paused by the page may be a manually scrubbed pose.
        // Leave its time alone until the page starts it, including during update().
        if (!clock && a.playState === 'paused' && !recorderPaused.has(a)) {
          clock = { held: true };
          clocks.set(a, clock);
        }
        if (clock?.held && a.playState === 'paused') {
          if (!existingOnly) lastSeek.add(a);
          continue;
        }
        const end = a.effect?.getComputedTiming().endTime;
        if (clock?.held) {
          clock = { frame: t, position: a.currentTime ?? 0, rate };
          clocks.set(a, clock);
        } else if (!clock) {
          // A finite animation playing backwards starts at its effect end.
          // An infinite effect has no end to rewind to. When already running
          // backwards, advance from its playhead instead of pinning it at zero.
          // A newly created animation may already have been finished in update().
          // Keep its finite endpoint; installation still starts a fresh clock.
          const finishedInFrame = !atInstall && a.playState === 'finished' &&
            Number.isFinite(end) && Number.isFinite(a.currentTime) &&
            (rate < 0 ? a.currentTime <= 0 : rate > 0 && a.currentTime >= end);
          const usePlayhead = rate === 0 || (rate < 0 && end === Infinity);
          // A pending play with no start time exposes a held position rather
          // than elapsed wall time. Keep an explicit seek on a new animation.
          const pendingPose = !atInstall && a.playState === 'running' && a.pending && a.startTime === null &&
            (Number.isFinite(end) || (end === Infinity && rate > 0)) &&
            // reverse() may already hold the opposite endpoint while playbackRate still exposes the old direction.
            Number.isFinite(a.currentTime) && (rate > 0 ? a.currentTime <= end : rate < 0 && a.currentTime >= 0);
          const position = finishedInFrame || pendingPose ? a.currentTime
            : usePlayhead && (!recorderPaused.has(a) || a.playState === 'running') ? (a.currentTime ?? 0)
            : rate < 0 && Number.isFinite(end) ? end : 0;
          clock = { frame: t, position, rate };
          clocks.set(a, clock);
        } else {
          // Observe the playhead once before deciding whether an authored
          // update changed it. The post-write browser readback below is still
          // separate: pausing/seeking can settle pending timing changes.
          const pose = !existingOnly || clock.rate === 0 ? a.currentTime : undefined;
          if (!existingOnly && Number.isFinite(pose) && pose !== clock.written &&
              (a.playState === 'paused' || a.playState === 'finished' || changedByPlay(a, clock.written, end, rate, pose))) {
            // Keep the page's scrub, finish(), or play() rewind as the new origin.
            clock.frame = t;
            clock.position = pose;
            // Clamp an authored seek using the direction active at its new origin.
            clock.rate = rate;
          } else if (clock.heldEnd !== undefined && end > clock.heldEnd) {
            // Extending a finished effect cannot spend virtual time that passed
            // while it was held at its old end. An authored seek above wins.
            clock.position = clock.heldEnd;
            clock.frame = t;
          } else if (clock.rate === 0) {
            // The virtual clock didn't advance, but the page may have scrubbed it.
            // Use that pose as the anchor if playback resumes on this frame.
            clock.position = pose ?? clock.position;
          }
        }
        const elapsedPosition = clock.position + (t - clock.frame) * clock.rate;
        // A finished timeline holds at its playback boundary. Reversing later
        // must start there, not outside the effect after a long virtual frame.
        const position = clock.rate < 0 ? Math.max(0, elapsedPosition)
          : clock.rate > 0 && Number.isFinite(end) ? Math.min(end, elapsedPosition) : elapsedPosition;
        // Avoid repeating the pause operation when the animation is already paused.
        // Authored updates can resume it, so inspect its current state on each seek.
        if (a.playState !== 'paused') {
          a.pause();
          recorderPaused.add(a);
        }
        a.currentTime = position;
        clock.written = a.currentTime; // Compare browser readback, not an unrounded double.
        // Completing a pending pause by setting currentTime can commit a pending
        // playback rate from reverse() or updatePlaybackRate(). Anchor it now.
        const settledRate = a.playbackRate ?? 1;
        if (clock.rate !== settledRate) Object.assign(clock, { frame: t, position, rate: settledRate });
        clock.heldEnd = clock.rate > 0 && Number.isFinite(end) && position === end ? end : undefined;
        if (!existingOnly) lastSeek.add(a);
        hasPausedAnimations = true;
      }
    }

    return {
      beforeUpdate(svg, t) {
        // Retargeted CSS transitions must start at this frame's interpolated
        // value, not the value frozen for the previous screenshot.
        if (hasPausedAnimations) seekAnimations(t, true);
        // Authored drawing can sample the already-paused SMIL geometry.
        if (svg && hasPausedSvg) svg.setCurrentTime(t / 1000);
      },
      duringUpdate(t) {
        // Async drawing may start finite CSS animations before its first await.
        // Freeze them now, then discover any later arrivals when work settles.
        seekAnimations(t);
      },
      afterUpdate(svg, t, atInstall = false) {
        seekAnimations(t, false, atInstall);
        if (svg) {
          svg.pauseAnimations();
          svg.setCurrentTime(t / 1000);
          hasPausedSvg = true;
        }
      },
    };
  }

  // duration: total length in ms; update(t): advance the page's own state to virtual time t (ms);
  // svg: optional root <svg> with SMIL animations; audio(): resolves to a base64 WAV of the whole timeline
  function installCapture({ duration, update, svg, audio }) {
    if (typeof update !== 'function') throw new TypeError('capture.update must be a function');
    if (audio !== undefined && typeof audio !== 'function') throw new TypeError('capture.audio must be a function when provided');
    if (!Number.isFinite(duration) || duration <= 0) throw new TypeError('capture.duration must be a positive finite number of milliseconds');

    // Validate the supplied clock before adding capture styles or freezing animations.
    if (svg != null && (typeof svg.pauseAnimations !== 'function' || typeof svg.setCurrentTime !== 'function')) {
      throw new TypeError('capture.svg must provide pauseAnimations() and setCurrentTime()');
    }
    const seek = createSeek();
    // Audio preparation and page loading can outlast a finite animation.
    // Freeze those already present now, before they disappear from getAnimations().
    if (isCapture) {
      document.documentElement.classList.add('capture');
      seek.afterUpdate(svg, 0, true);
    }
    window.capture = {
      duration,
      renderAt(t) {
        if (!Number.isFinite(t)) throw new TypeError('renderAt time must be a finite number');
        seek.beforeUpdate(svg, t);
        const ready = update(t);
        // Keep synchronous draws synchronous, but let the recorder await async work.
        const then = ready?.then;
        if (typeof then === 'function') {
          seek.duringUpdate(t);
          // Assimilate the method we already read, retaining its original receiver.
          return Promise.resolve({ then: (resolve, reject) => Reflect.apply(then, ready, [resolve, reject]) })
            .then(() => seek.afterUpdate(svg, t));
        }
        seek.afterUpdate(svg, t);
      },
      audioWav: audio,
    };
  }

  window.Stillmotion = Object.assign(window.Stillmotion || {}, { isCapture, installCapture });
})();
