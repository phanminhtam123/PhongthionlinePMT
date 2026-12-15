// Synthesized celebratory fanfare + firework pops using Web Audio API.
// Zero external audio assets required; works offline and inside PWA.

const SOUND_MUTE_STORAGE_KEY = 'math_exam_celebration_muted';

let sharedAudioCtx: AudioContext | null = null;
let activeStopFns: Array<() => void> = [];

function getAudioContextClass(): (typeof AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return w.AudioContext || w.webkitAudioContext || null;
}

function getOrCreateAudioContext(): AudioContext | null {
  const Ctor = getAudioContextClass();
  if (!Ctor) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new Ctor();
  }
  return sharedAudioCtx;
}

export function isCelebrationSoundMuted(): boolean {
  try {
    return localStorage.getItem(SOUND_MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setCelebrationSoundMuted(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // ignore storage restrictions
  }
  if (muted) {
    stopCelebrationSound();
  }
}

/**
 * Call inside a user click/tap gesture (e.g., "Bắt đầu làm bài" or "Nộp bài")
 * so mobile browsers (iOS Safari, Android Chrome) unlock Web Audio cleanly.
 */
export function unlockCelebrationAudio(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // ignore audio unlock errors
  }
}

export function stopCelebrationSound(): void {
  const fns = activeStopFns;
  activeStopFns = [];
  for (const fn of fns) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

function createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

function scheduleTone(
  ctx: AudioContext,
  master: GainNode,
  freq: number,
  startTime: number,
  duration: number,
  volume: number,
  type: OscillatorType = 'triangle',
  detuneCents = 0,
): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startTime);
  if (detuneCents !== 0) {
    osc.detune.setValueAtTime(detuneCents, startTime);
  }

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(volume, startTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, volume * 0.45), startTime + duration * 0.45);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

  osc.connect(gain);
  gain.connect(master);
  osc.start(startTime);
  osc.stop(startTime + duration + 0.03);
}

function scheduleFireworkLaunchAndBurst(
  ctx: AudioContext,
  master: GainNode,
  noiseBuffer: AudioBuffer,
  burstTime: number,
  intensity = 1,
): void {
  // Subtle rising whistle before burst
  const launchStart = Math.max(ctx.currentTime, burstTime - 0.28);
  const whistle = ctx.createOscillator();
  const whistleGain = ctx.createGain();
  whistle.type = 'sine';
  whistle.frequency.setValueAtTime(340 + Math.random() * 140, launchStart);
  whistle.frequency.exponentialRampToValueAtTime(1250 + Math.random() * 450, burstTime - 0.03);
  whistleGain.gain.setValueAtTime(0.0001, launchStart);
  whistleGain.gain.linearRampToValueAtTime(0.032 * intensity, launchStart + 0.08);
  whistleGain.gain.exponentialRampToValueAtTime(0.0001, burstTime);
  whistle.connect(whistleGain);
  whistleGain.connect(master);
  whistle.start(launchStart);
  whistle.stop(burstTime + 0.02);

  // Warm punchy thump of the shell bursting
  const thump = ctx.createOscillator();
  const thumpGain = ctx.createGain();
  thump.type = 'sine';
  thump.frequency.setValueAtTime(165 + Math.random() * 40, burstTime);
  thump.frequency.exponentialRampToValueAtTime(42, burstTime + 0.16);
  thumpGain.gain.setValueAtTime(0.0001, burstTime);
  thumpGain.gain.linearRampToValueAtTime(0.2 * intensity, burstTime + 0.01);
  thumpGain.gain.exponentialRampToValueAtTime(0.0001, burstTime + 0.22);
  thump.connect(thumpGain);
  thumpGain.connect(master);
  thump.start(burstTime);
  thump.stop(burstTime + 0.25);

  // Filtered noise bloom for the main firework pop
  const pop = ctx.createBufferSource();
  pop.buffer = noiseBuffer;
  const popFilter = ctx.createBiquadFilter();
  popFilter.type = 'bandpass';
  popFilter.frequency.setValueAtTime(950 + Math.random() * 600, burstTime);
  popFilter.Q.setValueAtTime(0.9, burstTime);
  const popGain = ctx.createGain();
  popGain.gain.setValueAtTime(0.0001, burstTime);
  popGain.gain.linearRampToValueAtTime(0.18 * intensity, burstTime + 0.012);
  popGain.gain.exponentialRampToValueAtTime(0.0001, burstTime + 0.32);
  pop.connect(popFilter);
  popFilter.connect(popGain);
  popGain.connect(master);
  pop.start(burstTime);
  pop.stop(burstTime + 0.35);

  // Sparkling high-frequency crackles trailing the burst
  const crackleCount = 4 + Math.floor(Math.random() * 3);
  for (let i = 0; i < crackleCount; i++) {
    const t = burstTime + 0.07 + i * 0.048 + Math.random() * 0.035;
    const crackle = ctx.createBufferSource();
    crackle.buffer = noiseBuffer;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.setValueAtTime(2600 + Math.random() * 1800, t);
    const cGain = ctx.createGain();
    cGain.gain.setValueAtTime(0.0001, t);
    cGain.gain.linearRampToValueAtTime(0.055 * intensity, t + 0.005);
    cGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.055);
    crackle.connect(hp);
    hp.connect(cGain);
    cGain.connect(master);
    crackle.start(t);
    crackle.stop(t + 0.07);
  }
}

