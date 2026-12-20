export const PRESET_HZ = Object.freeze([432, 528, 639, 741]);
export const RETUNE_CENTS = -31.77;

const MIN_HZ = 20;
const MAX_HZ = 20000;

function assertFrequency(hz) {
  if (!Number.isFinite(hz) || hz < MIN_HZ || hz > MAX_HZ) {
    throw new RangeError(`Frequency must be between ${MIN_HZ} and ${MAX_HZ} Hz`);
  }
}

function assertDuration(seconds, label) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(`${label} must be a non-negative number`);
  }
}

function ramp(param, context, target, seconds) {
  const now = context.currentTime;
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(now);
  } else {
    param.cancelScheduledValues(now);
    param.setValueAtTime(param.value, now);
  }
  param.linearRampToValueAtTime(target, now + seconds);
}

export function createAudioController({
  audioContextFactory = () => {
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!Context) throw new Error("Web Audio API is not available");
    return new Context();
  },
  soundTouchLoader = () => import("./soundtouch-loader.js"),
} = {}) {
  let context;
  let master;
  let disposed = false;
  let sleepTimer;
  let stopTimer;
  let soundTouchRegistered = false;
  const voices = new Set();
  const mediaSources = new WeakMap();
  const trackEffects = new Set();

  function ensureContext() {
    if (disposed) throw new Error("Audio controller has been disposed");
    if (!context) {
      context = audioContextFactory();
      master = context.createGain();
      master.gain.value = 1;
      master.connect(context.destination);
    }
    return context;
  }

  function rememberTrackEffect(restoreEffect) {
    let restored = false;
    const effect = {
      restore() {
        if (restored) return;
        restored = true;
        trackEffects.delete(effect);
        restoreEffect();
      },
    };
    trackEffects.add(effect);
    return effect;
  }

  function getMediaSource(mediaElement, ctx = ensureContext()) {
    if (!mediaElement || typeof mediaElement.playbackRate !== "number") {
      throw new TypeError("An audio element with playbackRate is required");
    }
    let source = mediaSources.get(mediaElement);
    if (!source) {
      source = ctx.createMediaElementSource(mediaElement);
      source.connect(master);
      mediaSources.set(mediaElement, source);
    }
    return source;
  }

  function cleanupVoice(voice) {
    for (const oscillator of voice.oscillators) {
      try {
        oscillator.disconnect();
      } catch {
        // A node may already be disconnected by the browser.
      }
    }
    voice.gain.disconnect();
    voices.delete(voice);
  }

  function makeVoice(hz, binauralOffsetHz, gainValue, startAt, fadeInSec, durationSec, fadeOutSec) {
    assertFrequency(hz);
    if (!Number.isFinite(binauralOffsetHz)) throw new RangeError("Binaural offset must be finite");
    assertFrequency(hz - binauralOffsetHz / 2);
    assertFrequency(hz + binauralOffsetHz / 2);
    assertDuration(fadeInSec, "fadeInSec");
    assertDuration(durationSec, "durationSec");
    assertDuration(fadeOutSec, "fadeOutSec");
    if (!Number.isFinite(gainValue) || gainValue < 0 || gainValue > 1) {
      throw new RangeError("gain must be between 0 and 1");
    }

    const ctx = ensureContext();
    const gain = ctx.createGain();
    const oscillators = [];
    const count = binauralOffsetHz === 0 ? 1 : 2;
    const attackEnd = durationSec > 0
      ? Math.min(startAt + fadeInSec, startAt + durationSec)
      : startAt + fadeInSec;
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(gainValue, attackEnd);
    if (durationSec > 0) {
      const endAt = startAt + durationSec;
      const fadeStart = Math.max(attackEnd, endAt - Math.min(fadeOutSec, durationSec));
      if (fadeStart > attackEnd) gain.gain.setValueAtTime(gainValue, fadeStart);
      gain.gain.linearRampToValueAtTime(0, endAt);
    }
    gain.connect(master);

    for (let index = 0; index < count; index += 1) {
      const oscillator = ctx.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.setValueAtTime(
        count === 1 ? hz : hz + (index === 0 ? -1 : 1) * binauralOffsetHz / 2,
        startAt,
      );
      if (count === 2) {
        const pan = ctx.createStereoPanner();
        pan.pan.setValueAtTime(index === 0 ? -1 : 1, startAt);
        oscillator.connect(pan);
        pan.connect(gain);
      } else {
        oscillator.connect(gain);
      }
      oscillator.start(startAt);
      oscillators.push(oscillator);
    }

    const voice = { gain, oscillators };
    voices.add(voice);
    if (durationSec > 0) {
      const endAt = startAt + durationSec;
      for (const oscillator of oscillators) {
        oscillator.stop(endAt);
        oscillator.addEventListener("ended", () => cleanupVoice(voice), { once: true });
      }
    }
    return voice;
  }

  async function unlock() {
    const ctx = ensureContext();
    if (ctx.state !== "running") await ctx.resume();
  }

  function setMasterGain(value, fadeSec = 0.15) {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new RangeError("master gain must be between 0 and 1");
    }
    assertDuration(fadeSec, "fadeSec");
    const ctx = ensureContext();
    ramp(master.gain, ctx, value, fadeSec);
  }

  async function playTone({
    hz,
    binauralOffsetHz = 0,
    gain = 0.15,
    fadeInSec = 0.25,
    durationSec = 0,
    fadeOutSec = 0.5,
  }) {
    await unlock();
    if (stopTimer) clearTimeout(stopTimer);
    return makeVoice(
      hz,
      binauralOffsetHz,
      gain,
      context.currentTime,
      fadeInSec,
      durationSec,
      fadeOutSec,
    );
  }

  async function playRecipe(recipe) {
    if (!recipe || !Array.isArray(recipe.segments) || recipe.segments.length === 0) {
      throw new TypeError("Recipe must contain at least one segment");
    }
    await unlock();
    if (stopTimer) clearTimeout(stopTimer);
    let startAt = context.currentTime;
    const scheduled = [];
    for (const segment of recipe.segments) {
      scheduled.push(
        makeVoice(
          segment.hz,
          recipe.binaural_offset_hz ?? 0,
          10 ** (segment.gain_db / 20),
          startAt,
          segment.fade_in_sec,
          segment.duration_sec,
          segment.fade_out_sec,
        ),
      );
      startAt += segment.duration_sec;
    }
    return scheduled;
  }

  function stop({ fadeOutSec = 0.5 } = {}) {
    assertDuration(fadeOutSec, "fadeOutSec");
    clearSleepTimer();
    if (stopTimer) clearTimeout(stopTimer);
    if (!context || voices.size === 0) return;
    const endAt = context.currentTime + fadeOutSec;
    for (const voice of voices) {
      ramp(voice.gain.gain, context, 0, fadeOutSec);
      for (const oscillator of voice.oscillators) {
        try {
          oscillator.stop(endAt);
        } catch {
          // Stopping an already stopped oscillator is harmless.
        }
      }
    }
    stopTimer = setTimeout(() => {
      for (const voice of [...voices]) cleanupVoice(voice);
      stopTimer = undefined;
    }, fadeOutSec * 1000 + 50);
  }

  function clearSleepTimer() {
    if (sleepTimer) clearTimeout(sleepTimer);
    sleepTimer = undefined;
  }

  function setSleepTimer(seconds, { fadeOutSec = 30 } = {}) {
    assertDuration(seconds, "sleep timer");
    assertDuration(fadeOutSec, "fadeOutSec");
    clearSleepTimer();
    sleepTimer = setTimeout(() => {
      sleepTimer = undefined;
      stop({ fadeOutSec });
    }, seconds * 1000);
  }

  function retuneTrack(mediaElement, cents = RETUNE_CENTS) {
    if (!Number.isFinite(cents)) throw new RangeError("cents must be finite");
    const ctx = ensureContext();
    getMediaSource(mediaElement, ctx);
    const previousRate = mediaElement.playbackRate;
    const rate = 2 ** (cents / 1200);
    mediaElement.playbackRate = rate;
    return rememberTrackEffect(() => {
      mediaElement.playbackRate = previousRate;
    });
  }

  async function addToneLayer(mediaElement, hz, gainValue = 0.05) {
    assertFrequency(hz);
    if (!Number.isFinite(gainValue) || gainValue < 0 || gainValue > 1) {
      throw new RangeError("tone layer gain must be between 0 and 1");
    }
    const ctx = ensureContext();
    await unlock();
    getMediaSource(mediaElement, ctx);

    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, ctx.currentTime);
    oscillator.frequency.setValueAtTime(hz, ctx.currentTime);
    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start();

    const fadeTo = (value) => ramp(gain.gain, ctx, value, 0.25);
    const onPlay = () => fadeTo(gainValue);
    const onStop = () => fadeTo(0);
    mediaElement.addEventListener("play", onPlay);
    mediaElement.addEventListener("pause", onStop);
    mediaElement.addEventListener("ended", onStop);
    if (!mediaElement.paused && !mediaElement.ended) onPlay();

    oscillator.addEventListener("ended", () => {
      oscillator.disconnect();
      gain.disconnect();
    }, { once: true });

    return rememberTrackEffect(() => {
      mediaElement.removeEventListener("play", onPlay);
      mediaElement.removeEventListener("pause", onStop);
      mediaElement.removeEventListener("ended", onStop);
      const stopAt = ctx.currentTime + 0.25;
      fadeTo(0);
      oscillator.stop(stopAt);
    });
  }

  async function pitchShiftTrack(mediaElement, targetHz) {
    assertFrequency(targetHz);
    const ctx = ensureContext();
    if (!ctx.audioWorklet) {
      throw new Error("Tempo-preserving pitch shift requires browser AudioWorklet support");
    }
    await unlock();
    const { SoundTouchNode, processorUrl } = await soundTouchLoader();
    if (!soundTouchRegistered) {
      await SoundTouchNode.register(ctx, processorUrl);
      soundTouchRegistered = true;
    }

    const source = getMediaSource(mediaElement, ctx);
    const previousRate = mediaElement.playbackRate;
    const previousPreservesPitch = mediaElement.preservesPitch;
    const processor = new SoundTouchNode({ context: ctx });
    processor.playbackRate.value = previousRate;
    processor.pitch.value = targetHz / 440;
    mediaElement.preservesPitch = false;
    source.disconnect();
    source.connect(processor);
    processor.connect(master);

    return rememberTrackEffect(() => {
      source.disconnect();
      processor.disconnect();
      source.connect(master);
      mediaElement.playbackRate = previousRate;
      mediaElement.preservesPitch = previousPreservesPitch;
    });
  }

  async function dispose() {
    if (disposed) return;
    stop({ fadeOutSec: 0 });
    disposed = true;
    for (const effect of [...trackEffects]) effect.restore();
    if (context) {
      master.disconnect();
      await context.close();
    }
    context = undefined;
    master = undefined;
  }

  return Object.freeze({
    unlock,
    playTone,
    playRecipe,
    setMasterGain,
    stop,
    clearSleepTimer,
    setSleepTimer,
    retuneTrack,
    addToneLayer,
    pitchShiftTrack,
    dispose,
  });
}
