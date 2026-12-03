/**
 * Small, entirely synthesized paper sounds. Call enable() directly from a
 * trusted click/key/pointer gesture; constructing this class is silent.
 * All continuous input is normalized to 0..1 and can be sent every frame.
 */
export class PaperAudio {
  constructor() {
    this.enabled = false;
    this.context = null;
    this._unlocked = false;
    this._disposed = false;
    this._writing = false;
    this._idleTimer = 0;
    this._resumePending = null;
    this._lastUpdate = 0;
    this._sources = [];
    this._voices = new Set();
    this._onVisibility = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        this._writing = false;
        this._silence();
        this.context?.suspend().catch(() => {});
      }
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibility);
    }
  }

  async enable() {
    if (this._disposed) return false;
    const AudioContextClass = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioContextClass) return false;
    // Never create/unlock an audio context as a side effect of auto-demo.
    if (!this._unlocked && globalThis.navigator?.userActivation &&
        !navigator.userActivation.isActive) return false;

    try {
      if (!this.context || this.context.state === 'closed') {
        this.context = new AudioContextClass({ latencyHint: 'interactive' });
        this._buildGraph();
      }
      // resume() is deliberately invoked before the first await so the browser
      // can associate it with the gesture which called enable().
      await this.context.resume();
      if (this._disposed || this.context.state !== 'running') return false;
      this._unlocked = true;
      this.enabled = true;
      this._target(this.master.gain, 0.32, 0.045);
      this._scheduleIdle();
      return true;
    } catch {
      this.enabled = false;
      return false;
    }
  }

  disable() {
    this.enabled = false;
    this._writing = false;
    this._silence();
    this._clearIdle();
    if (!this.context || this.context.state === 'closed') return;
    this._target(this.master.gain, 0, 0.025);
    this._idleTimer = setTimeout(() => {
      this._idleTimer = 0;
      if (!this.enabled) this.context?.suspend().catch(() => {});
    }, 160);
  }

  setWriting(speed, pressure) {
    if (!this.enabled || !this.context || this._disposed) return;
    speed = this._clamp(speed);
    pressure = this._clamp(pressure);
    const moving = speed > 0.003 && pressure > 0.003;

    if (!moving) {
      if (this._writing) {
        this._writing = false;
        this._silence();
        this._scheduleIdle();
      }
      return;
    }

    if (typeof document !== 'undefined' && document.hidden) return;
    this._writing = true;
    this._clearIdle();
    this._wake();
    const t = this.context.currentTime;
    // Parameter changes at 40 Hz are already smoother than the textured sound
    // itself; avoid creating audio automation on every high-refresh frame.
    if (t - this._lastUpdate < 0.024 && this._lastUpdate !== 0) return;
    this._lastUpdate = t;

    // Slow movement is a lower, grainier rub; a faster stroke has more air.
    // Aperiodic-ish low depth modulation avoids an obvious loop or motor sound.
    const grain = 0.92 + 0.045 * Math.sin(t * 31.7) + 0.035 * Math.sin(t * 47.3 + 1.8);
    const contact = Math.sqrt(pressure);
    const velocity = Math.sqrt(speed);
    this._target(this.scratch.gain, contact * velocity * (0.12 + 0.19 * speed) * grain, 0.022);
    this._target(this.body.gain, contact * velocity * (0.027 + 0.026 * pressure), 0.036);
    this._target(this.fiber.frequency, 1150 + speed * 1950 + pressure * 180, 0.045);
    this._target(this.air.frequency, 570 + speed * 380, 0.045);
  }

  touch(strength = 1) {
    if (!this._readyForVoice()) return;
    strength = this._clamp(strength);
    if (strength < 0.001) return;
    this._wake();
    const ctx = this.context;
    const t = ctx.currentTime;
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = this.noiseBuffer;
    filter.type = 'bandpass';
    filter.frequency.value = 1050 + Math.random() * 550;
    filter.Q.value = 0.52;
    gain.gain.setValueAtTime(0.00001, t);
    gain.gain.linearRampToValueAtTime(0.11 * strength, t + 0.0015);
    gain.gain.exponentialRampToValueAtTime(0.00001, t + 0.042);
    source.connect(filter).connect(gain).connect(this.master);
    this._trackVoice(source, [filter, gain]);
    source.start(t, Math.random() * 1.5, 0.052);
    this._scheduleIdle();
  }

  paper() {
    if (!this._readyForVoice()) return;
    this._wake();
    const ctx = this.context;
    const t = ctx.currentTime;
    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    source.buffer = this.noiseBuffer;
    source.playbackRate.value = 0.82 + Math.random() * 0.1;
    filter.type = 'bandpass';
    filter.Q.value = 0.48;
    filter.frequency.setValueAtTime(720, t);
    filter.frequency.exponentialRampToValueAtTime(1850, t + 0.11);
    filter.frequency.exponentialRampToValueAtTime(520, t + 0.34);
    gain.gain.setValueAtTime(0.00001, t);
    gain.gain.linearRampToValueAtTime(0.18, t + 0.065);
    gain.gain.exponentialRampToValueAtTime(0.075, t + 0.18);
    gain.gain.exponentialRampToValueAtTime(0.00001, t + 0.42);
    source.connect(filter).connect(gain).connect(this.master);
    this._trackVoice(source, [filter, gain]);
    source.start(t, Math.random() * 1.3, 0.48);
    this._scheduleIdle();
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this.enabled = false;
    this._writing = false;
    this._clearIdle();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
    for (const source of [...this._sources, ...this._voices]) {
      try { source.stop(); } catch { /* A one-shot may already have ended. */ }
      try { source.disconnect(); } catch { /* Safe during context teardown. */ }
    }
    this._sources.length = 0;
    this._voices.clear();
    this.context?.close().catch(() => {});
  }

  _buildGraph() {
    const ctx = this.context;
    this.noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 2.71), ctx.sampleRate);
    const samples = this.noiseBuffer.getChannelData(0);
    let pink = 0;
    for (let i = 0; i < samples.length; i++) {
      const white = Math.random() * 2 - 1;
      pink = 0.965 * pink + 0.035 * white;
      samples[i] = white * 0.72 + pink * 1.55;
    }

    this.master = ctx.createGain();
    this.master.gain.value = 0;
    this.master.connect(ctx.destination);

    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer;
    source.loop = true;
    this.air = ctx.createBiquadFilter();
    this.air.type = 'highpass';
    this.air.frequency.value = 700;
    this.air.Q.value = 0.5;
    this.fiber = ctx.createBiquadFilter();
    this.fiber.type = 'bandpass';
    this.fiber.frequency.value = 1900;
    this.fiber.Q.value = 0.68;
    this.scratch = ctx.createGain();
    this.scratch.gain.value = 0;
    source.connect(this.air).connect(this.fiber).connect(this.scratch).connect(this.master);

    const warmth = ctx.createBiquadFilter();
    warmth.type = 'lowpass';
    warmth.frequency.value = 470;
    warmth.Q.value = 0.5;
    const subCut = ctx.createBiquadFilter();
    subCut.type = 'highpass';
    subCut.frequency.value = 130;
    this.body = ctx.createGain();
    this.body.gain.value = 0;
    source.connect(warmth).connect(subCut).connect(this.body).connect(this.master);
    source.start();
    this._sources.push(source);
  }

  _target(param, value, timeConstant) {
    if (!param || !this.context || this.context.state === 'closed') return;
    const t = this.context.currentTime;
    // Smooth small parameter movements and release the previously scheduled
    // target. cancelAndHoldAtTime is optional in older WebKit implementations.
    if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(t);
    else {
      const current = param.value;
      param.cancelScheduledValues(t);
      param.setValueAtTime(current, t);
    }
    param.setTargetAtTime(value, t, timeConstant);
  }

  _silence() {
    this._target(this.scratch?.gain, 0, 0.025);
    this._target(this.body?.gain, 0, 0.035);
    this._lastUpdate = 0;
  }

  _wake() {
    if (!this.enabled || !this._unlocked || !this.context || this._resumePending) return;
    if (this.context.state === 'suspended') {
      this._resumePending = this.context.resume().catch(() => {}).finally(() => {
        this._resumePending = null;
      });
    }
  }

  _readyForVoice() {
    return this.enabled && this._unlocked && !this._disposed && this.context &&
      this.context.state !== 'closed' && !(typeof document !== 'undefined' && document.hidden);
  }

  _trackVoice(source, nodes) {
    this._voices.add(source);
    source.onended = () => {
      this._voices.delete(source);
      source.disconnect();
      for (const node of nodes) node.disconnect();
    };
  }

  _scheduleIdle() {
    this._clearIdle();
    if (this._writing || this._disposed) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = 0;
      if (!this._writing && this.context?.state === 'running') {
        this.context.suspend().catch(() => {});
      }
    }, 1800);
  }

  _clearIdle() {
    if (this._idleTimer) clearTimeout(this._idleTimer);
    this._idleTimer = 0;
  }

  _clamp(value) {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
  }
}
