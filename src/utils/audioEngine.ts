import { DEFAULT_EQ_SETTINGS } from '../types/syncwave';
import type { EqSettings } from '../types/syncwave';

export interface LoadedTrackMeta {
  url: string;
  durationSeconds: number;
  mode: 'webaudio' | 'htmlaudio';
}

interface ActiveSchedule {
  startAtServerTime: number;
  offsetSeconds: number;
  clockOffsetMs: number;
}

// Keep decoded PCM buffer cache small so long MP3/FLAC songs never exhaust mobile RAM
const MAX_BUFFER_CACHE = 3;

// Tiny 1-sample silent PCM WAV used to unlock mobile HTMLAudioElement inside a tap gesture
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

const AUDIO_FILE_EXT_RE =
  /\.(mp3|wav|m4a|ogg|oga|flac|aac|webm|opus|mp4|mpeg|mpga|3gp|amr)$/i;

export function isSupportedAudioFile(file: File): boolean {
  if (!file || file.size === 0) return false;
  if (file.name.startsWith('.') || file.name.startsWith('._')) return false;
  if (file.type && file.type.toLowerCase().startsWith('audio/')) return true;
  return AUDIO_FILE_EXT_RE.test(file.name);
}

/**
 * SyncWave Web Audio API Engine
 * - Exact millisecond timestamp scheduling via AudioBufferSourceNode.start(exactLocalStartTime)
 * - Bass Boost (lowshelf @ 90Hz, 0..+15 dB) + 5-Band EQ (60Hz, 230Hz, 910Hz, 3.6kHz, 14kHz)
 * - AnalyserNode live FFT frequency data for visualizers
 * - Independent Master Volume (host) + Local Device Volume (client)
 * - Live Manual Sync Nudge (-150ms..+150ms) with instant real-time re-alignment
 * - Pre-unlocked persistent HTMLAudioElement fallback for non-CORS streams or codecs decodeAudioData skips
 */
class SyncWaveAudioEngine {
  private ctx: AudioContext | null = null;
  private bassFilter: BiquadFilterNode | null = null;
  private eqFilters: {
    hz60: BiquadFilterNode;
    hz230: BiquadFilterNode;
    hz910: BiquadFilterNode;
    hz3600: BiquadFilterNode;
    hz14000: BiquadFilterNode;
  } | null = null;
  private masterGain: GainNode | null = null;
  private localGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;

  private bufferCache = new Map<string, AudioBuffer>();
  private currentBuffer: AudioBuffer | null = null;
  private currentUrl: string | null = null;
  private currentMode: 'webaudio' | 'htmlaudio' = 'webaudio';

  private sourceNode: AudioBufferSourceNode | null = null;
  private fallbackAudio: HTMLAudioElement | null = null;
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackDriftInterval: ReturnType<typeof setInterval> | null = null;

  private currentEq: EqSettings = {
    bassBoost: DEFAULT_EQ_SETTINGS.bassBoost,
    bands: { ...DEFAULT_EQ_SETTINGS.bands },
    preset: DEFAULT_EQ_SETTINGS.preset,
  };
  private masterVolume = 0.9;
  private localVolume = 1.0;
  private localMuted = false;
  private manualNudgeMs = 0;

