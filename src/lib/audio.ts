"use client";
/**
 * Musik & efek suara — semuanya disintesis langsung dengan Web Audio API.
 * Tidak ada file audio, jadi tidak ada masalah ukuran/lisensi dan langsung bisa dipakai.
 *
 * Musik:  "lobby" (santai, di menu & dalam room)  |  saat bermain: satu lagu per map
 *   wild_west = Dust & Gunslinger (western klasik, nostalgik, loop 16 birama) | royal_castle = Kingdom of Eternity (orkestra fantasi)
 *   tropical_beach = Beyond the Seven Seas (pirate jig) | neon_arcade = Neon Afterglow (synthwave)
 *   "game" = chillhop cadangan bila map tidak dikenal
 */
import { prefs } from "./client.ts";

export type Track = "lobby" | "game" | "wild_west" | "royal_castle" | "tropical_beach" | "neon_arcade";
export type Sfx =
  | "click" | "card" | "cardOther" | "wild" | "draw" | "pass" | "turn" | "tick" | "uno" | "catch"
  | "skip" | "reverse" | "penalty" | "win" | "lose" | "join" | "leave" | "ready" | "error" | "start" | "chime"
  | "msg" | "throw" | "splat" | "bonk" | "thud" | "slip";

let ctx: AudioContext | null = null;
let master: GainNode;
let musicBus: GainNode;
let sfxBus: GainNode;
let echoIn: GainNode;
let echoDelay: DelayNode;
let noiseBuf: AudioBuffer;
let inited = false;
let unlocked = false;

let want: Track | null = null;
let playing: Track | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let nextTime = 0;
let step = 0;
let switchToken = 0;

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

// ------------------------------------------------------------------ setup

function ensureCtx(): AudioContext | null {
  if (ctx) return ctx;
  try {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    ctx = new AC();
  } catch {
    return null;
  }
  master = ctx.createGain();
  master.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  master.connect(comp).connect(ctx.destination);
  musicBus = ctx.createGain();
  musicBus.gain.value = 0;
  const warm = ctx.createBiquadFilter(); // sedikit meredam highs supaya hangat (lo-fi)
  warm.type = "lowpass";
  warm.frequency.value = 5800;
  musicBus.connect(warm).connect(master);
  // echo (delay) untuk nuansa santai
  echoIn = ctx.createGain();
  echoIn.connect(musicBus);
  echoDelay = ctx.createDelay(1.5);
  echoDelay.delayTime.value = 0.4;
  const fb = ctx.createGain();
  fb.gain.value = 0.36;
  const dl = ctx.createBiquadFilter();
  dl.type = "lowpass";
  dl.frequency.value = 2000;
  const wet = ctx.createGain();
  wet.gain.value = 0.3;
  echoIn.connect(echoDelay);
  echoDelay.connect(dl);
  dl.connect(fb).connect(echoDelay);
  dl.connect(wet).connect(musicBus);
  sfxBus = ctx.createGain();
  sfxBus.connect(master);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  applyVolumes();
  return ctx;
}

function applyVolumes() {
  if (!ctx) return;
  sfxBus.gain.value = prefs.sound() ? prefs.sfxVol() : 0;
}

/** Panggil sekali di sisi klien. Browser butuh interaksi pertama sebelum audio boleh bunyi. */
export function initAudio(): void {
  if (inited || typeof window === "undefined") return;
  inited = true;
  const unlock = () => {
    const c = ensureCtx();
    if (!c) return;
    const go = () => {
      if (c.state === "running") {
        unlocked = true;
        applyMusic();
      }
    };
    c.resume().then(go).catch(() => undefined);
    go();
  };
  for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, unlock, { passive: true });
  // klik tombol UI -> bunyi klik halus
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as HTMLElement | null)?.closest?.("button.btn");
      if (el && !(el as HTMLButtonElement).disabled) sfx("click");
    },
    true,
  );
  // hemat baterai: jeda musik saat tab tidak terlihat
  document.addEventListener("visibilitychange", () => {
    if (!ctx) return;
    if (document.hidden) ctx.suspend().catch(() => undefined);
    else ctx.resume().catch(() => undefined);
  });
}

// ------------------------------------------------------------------ synth primitives

interface ToneOpts {
  type?: OscillatorType;
  vol?: number;
  attack?: number;
  release?: number;
  to?: number; // glide target freq
  lp?: number; // lowpass cutoff
  detune?: number;
  dest?: AudioNode;
}

function tone(freq: number, t: number, dur: number, o: ToneOpts = {}) {
  if (!ctx) return;
  const { type = "sine", vol = 0.2, attack = 0.005, release = 0.08, to, lp, detune = 0, dest = sfxBus } = o;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to) osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
  osc.detune.value = detune;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + attack);
  g.gain.setValueAtTime(vol, Math.max(t + attack, t + dur - release));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur + release);
  let out: AudioNode = osc;
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = lp;
    osc.connect(f);
    out = f;
  }
  out.connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + dur + release + 0.05);
  osc.onended = () => g.disconnect();
}

function noise(t: number, dur: number, vol: number, f: number, type: BiquadFilterType = "bandpass", fTo?: number, dest: AudioNode = sfxBus, q = 1) {
  if (!ctx) return;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const flt = ctx.createBiquadFilter();
  flt.type = type;
  flt.Q.value = q;
  flt.frequency.setValueAtTime(f, t);
  if (fTo) flt.frequency.exponentialRampToValueAtTime(fTo, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + Math.min(0.01, dur / 3));
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(flt).connect(g).connect(dest);
  src.start(t, Math.random() * 0.5);
  src.stop(t + dur + 0.02);
  src.onended = () => g.disconnect();
}

const kick = (t: number, v = 0.55) => {
  tone(120, t, 0.2, { type: "sine", vol: v, to: 44, attack: 0.002, release: 0.05, dest: musicBus });
};
const snare = (t: number, v = 0.16) => {
  noise(t, 0.16, v, 1700, "bandpass", 900, musicBus, 0.6);
  tone(190, t, 0.07, { type: "triangle", vol: v * 0.7, to: 130, dest: musicBus });
};
const hat = (t: number, v = 0.04, open = false) => noise(t, open ? 0.12 : 0.03, v, 8200, "highpass", undefined, musicBus);

