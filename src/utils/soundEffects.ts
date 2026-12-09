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
let lastAgentSpawnTimestamp = 0;
let spawnCascadeIndex = 0;
let lastTaskSuccessTimestamp = 0;
let lastToolTransitionTimestamp = 0;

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
 * Resolves a signature root frequency (Hz) for each of the 7 Pantheon gods
 * so each agent's materialization chime carries a distinct harmonic character.
 */
function getAgentSpawnBaseFreq(agentIdOrName?: string): number {
  const key = (agentIdOrName || '').toLowerCase();
  if (key.includes('zeus')) return 293.66; // D4 — Imperial Command
  if (key.includes('athena')) return 440.0; // A4 — Crystalline Tactical Wisdom
  if (key.includes('hephaestus')) return 220.0; // A3 — Deep Forge Anvil Resonance
  if (key.includes('helios')) return 523.25; // C5 — Solar Radiance
  if (key.includes('poseidon')) return 329.63; // E4 — Tidal Harmonic Swell
  if (key.includes('hades')) return 196.0; // G3 — Obsidian Underworld Pulse
  if (key.includes('hermes')) return 587.33; // D5 — Swift Winged Caduceus Chime
  return 392.0; // G4 default
}

/**
 * Celestial Cyber-Olympus materialization sound when an agent spawns onto the arena.
 * If multiple agents spawn within a short window, automatically staggers their onset
 * by 45ms increments so concurrent spawns form an ascending harmonic cascade.
 */
export function playAgentSpawnSound(agentIdOrName?: string): void {
  const nowMs = performance.now();
  if (nowMs - lastAgentSpawnTimestamp < 160) {
    spawnCascadeIndex = Math.min(spawnCascadeIndex + 1, 6);
  } else {
    spawnCascadeIndex = 0;
  }
  lastAgentSpawnTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const staggerSec = spawnCascadeIndex * 0.045;
    const now = ctx.currentTime + staggerSec;
    const baseFreq = getAgentSpawnBaseFreq(agentIdOrName);

    // 1. Sub-bass materialization warp pulse
    const subOsc = ctx.createOscillator();
    const subGain = ctx.createGain();
    subOsc.type = 'triangle';
    subOsc.frequency.setValueAtTime(165, now);
    subOsc.frequency.exponentialRampToValueAtTime(58, now + 0.14);

    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.14, now + 0.015);
    subGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.15);

    subOsc.connect(subGain);
    subGain.connect(ctx.destination);
    subOsc.start(now);
    subOsc.stop(now + 0.16);

    // 2. Ascending two-step harmonic beam-in arpeggio (Root -> Perfect Fifth -> Octave)
    const leadOsc = ctx.createOscillator();
    const leadGain = ctx.createGain();
    leadOsc.type = 'sine';
    leadOsc.frequency.setValueAtTime(baseFreq, now + 0.01);
    leadOsc.frequency.exponentialRampToValueAtTime(baseFreq * 1.498, now + 0.08);
    leadOsc.frequency.exponentialRampToValueAtTime(baseFreq * 2.0, now + 0.17);

    leadGain.gain.setValueAtTime(0.001, now + 0.01);
    leadGain.gain.linearRampToValueAtTime(0.11, now + 0.03);
    leadGain.gain.setValueAtTime(0.095, now + 0.11);
    leadGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.34);

    leadOsc.connect(leadGain);
    leadGain.connect(ctx.destination);
    leadOsc.start(now + 0.01);
    leadOsc.stop(now + 0.35);

    // 3. Crystalline shimmer overtone
    const shimmerOsc = ctx.createOscillator();
    const shimmerGain = ctx.createGain();
    shimmerOsc.type = 'triangle';
    shimmerOsc.frequency.setValueAtTime(baseFreq * 2.5, now + 0.06);
    shimmerOsc.frequency.exponentialRampToValueAtTime(baseFreq * 3.0, now + 0.24);

    shimmerGain.gain.setValueAtTime(0.001, now + 0.06);
    shimmerGain.gain.linearRampToValueAtTime(0.045, now + 0.09);
    shimmerGain.gain.exponentialRampToValueAtTime(0.0008, now + 0.29);

    shimmerOsc.connect(shimmerGain);
    shimmerGain.connect(ctx.destination);
    shimmerOsc.start(now + 0.06);
    shimmerOsc.stop(now + 0.3);
  } catch {
    // Ignore audio context errors
  }
}

/**
 * Uplifting Cyber-Olympus harmonic resolution chime when an agent completes a task
 * or delivers a task output notification to the Output Terminal.
 */
export function playTaskSuccessSound(): void {
  const nowMs = performance.now();
  if (nowMs - lastTaskSuccessTimestamp < 180) {
    return;
  }
  lastTaskSuccessTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    // Ascending C5 -> E5 -> G5 -> C6 major triad resolution
    const notes = [523.25, 659.25, 783.99, 1046.5];

    notes.forEach((freq, idx) => {
      const onset = now + idx * 0.048;
      const duration = idx === notes.length - 1 ? 0.32 : 0.16;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx === notes.length - 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, onset);

      const peakGain = idx === notes.length - 1 ? 0.105 : 0.075;
      gain.gain.setValueAtTime(0.001, onset);
      gain.gain.linearRampToValueAtTime(peakGain, onset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, onset + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(onset);
      osc.stop(onset + duration + 0.01);
    });
  } catch {
    // Ignore audio context errors
  }
}

/**
 * Futuristic Cyber-Olympus UI/tool transition cue for drawer/modal toggles,
 * tab switches, and command dispatches.
 */
export function playToolTransitionSound(
  mode: 'open' | 'close' | 'switch' | 'dispatch' = 'switch'
): void {
  const nowMs = performance.now();
  if (nowMs - lastToolTransitionTimestamp < 60) {
    return;
  }
  lastToolTransitionTimestamp = nowMs;

  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    if (mode === 'open') {
      // Ascending holographic panel deployment sweep
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(760, now + 0.11);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.085, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.125);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.13);
    } else if (mode === 'close') {
      // Descending panel retract sweep
      osc.type = 'sine';
      osc.frequency.setValueAtTime(680, now);
      osc.frequency.exponentialRampToValueAtTime(290, now + 0.1);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.075, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.11);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.115);
    } else if (mode === 'dispatch') {
      // Energetic two-step command uplink pulse
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(440, now);
      osc.frequency.setValueAtTime(659.25, now + 0.045);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.14);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.095, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.16);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.165);
    } else {
      // Crisp tactical relay tick ('switch')
      osc.type = 'sine';
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(940, now + 0.055);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.065, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.065);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.07);
    }
  } catch {
    // Ignore audio context errors
  }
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