  private isPlaying = false;
  private pausedOffsetSeconds = 0;
  private activeSchedule: ActiveSchedule | null = null;
  private onEndedCallback: (() => void) | null = null;
  private onAutoplayBlockedCallback: ((blocked: boolean) => void) | null = null;
  private loadNonce = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });

      this.bassFilter = this.ctx.createBiquadFilter();
      this.bassFilter.type = 'lowshelf';
      this.bassFilter.frequency.value = 90;
      this.bassFilter.gain.value = this.currentEq.bassBoost;

      const createPeaking = (freq: number, q: number, gain: number): BiquadFilterNode => {
        const node = this.ctx!.createBiquadFilter();
        node.type = 'peaking';
        node.frequency.value = freq;
        node.Q.value = q;
        node.gain.value = gain;
        return node;
      };

      this.eqFilters = {
        hz60: createPeaking(60, 1.0, this.currentEq.bands.hz60),
        hz230: createPeaking(230, 1.1, this.currentEq.bands.hz230),
        hz910: createPeaking(910, 1.1, this.currentEq.bands.hz910),
        hz3600: createPeaking(3600, 1.1, this.currentEq.bands.hz3600),
        hz14000: createPeaking(14000, 0.9, this.currentEq.bands.hz14000),
      };

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.masterVolume;

      this.localGain = this.ctx.createGain();
      this.localGain.gain.value = this.localMuted ? 0 : this.localVolume;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.minDecibels = -85;
      this.analyser.maxDecibels = -12;

      this.bassFilter.connect(this.eqFilters.hz60);
      this.eqFilters.hz60.connect(this.eqFilters.hz230);
      this.eqFilters.hz230.connect(this.eqFilters.hz910);
      this.eqFilters.hz910.connect(this.eqFilters.hz3600);
      this.eqFilters.hz3600.connect(this.eqFilters.hz14000);
      this.eqFilters.hz14000.connect(this.masterGain);
      this.masterGain.connect(this.localGain);
      this.localGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }

    return this.ctx;
  }

  private ensureFallbackAudioElement(): HTMLAudioElement {
    if (!this.fallbackAudio) {
      const audio = new Audio();
      audio.preload = 'auto';
      audio.setAttribute('playsinline', 'true');
      audio.onended = () => {
        if (this.currentMode === 'htmlaudio' && this.isPlaying) {
          this.isPlaying = false;
          this.activeSchedule = null;
          this.onEndedCallback?.();
        }
      };
      this.fallbackAudio = audio;
    }
    return this.fallbackAudio;
  }

  /**
   * Unlocks BOTH Web AudioContext AND the reusable HTMLAudioElement inside a user tap/click gesture.
   */
  public async unlock(): Promise<boolean> {
    try {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      const silentBuffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      const silentSource = ctx.createBufferSource();
      silentSource.buffer = silentBuffer;
      silentSource.connect(ctx.destination);
      silentSource.start(0);

      // Also prime the reusable fallback HTMLAudioElement if nothing is loaded on it yet
      const audio = this.ensureFallbackAudioElement();
      if (!audio.src) {
        audio.src = SILENT_WAV_DATA_URI;
        audio.volume = 0;
        await audio.play().catch(() => {});
        audio.pause();
        audio.removeAttribute('src');
        audio.volume = this.localMuted
          ? 0
          : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));
      }

      this.onAutoplayBlockedCallback?.(false);
      return ctx.state === 'running';
    } catch {
      return false;
    }
  }

  public isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  public setOnEnded(callback: (() => void) | null): void {
    this.onEndedCallback = callback;
  }

  public setOnAutoplayBlocked(callback: ((blocked: boolean) => void) | null): void {
    this.onAutoplayBlockedCallback = callback;
  }

  public async loadTrack(url: string): Promise<LoadedTrackMeta> {
    const myNonce = ++this.loadNonce;
    this.stopSourceOnly();
    this.isPlaying = false;
    this.pausedOffsetSeconds = 0;
    this.activeSchedule = null;
    this.currentUrl = url;
    this.onAutoplayBlockedCallback?.(false);

    const ctx = this.ensureContext();

    // Return cached decoded buffer immediately if present
    const cached = this.bufferCache.get(url);
    if (cached) {
      this.currentBuffer = cached;
      this.currentMode = 'webaudio';
      return {
        url,
        durationSeconds: cached.duration,
        mode: 'webaudio',
      };
    }

    const isSameOrigin = url.startsWith('/') || url.startsWith(window.location.origin);

    try {
      const response = await fetch(
        url,
        isSameOrigin ? { credentials: 'same-origin' } : { mode: 'cors' }
      );
      if (!response.ok) {
        throw new Error(`Audio download failed (HTTP ${response.status})`);
      }
      const arrayBuffer = await response.arrayBuffer();
      if (myNonce !== this.loadNonce) {
        return { url, durationSeconds: 0, mode: 'webaudio' };
      }

      const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
      if (myNonce !== this.loadNonce) {
        return { url, durationSeconds: decoded.duration, mode: 'webaudio' };
      }

      if (this.bufferCache.size >= MAX_BUFFER_CACHE) {
        const oldestKey = this.bufferCache.keys().next().value;
        if (oldestKey) {
          this.bufferCache.delete(oldestKey);
        }
      }
      this.bufferCache.set(url, decoded);
      this.currentBuffer = decoded;
      this.currentMode = 'webaudio';

      return {
        url,
        durationSeconds: decoded.duration,
        mode: 'webaudio',
      };
    } catch {
      // Fallback to pre-unlocked HTMLAudioElement (supports streaming codecs & external non-CORS URLs)
      if (myNonce !== this.loadNonce) {
        return { url, durationSeconds: 0, mode: 'htmlaudio' };
      }
      this.currentBuffer = null;
      this.currentMode = 'htmlaudio';
      const duration = await this.prepareFallbackAudio(url);
      return {
        url,
        durationSeconds: duration,
        mode: 'htmlaudio',
      };
    }
  }

  private prepareFallbackAudio(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const audio = this.ensureFallbackAudioElement();
      audio.pause();
      audio.src = url;
      audio.volume = this.localMuted
        ? 0
        : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));

      let settled = false;
      const cleanup = () => {
        audio.removeEventListener('loadedmetadata', onLoaded);
        audio.removeEventListener('canplay', onLoaded);
        audio.removeEventListener('error', onError);
        clearTimeout(timeoutId);
      };

      const onLoaded = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      };

      const onError = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('This browser could not play or decode the selected audio file.'));
      };

      const timeoutId = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(Number.isFinite(audio.duration) ? audio.duration : 0);
      }, 6000);

      audio.addEventListener('loadedmetadata', onLoaded);
      audio.addEventListener('canplay', onLoaded);
      audio.addEventListener('error', onError);
      audio.load();
    });
  }

  /**
   * Schedule exact millisecond synchronized playback.
   */
  public schedulePlay(
    startAtServerTime: number,
    offsetSeconds: number,
    clockOffsetMs: number
  ): void {
    this.stopSourceOnly();
    this.activeSchedule = { startAtServerTime, offsetSeconds, clockOffsetMs };
    this.pausedOffsetSeconds = Math.max(0, offsetSeconds);
    this.isPlaying = true;

    const nowServerMs = Date.now() + clockOffsetMs;
    const delaySeconds = (startAtServerTime - nowServerMs + this.manualNudgeMs) / 1000;

    if (this.currentMode === 'webaudio' && this.currentBuffer) {
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        void ctx
          .resume()
          .then(() => {
            this.onAutoplayBlockedCallback?.(ctx.state !== 'running');
          })
          .catch(() => {
            this.onAutoplayBlockedCallback?.(true);
          });
      }

      const buffer = this.currentBuffer;
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(this.bassFilter!);

      let startOffset = Math.max(0, offsetSeconds);
      let exactLocalStartTime = ctx.currentTime + delaySeconds;

      if (delaySeconds < 0) {
        startOffset = Math.max(0, offsetSeconds + Math.abs(delaySeconds));
        exactLocalStartTime = ctx.currentTime;
      }

      if (startOffset >= buffer.duration) {
        this.isPlaying = false;
        this.activeSchedule = null;
        this.onEndedCallback?.();
        return;
      }

      source.onended = () => {
        if (this.sourceNode === source && this.isPlaying) {
          this.isPlaying = false;
          this.sourceNode = null;
          this.activeSchedule = null;
          this.onEndedCallback?.();
        }
      };

      this.sourceNode = source;
      source.start(exactLocalStartTime, startOffset);
      if (ctx.state !== 'running') {
        this.onAutoplayBlockedCallback?.(true);
      }
      return;
    }

    // HTMLAudioElement fallback scheduling with drift guard
    if (this.currentMode === 'htmlaudio' && this.fallbackAudio) {
      const audio = this.fallbackAudio;
      audio.volume = this.localMuted
        ? 0
        : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));

      const startNow = (targetSeconds: number) => {
        try {
          if (Number.isFinite(targetSeconds)) {
            audio.currentTime = Math.max(0, targetSeconds);
          }
        } catch {
          // Ignore seek before buffer ready
        }
        void audio
          .play()
          .then(() => {
            this.onAutoplayBlockedCallback?.(false);
          })
          .catch(() => {
            this.onAutoplayBlockedCallback?.(true);
          });
      };

      if (delaySeconds > 0.015) {
        try {
          audio.currentTime = Math.max(0, offsetSeconds);
        } catch {
          // Ignore seek error
        }
        this.fallbackTimer = setTimeout(() => {
          startNow(offsetSeconds);
        }, Math.round(delaySeconds * 1000));
      } else {
        const targetPos = Math.max(0, offsetSeconds + Math.abs(Math.min(0, delaySeconds)));
        startNow(targetPos);
      }

      this.fallbackDriftInterval = setInterval(() => {
        if (!this.isPlaying || !this.activeSchedule || audio.paused) return;
        const expected = this.getCurrentPositionSeconds(this.activeSchedule.clockOffsetMs);
        if (Math.abs(audio.currentTime - expected) > 0.2) {
          try {
            audio.currentTime = expected;
          } catch {
            // Ignore seek failure
          }
        }
      }, 2500);
    }
  }

  public async resumeBlockedPlayback(currentClockOffsetMs: number): Promise<void> {
    await this.unlock();
    if (this.isPlaying && this.activeSchedule) {
      this.schedulePlay(
        this.activeSchedule.startAtServerTime,
        this.activeSchedule.offsetSeconds,
        currentClockOffsetMs
      );
    }
  }

  public pause(offsetSeconds?: number): void {
    const pos =
      typeof offsetSeconds === 'number' && Number.isFinite(offsetSeconds)
        ? Math.max(0, offsetSeconds)
        : this.getCurrentPositionSeconds();
    this.stopSourceOnly();
    this.isPlaying = false;
    this.pausedOffsetSeconds = pos;
    this.activeSchedule = null;
    this.onAutoplayBlockedCallback?.(false);
  }

  public stop(): void {
    this.stopSourceOnly();
    this.isPlaying = false;
    this.pausedOffsetSeconds = 0;
    this.activeSchedule = null;
    this.currentUrl = null;
    this.currentBuffer = null;
    this.onAutoplayBlockedCallback?.(false);
  }

  private stopSourceOnly(): void {
    if (this.sourceNode) {
      try {
        this.sourceNode.onended = null;
        this.sourceNode.stop();
        this.sourceNode.disconnect();
      } catch {
        // Source may already be stopped
      }
      this.sourceNode = null;
    }
    if (this.fallbackTimer) {
      clearTimeout(this.fallbackTimer);
      this.fallbackTimer = null;
    }
    if (this.fallbackDriftInterval) {
      clearInterval(this.fallbackDriftInterval);
      this.fallbackDriftInterval = null;
    }
    if (this.fallbackAudio) {
      this.fallbackAudio.pause();
    }
  }

  public getCurrentPositionSeconds(clockOffsetMs?: number): number {
    if (this.isPlaying && this.activeSchedule) {
      const effectiveOffset =
        typeof clockOffsetMs === 'number' ? clockOffsetMs : this.activeSchedule.clockOffsetMs;
      const nowServer = Date.now() + effectiveOffset;
      const elapsed = (nowServer - this.activeSchedule.startAtServerTime) / 1000;
      const pos = Math.max(0, this.activeSchedule.offsetSeconds + Math.max(0, elapsed));
      const dur = this.getDurationSeconds();
      return dur > 0 ? Math.min(dur, pos) : pos;
    }
    return this.pausedOffsetSeconds;
  }

  public getDurationSeconds(): number {
    if (this.currentMode === 'webaudio' && this.currentBuffer) {
      return this.currentBuffer.duration;
    }
    if (
      this.currentMode === 'htmlaudio' &&
      this.fallbackAudio &&
      Number.isFinite(this.fallbackAudio.duration)
    ) {
      return this.fallbackAudio.duration;
    }
    return 0;
  }

  public getMode(): 'webaudio' | 'htmlaudio' {
    return this.currentMode;
  }

  public getCurrentUrl(): string | null {
    return this.currentUrl;
  }

  public applyEq(eq: EqSettings): void {
    this.currentEq = {
      bassBoost: eq.bassBoost,
      bands: { ...eq.bands },
      preset: eq.preset,
    };

    if (!this.ctx || !this.bassFilter || !this.eqFilters) return;
    const now = this.ctx.currentTime;
    const ramp = 0.04;

    this.bassFilter.gain.setTargetAtTime(eq.bassBoost, now, ramp);
    this.eqFilters.hz60.gain.setTargetAtTime(eq.bands.hz60, now, ramp);
    this.eqFilters.hz230.gain.setTargetAtTime(eq.bands.hz230, now, ramp);
    this.eqFilters.hz910.gain.setTargetAtTime(eq.bands.hz910, now, ramp);
    this.eqFilters.hz3600.gain.setTargetAtTime(eq.bands.hz3600, now, ramp);
    this.eqFilters.hz14000.gain.setTargetAtTime(eq.bands.hz14000, now, ramp);
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = Math.min(1, Math.max(0, volume));
    if (this.ctx && this.masterGain) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.03);
    }
    if (this.fallbackAudio) {
      this.fallbackAudio.volume = this.localMuted
        ? 0
        : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));
    }
  }

  public setLocalVolume(volume: number): void {
    this.localVolume = Math.min(1, Math.max(0, volume));
    if (this.ctx && this.localGain) {
      this.localGain.gain.setTargetAtTime(
        this.localMuted ? 0 : this.localVolume,
        this.ctx.currentTime,
        0.03
      );
    }
    if (this.fallbackAudio) {
      this.fallbackAudio.volume = this.localMuted
        ? 0
        : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));
    }
  }

  public setLocalMuted(muted: boolean): void {
    this.localMuted = muted;
    if (this.ctx && this.localGain) {
      this.localGain.gain.setTargetAtTime(muted ? 0 : this.localVolume, this.ctx.currentTime, 0.02);
    }
    if (this.fallbackAudio) {
      this.fallbackAudio.volume = muted
        ? 0
        : Math.min(1, Math.max(0, this.masterVolume * this.localVolume));
    }
  }

  public setManualNudgeMs(nudgeMs: number, currentClockOffsetMs?: number): void {
    const clamped = Math.min(150, Math.max(-150, Math.round(nudgeMs / 5) * 5));
    if (clamped === this.manualNudgeMs) return;
    this.manualNudgeMs = clamped;

    if (this.isPlaying && this.activeSchedule) {
      const clockOffset =
        typeof currentClockOffsetMs === 'number'
          ? currentClockOffsetMs
          : this.activeSchedule.clockOffsetMs;
      this.schedulePlay(
        this.activeSchedule.startAtServerTime,
        this.activeSchedule.offsetSeconds,
        clockOffset
      );
    }
  }

  public getManualNudgeMs(): number {
    return this.manualNudgeMs;
  }

  public realignClockOffset(nextClockOffsetMs: number, thresholdMs = 35): void {
    if (!this.isPlaying || !this.activeSchedule) return;
    const driftMs = Math.abs(nextClockOffsetMs - this.activeSchedule.clockOffsetMs);
    if (driftMs >= thresholdMs) {
      this.schedulePlay(
        this.activeSchedule.startAtServerTime,
        this.activeSchedule.offsetSeconds,
        nextClockOffsetMs
      );
    }
  }

  public async handleVisibilityResume(currentClockOffsetMs: number): Promise<void> {
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        this.onAutoplayBlockedCallback?.(true);
        return;
      }
    }
    if (this.isPlaying && this.activeSchedule) {
      this.schedulePlay(
        this.activeSchedule.startAtServerTime,
        this.activeSchedule.offsetSeconds,
        currentClockOffsetMs
      );
    }
  }

  public getFrequencyData(target: Uint8Array<ArrayBuffer>): boolean {
    if (!this.analyser || !this.isPlaying || this.currentMode !== 'webaudio') {
      target.fill(0);
      return false;
    }
    this.analyser.getByteFrequencyData(target);
    return true;
  }

  public getFrequencyBinCount(): number {
    return this.analyser ? this.analyser.frequencyBinCount : 128;
  }
}