/** Piano elektrik hangat (ala Rhodes): nada utama + overtone lembut, meluruh pelan. */
function keys(f: number, t: number, v: number, len = 1.2, dest: AudioNode = musicBus) {
  tone(f, t, 0.05, { type: "sine", vol: v, attack: 0.004, release: len, dest, lp: 2400 });
  tone(f, t, 0.05, { type: "triangle", vol: v * 0.22, attack: 0.004, release: len * 0.6, dest, detune: 6, lp: 1500 });
  tone(f * 2, t, 0.03, { type: "sine", vol: v * 0.2, attack: 0.003, release: len * 0.3, dest });
  tone(f * 4.01, t, 0.01, { type: "sine", vol: v * 0.05, attack: 0.002, release: 0.12, dest });
}

interface Song {
  bpm: number;
  /** dipanggil untuk tiap step 16th; step terus bertambah */
  play: (s: number, t: number, spb: number) => void;
  /** panjang delay echo dalam jumlah step (default 3 = dotted 8th) */
  echo?: number;
}

const rnd = Math.random;
const hum = () => (rnd() - 0.5) * 0.016; // humanize timing

interface Chord {
  bass: number;
  keys: number[];
}
const C = {
  Cmaj9: { bass: 36, keys: [55, 59, 62, 64] },
  Am9: { bass: 33, keys: [55, 59, 60, 64] },
  Dm9: { bass: 38, keys: [53, 57, 60, 64] },
  G13: { bass: 31, keys: [53, 59, 62, 64] },
  Fmaj9: { bass: 41, keys: [57, 60, 64, 67] },
  Em7: { bass: 40, keys: [55, 59, 62, 64] },
  Bm7b5: { bass: 35, keys: [57, 60, 62, 65] },
  E7: { bass: 40, keys: [56, 59, 62, 64] },
} satisfies Record<string, Chord>;

let lastNote = 72;
function lead(chord: Chord, scale: number[], t: number, dur: number, v: number, soft: boolean) {
  const pool = [...chord.keys.map((n) => n + 12), ...scale].filter((n) => Math.abs(n - lastNote) <= 5 && n >= 66 && n <= 86);
  const n = pool.length ? pool[Math.floor(rnd() * pool.length)] : lastNote;
  lastNote = n;
  tone(mtof(n), t, dur, { type: "sine", vol: v, attack: 0.012, release: 0.7, dest: echoIn });
  if (!soft) tone(mtof(n), t, dur, { type: "triangle", vol: v * 0.35, attack: 0.012, release: 0.5, lp: 2200, detune: 4, dest: echoIn });
}

// ---- LOBBY: "sore santai" — lo-fi chill, 76 BPM, I–vi–ii–V
const LOBBY_PROG: Chord[] = [C.Cmaj9, C.Am9, C.Dm9, C.G13, C.Fmaj9, C.Em7, C.Dm9, C.G13];
const LOBBY_SCALE = [67, 69, 71, 72, 74, 76, 77, 79, 81];
const lobby: Song = {
  bpm: 76,
  play(s, t, spb) {
    const bar = Math.floor(s / 16) % LOBBY_PROG.length;
    const st = s % 16;
    const c = LOBBY_PROG[bar];
    const sw = st % 4 === 2 ? spb * 0.55 : 0; // swing
    // piano comping
    if (st === 0 || (st === 6 && rnd() < 0.85) || (st === 10 && rnd() < 0.55) || (st === 14 && rnd() < 0.15)) {
      const vel = 0.04 * (0.8 + rnd() * 0.4);
      c.keys.forEach((n, i) => keys(mtof(n), t + sw + i * 0.014 + hum(), vel, st === 0 ? 2.0 : 1.1));
    }
    // bass hangat
    if (st === 0) tone(mtof(c.bass), t, spb * 5, { type: "sine", vol: 0.24, attack: 0.012, release: 0.3, lp: 320, dest: musicBus });
    if (st === 10 && rnd() < 0.7) tone(mtof(c.bass + 7), t + sw, spb * 3, { type: "sine", vol: 0.16, attack: 0.012, release: 0.2, lp: 320, dest: musicBus });
    // drum lembut
    if (st === 0 || (st === 10 && bar % 2 === 1)) kick(t, 0.4);
    if (st === 4 || st === 12) snare(t, 0.09);
    if (st % 2 === 0) hat(t + sw, 0.02 + rnd() * 0.02, st === 14);
    // kersik vinyl
    if (rnd() < 0.08) noise(t + rnd() * spb, 0.012, 0.022, 4200, "highpass", undefined, musicBus);
    // melodi jarang & mengalir
    if ([0, 3, 6, 8, 11, 14].includes(st) && rnd() < (bar % 2 === 1 ? 0.4 : 0.2)) lead(c, LOBBY_SCALE, t + sw, spb * 3, 0.05, true);
  },
};

