/**
 * audio.js
 *
 * Synthesizes sound effects using the browser's built-in Web Audio API so no
 * external .mp3/.wav files are required. Audio unlocks automatically on the
 * first user click or key/button interaction.
 */

let audioCtx = null;
let muted = false;
let musicVolume = 0.35;
let musicPaused = false;
let musicSource = null;
let musicGain = null;
let effectsGain = null;
let effectsVolume = 0.8;

function getEffectsBus(ctx) {
  if (!effectsGain) { effectsGain = ctx.createGain(); effectsGain.gain.value = effectsVolume; effectsGain.connect(ctx.destination); }
  return effectsGain;
}
export function setEffectsVolume(value) {
  effectsVolume = Math.max(0, Math.min(1, Number(value) || 0));
  if (effectsGain && audioCtx) effectsGain.gain.setTargetAtTime(effectsVolume, audioCtx.currentTime, 0.05);
}

// An original looping arrangement synthesized once into an AudioBuffer.
// No external music files, network requests, or recurring timers are needed.
function createMusic(ctx) {
  const seconds = 8;
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.floor(seconds * rate), rate);
  const data = buffer.getChannelData(0);
  const melody = [
    220, 261.63, 293.66, 329.63, 293.66, 261.63, 196, 220,
    220, 261.63, 329.63, 392, 329.63, 293.66, 261.63, 196
  ];

  for (let beat = 0; beat < 16; beat++) {
    const start = Math.floor(beat * 0.5 * rate);
    const frequency = melody[beat];
    const duration = Math.floor(0.46 * rate);

    for (let j = 0; j < duration && start + j < data.length; j++) {
      const t = j / rate;
      const envelope = Math.min(1, t * 80) * Math.exp(-t * 6.5);
      data[start + j] +=
        envelope *
        (Math.sin(2 * Math.PI * frequency * t) * 0.12 +
          Math.sin(2 * Math.PI * frequency * 2 * t) * 0.025);

      if (beat % 2 === 0) {
        const drum = Math.exp(-t * 12);
        data[start + j] +=
          Math.sin(2 * Math.PI * (67 * t - 20 * t * t)) * drum * 0.18;
      }
    }
  }

  return buffer;
}

function updateMusicGain() {
  if (musicGain && audioCtx) {
    const level = muted || musicPaused ? 0 : musicVolume;
    musicGain.gain.setTargetAtTime(level, audioCtx.currentTime, 0.08);
  }
}

function startMusic(ctx) {
  if (musicSource) {
    return;
  }
  musicGain = ctx.createGain();
  musicGain.gain.value = 0;
  musicGain.connect(ctx.destination);
  musicSource = ctx.createBufferSource();
  musicSource.buffer = createMusic(ctx);
  musicSource.loop = true;
  musicSource.connect(musicGain);
  musicSource.start();
  updateMusicGain();
}

export function setMusicVolume(value) {
  musicVolume = Math.max(0, Math.min(1, Number(value) || 0));
  updateMusicGain();
}

export function setMusicPaused(value) {
  musicPaused = Boolean(value);
  updateMusicGain();
}

function getAudioContext() {
  if (muted) {
    return null;
  }
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      return null;
    }
    audioCtx = new AudioContextClass();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(function ignoreResumeError() {});
  }
  return audioCtx;
}

export function setAudioMuted(isMuted) {
  muted = Boolean(isMuted);
  updateMusicGain();
}

export function isAudioMuted() {
  return muted;
}

export function unlockAudio() {
  const ctx = getAudioContext();
  if (ctx) {
    startMusic(ctx);
  }
}

/**
 * Plays a deep taiko drum thump for countdown ticks, or a sharper gong/drum on GO!
 */
export function playCountdownSound(isStart) {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = isStart ? "triangle" : "sine";
  osc.frequency.setValueAtTime(isStart ? 240 : 140, now);
  osc.frequency.exponentialRampToValueAtTime(isStart ? 90 : 52, now + 0.25);

  gain.gain.setValueAtTime(0.32, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + (isStart ? 0.45 : 0.28));

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + (isStart ? 0.46 : 0.3));
}

/**
 * Plays a short wind-whoosh + low thump when a wrestler dashes.
 */
export function playDashSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const bufferSize = Math.floor(ctx.sampleRate * 0.16);
  const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize);
  }

  const noise = ctx.createBufferSource();
  noise.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.setValueAtTime(900, now);
  filter.frequency.exponentialRampToValueAtTime(260, now + 0.16);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.24, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(getEffectsBus(ctx));
  noise.start(now);
}

/**
 * Plays a meaty low-end body thud scaled by collision intensity.
 */
export function playCollisionSound(intensity) {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const strength = Math.min(1, Math.max(0.2, intensity));
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(115 + strength * 45, now);
  osc.frequency.exponentialRampToValueAtTime(38, now + 0.14);

  gain.gain.setValueAtTime(0.3 * strength, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.16);
}

/**
 * Plays a dramatic descending gong/drop sound on ring-out.
 */
export function playRingOutSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(220, now);
  osc.frequency.exponentialRampToValueAtTime(55, now + 0.45);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(750, now);

  gain.gain.setValueAtTime(0.2, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.48);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.5);
}

/**
 * Plays a celebratory chord arpeggio when a round or match ends.
 */
export function playVictorySound(isMatchWin) {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const notes = isMatchWin ? [261.63, 329.63, 392.0, 523.25] : [293.66, 369.99, 440.0];
  const now = ctx.currentTime;

  for (let i = 0; i < notes.length; i++) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const start = now + i * 0.08;

    osc.type = "triangle";
    osc.frequency.setValueAtTime(notes[i], start);

    gain.gain.setValueAtTime(0.16, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.45);

    osc.connect(gain);
    gain.connect(getEffectsBus(ctx));
    osc.start(start);
    osc.stop(start + 0.48);
  }
}

/**
 * Plays a deep seismic boom when a wrestler performs a Shiko Stomp.
 */
export function playStompSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(92, now);
  osc.frequency.exponentialRampToValueAtTime(28, now + 0.32);

  gain.gain.setValueAtTime(0.42, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.35);

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.36);
}

/**
 * Plays a quick upward heave whoosh for a belt Grab & Throw.
 */
export function playThrowSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "triangle";
  osc.frequency.setValueAtTime(140, now);
  osc.frequency.exponentialRampToValueAtTime(340, now + 0.16);

  gain.gain.setValueAtTime(0.24, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.19);
}

/**
 * Plays a sharp open-palm slap pop for Tsuppari strikes.
 */
export function playSlapSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "square";
  osc.frequency.setValueAtTime(320, now);
  osc.frequency.exponentialRampToValueAtTime(95, now + 0.065);

  gain.gain.setValueAtTime(0.18, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.075);
}

/**
 * Plays a quick crisp zip sound for a Henka sidestep dodge.
 */
export function playDodgeSound() {
  const ctx = getAudioContext();
  if (!ctx) {
    return;
  }

  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = "sine";
  osc.frequency.setValueAtTime(260, now);
  osc.frequency.exponentialRampToValueAtTime(520, now + 0.11);

  gain.gain.setValueAtTime(0.16, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);

  osc.connect(gain);
  gain.connect(getEffectsBus(ctx));
  osc.start(now);
  osc.stop(now + 0.13);
}