export interface CelebrationSoundOptions {
  /** Optional score out of 10; >= 8 triggers an extra triumphant flourish */
  score?: number | null;
  /** Play even if caller checks mute separately */
  force?: boolean;
}

/**
 * Plays a lively celebratory fanfare paired with firework launch/pop/crackle sounds.
 */
export function playCelebrationSound(options: CelebrationSoundOptions = {}): void {
  if (!options.force && isCelebrationSoundMuted()) return;

  const ctx = getOrCreateAudioContext();
  if (!ctx) return;

  stopCelebrationSound();

  const startPlayback = () => {
    const now = ctx.currentTime + 0.02;
    const master = ctx.createGain();
    master.gain.setValueAtTime(0.62, now);
    master.connect(ctx.destination);

    const stopFn = () => {
      try {
        const t = ctx.currentTime;
        master.gain.cancelScheduledValues(t);
        master.gain.setValueAtTime(Math.max(0.0001, master.gain.value), t);
        master.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
      } catch {
        // ignore
      }
    };
    activeStopFns.push(stopFn);

    const isHighScore = typeof options.score === 'number' && options.score >= 8;
    const noiseBuffer = createNoiseBuffer(ctx, 0.5);

    // 1. Bright celebratory victory arpeggio (C major 9 fanfare)
    const melody: Array<{ freq: number; offset: number; dur: number; vol: number }> = [
      { freq: 523.25, offset: 0.0, dur: 0.26, vol: 0.14 }, // C5
      { freq: 659.25, offset: 0.1, dur: 0.28, vol: 0.15 }, // E5
      { freq: 783.99, offset: 0.2, dur: 0.32, vol: 0.16 }, // G5
      { freq: 1046.5, offset: 0.32, dur: 0.65, vol: 0.19 }, // C6
    ];

    if (isHighScore) {
      melody.push(
        { freq: 1174.66, offset: 0.48, dur: 0.24, vol: 0.13 }, // D6
        { freq: 1318.51, offset: 0.6, dur: 0.78, vol: 0.17 }, // E6
        { freq: 1567.98, offset: 0.74, dur: 0.92, vol: 0.14 }, // G6
      );
    } else {
      melody.push({ freq: 1318.51, offset: 0.46, dur: 0.68, vol: 0.13 }); // E6
    }

    for (const note of melody) {
      scheduleTone(ctx, master, note.freq, now + note.offset, note.dur, note.vol, 'triangle', 0);
      // Warm harmonic shimmer layer
      scheduleTone(
        ctx,
        master,
        note.freq * 2,
        now + note.offset + 0.01,
        note.dur * 0.72,
        note.vol * 0.24,
        'sine',
        4,
      );
    }

    // Warm sustaining chord pad underneath
    const chordStart = now + 0.32;
    for (const chordFreq of [261.63, 329.63, 392.0, 523.25]) {
      scheduleTone(ctx, master, chordFreq, chordStart, 1.15, 0.055, 'sine', 0);
    }

    // 2. Staggered firework launches & sparkling bursts synchronized with visual overlay
    const burstOffsets = isHighScore
      ? [0.34, 0.78, 1.24, 1.72, 2.25, 2.72]
      : [0.36, 0.9, 1.48, 2.05];

    burstOffsets.forEach((offset, idx) => {
      const intensity = idx === burstOffsets.length - 1 ? 1.05 : 0.8 + (idx % 2) * 0.15;
      scheduleFireworkLaunchAndBurst(ctx, master, noiseBuffer, now + offset, intensity);
    });
  };

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(() => startPlayback())
      .catch(() => {
        // Autoplay policy blocked without gesture; ignore gracefully
      });
  } else {
    startPlayback();
  }
}