// ---- GAME: chillhop groovy, 90 BPM
const GAME_PROG: Chord[] = [C.Am9, C.Dm9, C.G13, C.Cmaj9, C.Fmaj9, C.Bm7b5, C.E7, C.Am9];
const GAME_SCALE = [69, 71, 72, 74, 76, 77, 79, 81, 83];
const game: Song = {
  bpm: 90,
  play(s, t, spb) {
    const bar = Math.floor(s / 16) % GAME_PROG.length;
    const st = s % 16;
    const c = GAME_PROG[bar];
    const sw = st % 4 === 2 ? spb * 0.5 : 0;
    // boom-bap
    if (st === 0 || st === 7 || (st === 10 && bar % 2 === 0) || (st === 15 && rnd() < 0.25)) kick(t + (st === 7 ? sw : 0), 0.6);
    if (st === 4 || st === 12) snare(t, 0.16);
    if (st === 14 && rnd() < 0.3) snare(t, 0.05);
    hat(t + sw, st % 4 === 0 ? 0.05 : 0.025 + rnd() * 0.02, st === 14);
    // bass bergerak
    if (st === 0) tone(mtof(c.bass), t, spb * 5, { type: "sine", vol: 0.26, attack: 0.01, release: 0.2, lp: 360, dest: musicBus });
    if (st === 6) tone(mtof(c.bass + 12), t + sw, spb * 2, { type: "triangle", vol: 0.12, attack: 0.01, release: 0.15, lp: 420, dest: musicBus });
    if (st === 10) tone(mtof(c.bass + 7), t + sw, spb * 3, { type: "sine", vol: 0.2, attack: 0.01, release: 0.2, lp: 360, dest: musicBus });
    if (st === 14 && rnd() < 0.6) tone(mtof(c.bass + 5), t + sw, spb * 1.5, { type: "sine", vol: 0.14, attack: 0.01, release: 0.1, lp: 360, dest: musicBus });
    // piano syncopated
    if (st === 0 || st === 3 || st === 6 || (st === 10 && rnd() < 0.8) || (st === 13 && rnd() < 0.5)) {
      const vel = 0.04 * (0.85 + rnd() * 0.3);
      c.keys.forEach((n, i) => keys(mtof(n), t + sw + i * 0.012 + hum(), vel, st === 0 ? 1.5 : 0.8));
    }
    if (rnd() < 0.05) noise(t + rnd() * spb, 0.012, 0.02, 4200, "highpass", undefined, musicBus);
    // lead
    if ([0, 2, 3, 6, 8, 10, 11, 14].includes(st) && rnd() < (bar % 2 === 1 ? 0.5 : 0.3)) lead(c, GAME_SCALE, t + sw, spb * 2.5, 0.055, false);
  },
};


// ------------------------------------------------------------------ instrumen tambahan (musik tiap map)

interface VoiceOpts {
  type?: OscillatorType;
  vol?: number;
  attack?: number;
  release?: number;
  lp?: number;
  /** [kecepatan Hz, kedalaman cent, jeda awal detik] */
  vib?: [number, number, number];
  breath?: number;
  detune?: number;
  from?: number; // portamento dari frekuensi ini
  dest?: AudioNode;
}

/** Suara bernada panjang: harmonika, biola, flute, cello, horn, synth lead, dsb. */
function voice(freq: number, t: number, dur: number, o: VoiceOpts = {}) {
  if (!ctx) return;
  const { type = "sawtooth", vol = 0.05, attack = 0.03, release = 0.12, lp, vib, breath = 0, detune = 0, from, dest = musicBus } = o;
  const end = t + dur + release;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.detune.value = detune;
  osc.frequency.setValueAtTime(from ?? freq, t);
  if (from) osc.frequency.exponentialRampToValueAtTime(freq, t + Math.min(0.09, dur * 0.4));
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(vol, t + attack);
  g.gain.setValueAtTime(vol, Math.max(t + attack, t + dur));
  g.gain.exponentialRampToValueAtTime(0.0001, end);
  let node: AudioNode = osc;
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = "lowpass";
    f.frequency.value = lp;
    node.connect(f);
    node = f;
  }
  node.connect(g).connect(dest);
  if (vib) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = vib[0];
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.linearRampToValueAtTime(vib[1], t + vib[2] + 0.25);
    lfo.connect(lg).connect(osc.detune);
    lfo.start(t);
    lfo.stop(end + 0.05);
  }
  osc.start(t);
  osc.stop(end + 0.05);
  osc.onended = () => g.disconnect();
  if (breath > 0) noise(t, Math.min(dur, 0.35), vol * breath, freq * 2, "bandpass", undefined, dest, 2.5);
}

