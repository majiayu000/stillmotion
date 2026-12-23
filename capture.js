// Frame-exact capture support. With ?capture=1 in the URL the page should drive itself from a virtual clock,
// and the exporter calls window.capture.renderAt(t) before taking each screenshot.
// CSS animations/transitions are paused and seeked relative to the moment they first appeared;
// SMIL animations are seeked with setCurrentTime.
// Loaded as a classic script; attaches itself to window.Stillmotion.
(() => {
  const isCapture = new URLSearchParams(location.search).has('capture');
  function createSeek() {
    const born = new WeakMap();

    return (svg, t) => {
      for (const a of document.getAnimations()) {
        if (!born.has(a)) born.set(a, t);
        a.pause();
        a.currentTime = t - born.get(a);
      }
      if (svg) {
        svg.pauseAnimations();
        svg.setCurrentTime(t / 1000);
      }
    };
  }

  // duration: total length in ms; update(t): advance the page's own state to virtual time t (ms);
  // svg: optional root <svg> with SMIL animations; audio(): resolves to a base64 WAV of the whole timeline
  function installCapture({ duration, update, svg, audio }) {
    if (typeof update !== 'function') throw new TypeError('capture.update must be a function');
    if (audio !== undefined && typeof audio !== 'function') throw new TypeError('capture.audio must be a function when provided');
    if (!Number.isFinite(duration) || duration <= 0) throw new TypeError('capture.duration must be a positive finite number of milliseconds');


    const seek = createSeek();
    document.documentElement.classList.add('capture');
    window.capture = {
      duration,
      renderAt(t) {
        if (!Number.isFinite(t)) throw new TypeError('renderAt time must be a finite number');
        const ready = update(t);
        // Keep synchronous draws synchronous, but let the recorder await async work.
        const then = ready?.then;
        if (typeof then === 'function') {
          // Assimilate the method we already read, retaining its original receiver.
          return Promise.resolve({ then: (resolve, reject) => Reflect.apply(then, ready, [resolve, reject]) })
            .then(() => seek(svg, t));
        }
        seek(svg, t);
      },
      audioWav: audio,
    };
  }

  window.Stillmotion = Object.assign(window.Stillmotion || {}, { isCapture, installCapture });
})();