export const audioEngine = new SyncWaveAudioEngine();

/**
 * Generates a crisp 16-second 120 BPM studio test groove WAV file in-memory
 * so hosts can immediately verify millisecond multi-device sync, Bass Boost, and 5-Band EQ.
 */
export function createDemoGrooveWavFile(): File {
  const sampleRate = 44100;
  const durationSeconds = 16;
  const numSamples = sampleRate * durationSeconds;
  const pcm = new Int16Array(numSamples);

  const bpm = 120;
  const beatDuration = 60 / bpm;
  const bassNotes = [55.0, 55.0, 65.41, 73.42, 55.0, 55.0, 82.41, 73.42];

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const beatIndex = Math.floor(t / beatDuration);
    const beatPhase = (t % beatDuration) / beatDuration;
    const halfBeatPhase = ((t * 2) % beatDuration) / beatDuration;

    const kickEnv = Math.exp(-beatPhase * 11);
    const kickFreq = 46 + 115 * Math.exp(-beatPhase * 28);
    const kick = Math.sin(2 * Math.PI * kickFreq * beatPhase * beatDuration) * kickEnv * 0.62;

    const bassFreq = bassNotes[beatIndex % bassNotes.length];
    const bassEnv =
      Math.sin(Math.min(1, halfBeatPhase * 2.2) * Math.PI) * Math.exp(-halfBeatPhase * 3.5);
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.7 +
        Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.25) *
      bassEnv *
      0.42;

    const hatEnv = Math.exp(-halfBeatPhase * 42);
    const pseudoNoise = Math.sin(i * 12.9898) * 43758.5453;
    const noise = (pseudoNoise - Math.floor(pseudoNoise)) * 2 - 1;
    const hat = noise * hatEnv * 0.14;

    const barPhase = (t % (beatDuration * 4)) / (beatDuration * 4);
    const chordEnv = Math.exp(-barPhase * 2.2) * 0.18;
    const chord =
      (Math.sin(2 * Math.PI * 220 * t) +
        Math.sin(2 * Math.PI * 261.63 * t) +
        Math.sin(2 * Math.PI * 329.63 * t) +
        Math.sin(2 * Math.PI * 392.0 * t)) *
      0.25 *
      chordEnv;

    const mixed = Math.max(-0.98, Math.min(0.98, kick + bass + hat + chord));
    pcm[i] = Math.round(mixed * 32767);
  }

  const buffer = new ArrayBuffer(44 + pcm.byteLength);
  const view = new DataView(buffer);
  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, pcm.byteLength, true);

  new Int16Array(buffer, 44).set(pcm);

  return new File([buffer], 'SyncWave Studio Pulse (120 BPM).wav', {
    type: 'audio/wav',
  });
}