interface PluckOpts {
  len?: number;
  bright?: number;
  type?: OscillatorType;
  dest?: AudioNode;
  body?: boolean;
}
/** Petikan senar (gitar, banjo, harpa): nada terang di awal lalu cepat meredup. */
function pluck(f: number, t: number, v: number, o: PluckOpts = {}) {
  if (!ctx) return;
  const { len = 0.5, bright = 6, type = "sawtooth", dest = musicBus, body = true } = o;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.value = f;
  const flt = ctx.createBiquadFilter();
  flt.type = "lowpass";
  flt.Q.value = 1.2;
  flt.frequency.setValueAtTime(Math.min(9000, f * bright), t);
  flt.frequency.exponentialRampToValueAtTime(Math.max(300, f * 1.3), t + len * 0.7);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(v, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  osc.connect(flt).connect(g).connect(dest);
  osc.start(t);
  osc.stop(t + len + 0.05);
  osc.onended = () => g.disconnect();
  if (body) tone(f, t, 0.02, { type: "triangle", vol: v * 0.6, attack: 0.003, release: len * 0.8, dest });
}
function strum(notes: number[], t: number, v: number, o: PluckOpts & { gap?: number; up?: boolean } = {}) {
  const { gap = 0.014, up = false, ...rest } = o;
  (up ? [...notes].reverse() : notes).forEach((n, i) => pluck(mtof(n), t + i * gap, v, rest));
}
const jingle = (t: number, v: number) => {
  noise(t, 0.07, v, 7500, "highpass", undefined, musicBus);
  noise(t + 0.014, 0.06, v * 0.7, 10000, "highpass", undefined, musicBus);
};
const hoof = (t: number, v: number) => {
  tone(260, t, 0.05, { type: "sine", vol: v, to: 120, attack: 0.002, release: 0.04, dest: musicBus });
  noise(t, 0.05, v * 0.6, 1400, "bandpass", 800, musicBus, 2);
};
const timp = (t: number, v = 0.22) => {
  tone(100, t, 0.45, { type: "sine", vol: v, to: 58, attack: 0.004, release: 0.35, dest: musicBus });
  noise(t, 0.08, v * 0.35, 220, "lowpass", undefined, musicBus);
};
function accordion(notes: number[], t: number, d: number, v: number) {
  for (const n of notes) {
    const f = mtof(n);
    voice(f, t, d, { type: "square", vol: v, attack: 0.015, release: 0.05, lp: 2000, detune: -9 });
    voice(f, t, d, { type: "sawtooth", vol: v * 0.6, attack: 0.015, release: 0.05, lp: 2400, detune: 9, vib: [5.5, 6, 0.1] });
  }
}

type Note = [step: number, midi: number, len: number];
function phrase(notes: Note[] | undefined, st: number, t: number, spb: number, fn: (midi: number, t: number, dur: number) => void) {
  if (!notes) return;
  for (const [s0, n, len] of notes) if (s0 === st) fn(n, t, len * spb);
}

// ---- WILD WEST — "Dust & Gunslinger": lagu orisinal bernuansa western klasik yang nostalgik.
// 16 birama, A minor/C major, 92 BPM. Tema melodi tetap (bukan acak) dan akhir E7 -> Am menyambung mulus ke awal, jadi enak di-loop.
const WG = {
  Am: { bass: 45, fifth: 52, gtr: [52, 57, 60, 64] },
  C: { bass: 48, fifth: 43, gtr: [52, 55, 60, 64] },
  F: { bass: 41, fifth: 48, gtr: [48, 53, 57, 60] },
  G: { bass: 43, fifth: 50, gtr: [50, 55, 59, 62] },
  E7: { bass: 40, fifth: 47, gtr: [47, 52, 56, 59] },
};
const WEST_PROG = [
  WG.Am, WG.F, WG.C, WG.G, WG.Am, WG.F, WG.E7, WG.Am, // A: tema (siulan)
  WG.C, WG.G, WG.Am, WG.F, WG.C, WG.G, WG.F, WG.E7, // B: lebih terang (harmonika / biola)
];
const WEST_MEL: Note[][] = [
  [[0, 76, 6], [6, 74, 2], [8, 72, 4], [12, 69, 4]],
  [[0, 72, 6], [6, 69, 2], [8, 72, 4], [12, 77, 4]],
  [[0, 76, 6], [6, 72, 2], [8, 79, 4], [12, 76, 4]],
  [[0, 74, 6], [6, 71, 2], [8, 74, 8]],
  [[0, 76, 6], [6, 74, 2], [8, 72, 4], [12, 69, 4]],
  [[0, 77, 6], [6, 76, 2], [8, 74, 4], [12, 72, 4]],
  [[0, 71, 4], [4, 74, 2], [6, 76, 2], [8, 80, 6], [14, 76, 2]],
  [[0, 69, 12]],
  [[0, 79, 4], [4, 76, 2], [6, 72, 2], [8, 76, 4], [12, 79, 4]],
  [[0, 79, 4], [4, 74, 2], [6, 71, 2], [8, 74, 4], [12, 79, 4]],
  [[0, 76, 4], [4, 81, 4], [8, 79, 4], [12, 76, 4]],
  [[0, 77, 4], [4, 72, 2], [6, 77, 2], [8, 81, 6], [14, 79, 2]],
  [[0, 79, 4], [4, 76, 2], [6, 72, 2], [8, 76, 4], [12, 79, 4]],
  [[0, 74, 4], [4, 79, 2], [6, 83, 2], [8, 79, 8]],
  [[0, 77, 4], [4, 76, 2], [6, 74, 2], [8, 72, 6], [14, 74, 2]],
  [[0, 76, 4], [4, 80, 4], [8, 83, 2], [10, 81, 2], [12, 80, 2], [14, 76, 2]],
];
const FINGER = [0, 2, 1, 3, 2, 3, 1, 2]; // pola petikan jari (arpeggio) tiap 8th
const whistle = (f: number, t: number, d: number) => {
  voice(f, t, d, { type: "sine", vol: 0.07, attack: 0.07, release: 0.25, vib: [5, 22, 0.2], breath: 0.18, dest: echoIn });
  voice(f * 2, t, d, { type: "sine", vol: 0.008, attack: 0.09, release: 0.2, dest: echoIn });
};
const harmonica = (f: number, t: number, d: number) => {
  voice(f, t, d, { type: "sawtooth", vol: 0.04, attack: 0.04, release: 0.1, lp: 3200, vib: [5.2, 14, 0.15], breath: 0.5, dest: echoIn });
  voice(f, t, d, { type: "square", vol: 0.02, attack: 0.05, release: 0.1, lp: 2400, detune: 5, dest: echoIn });
};
const fiddle = (f: number, t: number, d: number, v = 0.05) => {
  voice(f, t, d, { type: "sawtooth", vol: v, attack: 0.05, release: 0.15, lp: 3000, vib: [6, 18, 0.25], dest: echoIn });
  voice(f, t, d, { type: "sawtooth", vol: v * 0.6, attack: 0.06, release: 0.15, lp: 2600, detune: 7, dest: echoIn });
};
const west: Song = {
  bpm: 92,
  echo: 4,
  play(s, t, spb) {
    const bar = Math.floor(s / 16) % 16;
    const loop = Math.floor(s / 256);
    const st = s % 16;
    const c = WEST_PROG[bar];
    const B = bar >= 8; // bagian B: lebih ramai
    // lonceng jauh + angin gurun di awal tiap bagian
    if (st === 0 && (bar === 0 || bar === 8)) {
      tone(mtof(93), t, 0.05, { type: "sine", vol: 0.02, attack: 0.004, release: 2.6, dest: echoIn });
      noise(t, spb * 28, 0.014, 400, "bandpass", 1100, musicBus, 0.8);
    }
    // bass tegak
    if (st === 0) tone(mtof(c.bass), t, spb * 7, { type: "triangle", vol: 0.2, attack: 0.012, release: 0.2, lp: 420, dest: musicBus });
    if (st === 8) tone(mtof(c.fifth), t, spb * 7, { type: "triangle", vol: 0.15, attack: 0.012, release: 0.2, lp: 420, dest: musicBus });
    // gitar akustik: petikan jari yang hangat
    if (st % 2 === 0) pluck(mtof(c.gtr[FINGER[st / 2]]), t + hum(), st % 8 === 0 ? 0.045 : 0.032, { len: 0.9, bright: 4 });
    // bagian B: strum boom-chick + tamborin + derap kuda di akhir
    if (B && (st === 4 || st === 12)) {
      strum(c.gtr, t, 0.026, { len: 0.5, bright: 5 });
      jingle(t, 0.035);
    }
    if (bar >= 12 && (st === 3 || st === 4 || st === 11 || st === 12)) hoof(t, st === 4 || st === 12 ? 0.045 : 0.03);
    // perkusi lembut: kick pelan + sikat (brush)
    if (st === 0 || st === 8) kick(t, B ? 0.24 : 0.18);
    if (st % 2 === 0) noise(t, st === 4 || st === 12 ? 0.12 : 0.05, st === 4 || st === 12 ? 0.03 : 0.011, 3500, "bandpass", undefined, musicBus, 0.7);
    // melodi tema: siulan -> harmonika, putaran berikutnya bertukar peran
    const lead = !B ? (loop % 2 === 0 ? whistle : harmonica) : loop % 2 === 0 ? harmonica : fiddle;
    phrase(WEST_MEL[bar], st, t, spb, (n, tt, d) => lead(mtof(n), tt, d * 0.94));
  },
};

// ---- MEDIEVAL KINGDOM — "Kingdom of Eternity": epic fantasy orchestral, D minor, 88 BPM
const MK = {
  Dm: { bass: 38, pad: [57, 62, 65, 69], arp: [50, 57, 62, 65, 69] },
  Bb: { bass: 34, pad: [58, 62, 65, 70], arp: [46, 53, 58, 62, 65] },
  F: { bass: 41, pad: [57, 60, 65, 69], arp: [53, 57, 60, 65, 69] },
  C: { bass: 36, pad: [55, 60, 64, 67], arp: [48, 55, 60, 64, 67] },
  Gm: { bass: 43, pad: [58, 62, 67, 70], arp: [43, 50, 55, 58, 62] },
  A: { bass: 33, pad: [57, 61, 64, 69], arp: [45, 52, 57, 61, 64] },
};
const MK_PROG = [MK.Dm, MK.Bb, MK.F, MK.C, MK.Dm, MK.Gm, MK.A, MK.Dm];
const MK_MEL: Note[][] = [
  [[0, 74, 6], [6, 77, 2], [8, 81, 4], [12, 79, 2], [14, 77, 2]],
  [[0, 77, 4], [4, 74, 4], [8, 70, 4], [12, 74, 4]],
  [[0, 72, 4], [4, 77, 2], [6, 81, 2], [8, 81, 6], [14, 79, 2]],
  [[0, 79, 4], [4, 76, 2], [6, 72, 2], [8, 76, 4], [12, 79, 4]],
  [[0, 81, 6], [6, 79, 2], [8, 77, 4], [12, 74, 4]],
  [[0, 74, 4], [4, 77, 2], [6, 79, 2], [8, 82, 4], [12, 79, 4]],
  [[0, 81, 4], [4, 76, 2], [6, 73, 2], [8, 76, 4], [12, 73, 4]],
  [[0, 74, 12]],
];
const ARP_SEQ = [0, 1, 2, 3, 4, 3, 2, 1];
const flute = (f: number, t: number, d: number) => {
  voice(f, t, d, { type: "sine", vol: 0.07, attack: 0.06, release: 0.12, vib: [5, 10, 0.3], breath: 0.5, dest: echoIn });
  voice(f * 2, t, d, { type: "sine", vol: 0.012, attack: 0.08, release: 0.1, dest: echoIn });
};
const violin = (f: number, t: number, d: number) => {
  voice(f, t, d, { type: "sawtooth", vol: 0.05, attack: 0.09, release: 0.2, lp: 2600, vib: [5.5, 16, 0.3], dest: echoIn });
  voice(f, t, d, { type: "sawtooth", vol: 0.03, attack: 0.1, release: 0.2, lp: 2200, detune: 8, dest: echoIn });
};
const medieval: Song = {
  bpm: 88,
  echo: 4,
  play(s, t, spb) {
    const bar = Math.floor(s / 16) % 8;
    const loop = Math.floor(s / 128);
    const st = s % 16;
    const c = MK_PROG[bar];
    if (st === 0) {
      // cello + dasar, string section, horn
      voice(mtof(c.bass + 12), t, spb * 14, { type: "sawtooth", vol: 0.05, attack: 0.3, release: 0.5, lp: 900, vib: [5, 10, 0.4] });
      tone(mtof(c.bass), t, spb * 15, { type: "sine", vol: 0.12, attack: 0.15, release: 0.5, lp: 220, dest: musicBus });
      for (const n of c.pad) {
        voice(mtof(n), t, spb * 15, { type: "sawtooth", vol: 0.012, attack: 0.6, release: 0.9, lp: 1600, detune: -7 });
        voice(mtof(n), t, spb * 15, { type: "sawtooth", vol: 0.012, attack: 0.6, release: 0.9, lp: 1600, detune: 7 });
      }
      if (bar % 2 === 0) voice(mtof(c.pad[0]), t, spb * 10, { type: "sawtooth", vol: 0.06, attack: 0.28, release: 0.5, lp: 800, vib: [4.5, 6, 0.5] });
      if (bar === 0 || bar === 4) timp(t, 0.22);
    }
    if ((bar === 3 || bar === 7) && (st === 12 || st === 14)) timp(t, 0.16);
    // harpa: arpeggio 8th
    if (st % 2 === 0) pluck(mtof(c.arp[ARP_SEQ[st / 2]] + 12), t + hum(), st === 0 ? 0.06 : 0.045, { len: 1.1, bright: 5, type: "triangle", dest: echoIn });
    // melodi: flute, lalu biola di putaran berikutnya
    phrase(MK_MEL[bar], st, t, spb, (n, tt, d) => (loop % 2 === 0 ? flute(mtof(n), tt, d * 0.95) : violin(mtof(n), tt, d * 0.98)));
  },
};

// ---- PIRATE ISLAND — "Beyond the Seven Seas": sea shanty / jig 6/8, E minor (bar = 12 step 16th)
const PG = {
  Em: { bass: 40, fifth: 47, chord: [52, 59, 64, 67], gtr: [52, 55, 59, 64] },
  D: { bass: 38, fifth: 45, chord: [50, 57, 62, 66], gtr: [50, 54, 57, 62] },
  C: { bass: 36, fifth: 43, chord: [52, 55, 60, 64], gtr: [48, 52, 55, 60] },
  B7: { bass: 35, fifth: 42, chord: [47, 51, 54, 57], gtr: [47, 51, 54, 59] },
};
const PI_PROG = [PG.Em, PG.D, PG.Em, PG.D, PG.C, PG.D, PG.Em, PG.B7];
const PI_MEL: Note[][] = [
  [[0, 76, 2], [2, 79, 2], [4, 83, 2], [6, 81, 3], [9, 79, 3]],
  [[0, 78, 2], [2, 81, 2], [4, 78, 2], [6, 76, 2], [8, 74, 4]],
  [[0, 76, 2], [2, 83, 2], [4, 81, 2], [6, 79, 2], [8, 76, 2], [10, 79, 2]],
  [[0, 78, 2], [2, 74, 2], [4, 78, 2], [6, 81, 3], [9, 78, 3]],
  [[0, 76, 2], [2, 79, 2], [4, 84, 2], [6, 83, 2], [8, 79, 2], [10, 76, 2]],
  [[0, 78, 2], [2, 81, 2], [4, 81, 2], [6, 78, 3], [9, 74, 3]],
  [[0, 76, 2], [2, 79, 2], [4, 83, 2], [6, 81, 2], [8, 79, 2], [10, 83, 2]],
  [[0, 83, 2], [2, 81, 2], [4, 78, 2], [6, 75, 3], [9, 78, 3]],
];
const brass = (notes: number[], t: number, d: number, v: number) => {
  for (const n of notes) voice(mtof(n + 12), t, d, { type: "sawtooth", vol: v, attack: 0.02, release: 0.08, lp: 1600 });
};
const pirate: Song = {
  bpm: 168,
  echo: 3,
  play(s, t, spb) {
    const bar = Math.floor(s / 12) % 8;
    const st = s % 12;
    const c = PI_PROG[bar];
    // oom-pah akordeon
    if (st === 0) tone(mtof(c.bass), t, spb * 4.5, { type: "triangle", vol: 0.24, attack: 0.008, release: 0.1, lp: 420, dest: musicBus });
    if (st === 6) tone(mtof(c.fifth), t, spb * 4.5, { type: "triangle", vol: 0.19, attack: 0.008, release: 0.1, lp: 420, dest: musicBus });
    if (st === 2 || st === 4 || st === 8 || st === 10) accordion(c.chord.slice(1), t, spb * 1.6, 0.017);
    // gitar akustik
    if (st === 0 || st === 6) strum(c.gtr, t + hum(), 0.03, { len: 0.4, bright: 5 });
    if (st === 4 || st === 10) strum(c.gtr.slice(1), t + hum(), 0.02, { up: true, gap: 0.01, len: 0.28 });
    // drum: bass drum di 1 & 4, snare ringan, shaker
    if (st === 0 || st === 6) kick(t, st === 0 ? 0.5 : 0.4);
    if (st === 4 || st === 10) snare(t, 0.07);
    if (st % 2 === 0) hat(t, st === 0 || st === 6 ? 0.035 : 0.02);
    // brass stab
    if ((bar === 0 || bar === 4) && st === 0) brass(c.chord.slice(0, 3), t, spb * 3, 0.02);
    if (bar === 7 && (st === 6 || st === 9)) brass(c.chord.slice(0, 3), t, spb * 2.4, 0.022);
    // biola jig
    phrase(PI_MEL[bar], st, t, spb, (n, tt, d) => fiddle(mtof(n), tt, d * 0.9, 0.055));
  },
};

// ---- CYBERPUNK CITY — "Neon Afterglow": synthwave, C minor, 112 BPM
const CYCH = {
  Cm: { r: 36, pad: [55, 60, 63, 67] },
  Ab: { r: 32, pad: [56, 60, 63, 68] },
  Eb: { r: 39, pad: [55, 58, 63, 67] },
  Bb: { r: 34, pad: [58, 62, 65, 70] },
  Fm: { r: 29, pad: [56, 60, 65, 68] },
  G: { r: 31, pad: [55, 59, 62, 67] },
};
const CY_PROG = [CYCH.Cm, CYCH.Ab, CYCH.Eb, CYCH.Bb, CYCH.Cm, CYCH.Ab, CYCH.Fm, CYCH.G];
const CY_LEAD: Note[][] = [
  [[0, 79, 4], [4, 75, 2], [6, 77, 2], [8, 79, 4], [12, 82, 4]],
  [[0, 80, 4], [4, 79, 2], [6, 75, 2], [8, 72, 8]],
  [[0, 77, 4], [4, 80, 2], [6, 84, 2], [8, 82, 4], [12, 80, 4]],
  [[0, 79, 6], [6, 83, 2], [8, 86, 2], [10, 83, 2], [12, 79, 4]],
];
const ARP_PAT = [0, 1, 2, 3, 2, 1, 3, 2, 0, 1, 2, 3, 2, 1, 3, 2];
const cyber: Song = {
  bpm: 112,
  echo: 3,
  play(s, t, spb) {
    const bar = Math.floor(s / 16) % 8;
    const loop = Math.floor(s / 128);
    const st = s % 16;
    const c = CY_PROG[bar];
    // drum elektronik: four-on-the-floor
    if (st % 4 === 0) kick(t, 0.55);
    if (st === 4 || st === 12) {
      snare(t, 0.12);
      noise(t, 0.3, 0.045, 2200, "bandpass", 1200, musicBus, 0.7);
    }
    if (st % 4 === 2) hat(t, 0.04, true);
    else hat(t, st % 2 === 0 ? 0.028 : 0.016);
    // bass synth 16th berdenyut
    tone(mtof(c.r + (st % 4 === 3 ? 12 : 0)), t, spb * 0.9, { type: "sawtooth", vol: st % 4 === 0 ? 0.0 : 0.12, attack: 0.003, release: 0.03, lp: 520, dest: musicBus });
    if (st === 0) tone(mtof(c.r), t, spb * 3.6, { type: "sine", vol: 0.2, attack: 0.005, release: 0.1, lp: 200, dest: musicBus });
    // pad ambient
    if (st === 0) {
      for (const n of c.pad) {
        voice(mtof(n), t, spb * 15, { type: "sawtooth", vol: 0.012, attack: 0.5, release: 1, lp: 1300, detune: -8 });
        voice(mtof(n), t, spb * 15, { type: "sawtooth", vol: 0.012, attack: 0.5, release: 1, lp: 1300, detune: 8 });
      }
    }
    // arpeggio neon
    voice(mtof(c.pad[ARP_PAT[st] % 4] + 12), t, spb * 0.8, { type: "square", vol: st % 4 === 0 ? 0.034 : 0.024, attack: 0.002, release: 0.05, lp: 2600, dest: echoIn });
    // lead synth: separuh akhir tiap loop, seluruh loop di putaran ganjil
    const lead = bar >= 4 ? CY_LEAD[bar - 4] : loop % 2 === 1 && bar < 2 ? CY_LEAD[bar] : undefined;
    phrase(lead, st, t, spb, (n, tt, d) => {
      const f = mtof(n);
      voice(f, tt, d * 0.95, { type: "sawtooth", vol: 0.045, attack: 0.01, release: 0.2, lp: 3600, vib: [5.5, 12, 0.2], from: f * 0.94, dest: echoIn });
      voice(f, tt, d * 0.95, { type: "square", vol: 0.02, attack: 0.01, release: 0.2, lp: 2800, detune: 6, dest: echoIn });
    });
  },
};

const SONGS: Record<Track, Song> = { lobby, game, wild_west: west, royal_castle: medieval, tropical_beach: pirate, neon_arcade: cyber };

function startSong(track: Track) {
  if (!ctx) return;
  playing = track;
  step = 0;
  nextTime = ctx.currentTime + 0.08;
  const song = SONGS[track];
  const spb = 60 / song.bpm / 4; // detik per 16th
  echoDelay.delayTime.value = spb * (song.echo ?? 3); // default dotted 8th
  const vol = prefs.musicVol();
  musicBus.gain.cancelScheduledValues(ctx.currentTime);
  musicBus.gain.setValueAtTime(0.0001, ctx.currentTime);
  musicBus.gain.linearRampToValueAtTime(vol, ctx.currentTime + 0.6);
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (!ctx) return;
    while (nextTime < ctx.currentTime + 0.15) {
      song.play(step, nextTime, spb);
      nextTime += spb;
      step++;
    }
  }, 35);
}

