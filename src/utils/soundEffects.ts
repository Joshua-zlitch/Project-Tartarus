/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Web Audio API synthesizer for Pantheon Output Terminal docking sound effects.
 * Uses pure procedural synthesis so audio works reliably with zero external asset files.
 */

let sharedAudioCtx: AudioContext | null = null;
let soundMuted = false;
let lastDockSnapTimestamp = 0;
let lastUndockTimestamp = 0;
let lastProximityTickTimestamp = 0;

function getAudioContext(): AudioContext | null {
  if (soundMuted || typeof window === 'undefined') {
    return null;
  }

  const AudioCtxClass =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;

  if (!AudioCtxClass) {
    return null;
  }

  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtxClass();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {
        // Ignore autoplay restrictions until user gesture
      });
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isDockSoundMuted(): boolean {
  return soundMuted;
}

export function setDockSoundMuted(muted: boolean): void {
  soundMuted = muted;
}

/**
 * Subtle magnetic proximity tick when dragging an agent into the terminal dock capture zone.
 */
export function playDockProximityTick(): void {
  const nowMs = performance.now();
  if (nowMs - lastProximityTickTimestamp < 90) {
    return;
  }
  lastProximityTickTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.045);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.05);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.055);
  } catch {
    // Ignore audio context errors
  }
}

/**
 * Tactile magnetic clamp + ascending two-tone harmonic lock chime when an agent docks.
 */
export function playDockSnapSound(): void {
  const nowMs = performance.now();
  if (nowMs - lastDockSnapTimestamp < 80) {
    return;
  }
  lastDockSnapTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    // 1. Low magnetic clamp thud
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'triangle';
    subOsc.frequency.setValueAtTime(155, now);
    subOsc.frequency.exponentialRampToValueAtTime(56, now + 0.085);

    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.18, now + 0.01);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);

    subOsc.connect(subGain);
    subGain.connect(ctx.destination);
    subOsc.start(now);
    subOsc.stop(now + 0.1);

    // 2. Primary two-tone cyan uplink chime (D5 -> A5)
    const chimeOsc = ctx.createOscillator();
    const chimeGain = ctx.createGain();
    chimeOsc.type = 'sine';
    chimeOsc.frequency.setValueAtTime(587.33, now + 0.015); // D5
    chimeOsc.frequency.setValueAtTime(880.0, now + 0.075); // A5

    chimeGain.gain.setValueAtTime(0.001, now + 0.015);
    chimeGain.gain.linearRampToValueAtTime(0.12, now + 0.025);
    chimeGain.gain.setValueAtTime(0.11, now + 0.075);
    chimeGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.26);

    chimeOsc.connect(chimeGain);
    chimeGain.connect(ctx.destination);
    chimeOsc.start(now + 0.015);
    chimeOsc.stop(now + 0.27);

    // 3. Shimmer harmonic overtone (D6)
    const harmonicOsc = ctx.createOscillator();
    const harmonicGain = ctx.createGain();
    harmonicOsc.type = 'triangle';
    harmonicOsc.frequency.setValueAtTime(1174.66, now + 0.075); // D6

    harmonicGain.gain.setValueAtTime(0.001, now + 0.075);
    harmonicGain.gain.linearRampToValueAtTime(0.045, now + 0.09);
    harmonicGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.24);

    harmonicOsc.connect(harmonicGain);
    harmonicGain.connect(ctx.destination);
    harmonicOsc.start(now + 0.075);
    harmonicOsc.stop(now + 0.25);
  } catch {
    // Ignore audio context errors
  }
}

/**
 * Subtle descending magnetic release chirp when a docked agent undocks from the terminal.
 */
export function playUndockSound(): void {
  const nowMs = performance.now();
  if (nowMs - lastUndockTimestamp < 80) {
    return;
  }
  lastUndockTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(740, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.13);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.09, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.14);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    osc.stop(now + 0.145);
  } catch {
    // Ignore audio context errors
  }
}