function stopSong(fade = 0.35) {
  if (!ctx) return;
  musicBus.gain.cancelScheduledValues(ctx.currentTime);
  musicBus.gain.setValueAtTime(musicBus.gain.value, ctx.currentTime);
  musicBus.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + fade);
  const tk = ++switchToken;
  setTimeout(() => {
    if (tk !== switchToken) return;
    if (timer) clearInterval(timer);
    timer = null;
    playing = null;
  }, fade * 1000 + 30);
}

function applyMusic() {
  if (!ctx || !unlocked) return;
  const shouldPlay = want && prefs.music();
  if (!shouldPlay) {
    if (playing) stopSong(0.25);
    return;
  }
  if (playing === want) {
    ++switchToken; // batalkan stop/crossfade yang masih tertunda
    musicBus.gain.cancelScheduledValues(ctx.currentTime);
    musicBus.gain.setTargetAtTime(prefs.musicVol(), ctx.currentTime, 0.05);
    return;
  }
  const target = want!;
  if (playing) {
    // crossfade: fade out lagu lama, lalu mulai lagu baru
    const tk = ++switchToken;
    musicBus.gain.cancelScheduledValues(ctx.currentTime);
    musicBus.gain.setValueAtTime(musicBus.gain.value, ctx.currentTime);
    musicBus.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    setTimeout(() => {
      if (tk !== switchToken) return;
      if (timer) clearInterval(timer);
      timer = null;
      if (want === target && prefs.music()) startSong(target);
      else playing = null;
    }, 430);
  } else {
    ++switchToken;
    startSong(target);
  }
}

/** Pilih lagu latar. Aman dipanggil berulang dengan nilai yang sama. */
export function setTrack(track: Track | null): void {
  want = track;
  applyMusic();
}

export function refreshAudioPrefs(): void {
  applyVolumes();
  applyMusic();
}

// ------------------------------------------------------------------ SFX

/** `delay` dalam detik — dipakai untuk menyusun beberapa bunyi berurutan. */
export function sfx(name: Sfx, delay = 0): void {
  const c = ctx;
  if (!c || !unlocked || !prefs.sound() || c.state !== "running") return;
  const t = c.currentTime + 0.005 + delay;
  switch (name) {
    case "click":
      tone(1100, t, 0.03, { type: "triangle", vol: 0.12, release: 0.03 });
      break;
    case "card": // kartu dilempar ke meja
      noise(t, 0.09, 0.5, 2600, "bandpass", 900, sfxBus, 0.8);
      tone(320, t, 0.07, { type: "triangle", vol: 0.25, to: 180 });
      break;
    case "cardOther":
      noise(t, 0.08, 0.3, 2200, "bandpass", 800, sfxBus, 0.8);
      tone(260, t, 0.06, { type: "triangle", vol: 0.14, to: 160 });
      break;
    case "wild": // sparkle naik
      noise(t, 0.08, 0.3, 2600, "bandpass", 900);
      [72, 76, 79, 84, 88, 91].forEach((n, i) => tone(mtof(n), t + i * 0.045, 0.18, { type: "sine", vol: 0.13, release: 0.2 }));
      break;
    case "draw": // ambil kartu: dua gesekan
      noise(t, 0.12, 0.35, 1400, "bandpass", 3200, sfxBus, 0.6);
      noise(t + 0.09, 0.1, 0.28, 1800, "bandpass", 3600, sfxBus, 0.6);
      break;
    case "pass":
      tone(520, t, 0.06, { type: "triangle", vol: 0.14, to: 380 });
      break;
    case "turn": // giliran kamu: bel dua nada
      tone(mtof(88), t, 0.35, { type: "sine", vol: 0.2, release: 0.3 });
      tone(mtof(93), t + 0.11, 0.5, { type: "sine", vol: 0.2, release: 0.4 });
      tone(mtof(100), t + 0.11, 0.3, { type: "sine", vol: 0.05, release: 0.3 });
      break;
    case "tick":
      tone(1400, t, 0.03, { type: "square", vol: 0.1, release: 0.03, lp: 2400 });
      break;
    case "uno": // fanfare "UNO!"
      [60, 64, 67, 72].forEach((n, i) => tone(mtof(n), t + i * 0.07, 0.14, { type: "square", vol: 0.11, release: 0.08, lp: 3200 }));
      [72, 76, 79, 84].forEach((n) => tone(mtof(n), t + 0.3, 0.45, { type: "triangle", vol: 0.1, release: 0.3 }));
      break;
    case "catch": // tertangkap!
      tone(900, t, 0.18, { type: "sawtooth", vol: 0.12, to: 220, lp: 2400 });
      noise(t, 0.06, 0.4, 3000, "highpass");
      tone(180, t + 0.14, 0.2, { type: "square", vol: 0.12, release: 0.1, lp: 900 });
      break;
    case "skip":
      tone(500, t, 0.09, { type: "square", vol: 0.1, to: 300, lp: 2200 });
      tone(300, t + 0.1, 0.14, { type: "square", vol: 0.1, to: 140, lp: 1600 });
      break;
    case "reverse": // whoosh naik-turun
      noise(t, 0.28, 0.4, 500, "bandpass", 3500, sfxBus, 1.5);
      noise(t + 0.26, 0.28, 0.4, 3500, "bandpass", 500, sfxBus, 1.5);
      tone(300, t, 0.28, { type: "sine", vol: 0.12, to: 900 });
      tone(900, t + 0.26, 0.28, { type: "sine", vol: 0.12, to: 300 });
      break;
    case "penalty": // +2 / +4
      tone(230, t, 0.32, { type: "sawtooth", vol: 0.16, to: 90, lp: 900 });
      tone(233, t, 0.32, { type: "sawtooth", vol: 0.12, to: 92, lp: 900, detune: 18 });
      noise(t, 0.1, 0.25, 600, "lowpass");
      break;
    case "win": // jingle kemenangan
      [60, 64, 67, 72, 76, 79, 84].forEach((n, i) => {
        tone(mtof(n), t + i * 0.09, 0.2, { type: "triangle", vol: 0.16, release: 0.15 });
        tone(mtof(n + 12), t + i * 0.09, 0.16, { type: "sine", vol: 0.05, release: 0.12 });
      });
      [72, 76, 79, 84].forEach((n) => tone(mtof(n), t + 0.7, 1.1, { type: "triangle", vol: 0.12, release: 0.7, attack: 0.01 }));
      noise(t + 0.7, 0.5, 0.15, 6000, "highpass");
      break;
    case "lose":
      [67, 64, 60, 55].forEach((n, i) => tone(mtof(n), t + i * 0.2, 0.32, { type: "triangle", vol: 0.14, release: 0.25, lp: 1800 }));
      break;
    case "join":
      tone(mtof(76), t, 0.12, { type: "sine", vol: 0.14 });
      tone(mtof(83), t + 0.09, 0.2, { type: "sine", vol: 0.14, release: 0.15 });
      break;
    case "leave":
      tone(mtof(83), t, 0.12, { type: "sine", vol: 0.12 });
      tone(mtof(74), t + 0.09, 0.2, { type: "sine", vol: 0.12, release: 0.15 });
      break;
    case "ready":
      tone(660, t, 0.07, { type: "sine", vol: 0.14, to: 880 });
      break;
    case "error":
      tone(150, t, 0.14, { type: "square", vol: 0.12, release: 0.05, lp: 700 });
      tone(120, t + 0.12, 0.16, { type: "square", vol: 0.12, release: 0.05, lp: 700 });
      break;
    case "start": // game dimulai
      noise(t, 0.35, 0.3, 400, "bandpass", 4000, sfxBus, 1.2);
      [60, 67, 72].forEach((n, i) => tone(mtof(n), t + 0.28 + i * 0.07, 0.4, { type: "square", vol: 0.1, release: 0.25, lp: 3000 }));
      break;
    case "msg":
      tone(mtof(88), t, 0.07, { type: "sine", vol: 0.1, release: 0.08 });
      tone(mtof(95), t + 0.06, 0.1, { type: "sine", vol: 0.1, release: 0.12 });
      break;
    case "throw": // wuss
      noise(t, 0.28, 0.35, 500, "bandpass", 2600, sfxBus, 1.2);
      tone(260, t, 0.26, { type: "sine", vol: 0.1, to: 720 });
      break;
    case "splat":
      noise(t, 0.2, 0.55, 1000, "lowpass", 300);
      tone(170, t, 0.13, { type: "sine", vol: 0.28, to: 60 });
      noise(t + 0.04, 0.14, 0.3, 2600, "bandpass", 500);
      break;
    case "bonk": // kartun
      tone(540, t, 0.12, { type: "square", vol: 0.14, to: 180, lp: 1500 });
      noise(t, 0.05, 0.4, 1500, "bandpass");
      tone(900, t + 0.05, 0.22, { type: "sine", vol: 0.08, to: 480 });
      break;
    case "thud":
      tone(95, t, 0.28, { type: "sine", vol: 0.45, to: 38 });
      noise(t, 0.09, 0.35, 320, "lowpass");
      tone(330, t + 0.08, 0.2, { type: "triangle", vol: 0.1, to: 140 });
      break;
    case "slip": // terpeleset
      tone(1300, t, 0.45, { type: "sine", vol: 0.12, to: 200 });
      tone(1310, t, 0.45, { type: "triangle", vol: 0.05, to: 210 });
      tone(90, t + 0.5, 0.22, { type: "sine", vol: 0.35, to: 40 });
      noise(t + 0.5, 0.08, 0.3, 320, "lowpass");
      break;
    case "chime": // arena terpilih
      [84, 88, 91, 96].forEach((n, i) => tone(mtof(n), t + i * 0.07, 0.5, { type: "sine", vol: 0.12, release: 0.4 }));
      break;
  }
}
