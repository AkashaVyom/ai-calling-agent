import { serverUrl } from './api';

/*
 * Dhwani's own tunes. They are original melodies, played by the code below, so there are no music files
 * and no copyright questions. A shop can also upload its own music.
 */

export const TUNES = [
  { id: 'veena', name: 'Morning veena' },
  { id: 'flute', name: 'River flute' },
  { id: 'bells', name: 'Temple bells' },
  { id: 'piano', name: 'Soft piano' },
  { id: 'sitar', name: 'Evening sitar' },
  { id: 'classic', name: 'Classic phone ring' },
] as const;
type TuneId = (typeof TUNES)[number]['id'];

const RATE = 24_000;
const SA = 146.83; // The home note, D
const hz = (semitones: number) => SA * 2 ** (semitones / 12);

type Voice = (out: Float32Array, start: number, freq: number, seconds: number, volume: number) => void;

/** Adds a sound into a loop. The tail wraps to the beginning, so the loop has no click or gap. */
function add(out: Float32Array, start: number, length: number, sample: (i: number, t: number) => number): void {
  const from = Math.round(start * RATE);
  const count = Math.round(length * RATE);
  for (let i = 0; i < count; i += 1) {
    const at = (from + i) % out.length;
    out[at] = out[at]! + sample(i, i / RATE);
  }
}

/** A plucked string: noise going round a short delay that softens it each time. */
const pluck = (brightness: number, decay: number, buzz = 0): Voice => (out, start, freq, seconds, volume) => {
  const size = Math.max(2, Math.round(RATE / freq));
  const string = new Float32Array(size);
  let seed = 7 + size;
  let last = 0;
  for (let i = 0; i < size; i += 1) {
    seed = (seed * 16807) % 2147483647;
    last += ((seed / 2147483647) * 2 - 1 - last) * brightness;
    string[i] = last;
  }
  const length = Math.max(seconds, 2.4);
  add(out, start, length, (i, t) => {
    const at = i % size;
    const now = string[at]!;
    string[at] = (now + string[(at + 1) % size]!) * 0.5 * decay;
    const shaped = buzz ? now + buzz * Math.tanh(now * 6) * Math.exp(-t * 2) : now;
    return shaped * volume * Math.min(1, t / 0.005) * Math.min(1, (length - t) * 8); // A soft start, like a finger and not a click.
  });
};

const flute: Voice = (out, start, freq, seconds, volume) => {
  let phase = 0;
  let breath = 0;
  let seed = 91;
  const length = seconds + 0.18;
  add(out, start, length, (_i, t) => {
    const vibrato = 1 + 0.006 * Math.sin(t * 32) * Math.min(1, Math.max(0, t - 0.25) * 3);
    phase += (Math.PI * 2 * freq * vibrato) / RATE;
    seed = (seed * 16807) % 2147483647;
    breath += ((seed / 2147483647) * 2 - 1 - breath) * 0.25;
    const shape = Math.min(1, t / 0.09) * Math.min(1, (length - t) / 0.18);
    return (Math.sin(phase) + 0.28 * Math.sin(phase * 2) + 0.08 * Math.sin(phase * 3) + breath * 0.05) * volume * 0.5 * shape;
  });
};

const partials = (parts: Array<[ratio: number, level: number, fade: number]>, attack: number): Voice => (out, start, freq, seconds, volume) => {
  const length = Math.max(seconds, 3);
  // Each partial is a fading wave made with two multiplications per step. Phones need this to be quick.
  for (const [ratio, level, fade] of parts) {
    if (freq * ratio >= RATE / 2.2) continue;
    const turn = (Math.PI * 2 * freq * ratio) / RATE;
    const shrink = Math.exp(-fade / RATE);
    const step = 2 * Math.cos(turn) * shrink;
    let before = 0;
    let now = Math.sin(turn) * shrink;
    add(out, start, length, (_i, t) => {
      const value = before;
      const next = step * now - shrink * shrink * before;
      before = now;
      now = next;
      return value * level * volume * 0.45 * Math.min(1, t / attack) * Math.min(1, (length - t) * 6);
    });
  }
};
const bell = partials([[1, 1, 1.5], [2, 0.5, 2.1], [2.76, 0.34, 3], [5.4, 0.16, 5], [0.5, 0.3, 1.1]], 0.003);
const piano = partials([[1, 1, 1.9], [2, 0.42, 2.8], [3, 0.2, 3.8], [4, 0.1, 5], [5, 0.05, 6.5]], 0.006);

interface Score { tempo: number; beats: number; echo: number; parts: Array<{ voice: Voice; volume: number; octave: number; notes: string }> }

/** Notes are written "beat:semitones/beats". Several notes on one beat make a chord. */
const SCORES: Record<Exclude<TuneId, 'classic'>, Score> = {
  veena: {
    tempo: 92, beats: 16, echo: 0.24,
    parts: [
      { voice: pluck(0.55, 0.9965), volume: 0.85, octave: 1, notes: '0:4 1:7 1.5:9 2:12 3.5:9 4:7 5:4 5.5:2 6:4 7.5:0 8:2 9:4 9.5:7 10:9 11.5:12 12:14 12.75:12 13.5:9 14:7 15:4' },
      { voice: pluck(0.3, 0.9985), volume: 0.4, octave: -1, notes: '0:7 1:12 2:12 3:0 4:7 5:12 6:12 7:0 8:7 9:12 10:12 11:0 12:7 13:12 14:12 15:0' },
    ],
  },
  flute: {
    tempo: 76, beats: 16, echo: 0.34,
    parts: [
      { voice: flute, volume: 0.75, octave: 1, notes: '0:7/2 2:11/1 3:12/2.5 6:11/.75 7:7/.75 8:4/2 10:7/.9 11:4/.9 12:2/1 13:0/2.5' },
      { voice: pluck(0.25, 0.9985), volume: 0.42, octave: -1, notes: '0:7 1:12 2:12 3:0 4:7 5:12 6:12 7:0 8:7 9:12 10:12 11:0 12:7 13:12 14:12 15:0' },
    ],
  },
  bells: {
    tempo: 84, beats: 16, echo: 0.3,
    parts: [
      { voice: bell, volume: 0.5, octave: 2, notes: '0:0 .5:7 1:12 2:9 3:7 4:4 4.5:7 5:9 6:7 8:2 8.5:7 9:14 10:12 11:9 12:7 12.5:4 13:2 14:0' },
      { voice: bell, volume: 0.42, octave: 0, notes: '0:0 4:9 8:7 12:0' },
    ],
  },
  piano: {
    tempo: 80, beats: 16, echo: 0.2,
    parts: [
      { voice: piano, volume: 0.62, octave: 1, notes: '0:7 1:4 1.5:7 2:12 3:11 4:9 5:4 5.5:9 6:7 8:5 9:9 9.5:12 10:14 11:12 12:11 13:7 13.5:9 14:7' },
      { voice: piano, volume: 0.36, octave: 0, notes: '0:0 .5:7 1:12 1.5:7 2:16 2.5:7 3:12 3.5:7 4:-3 4.5:4 5:9 5.5:4 6:12 6.5:4 7:9 7.5:4 8:-7 8.5:0 9:5 9.5:0 10:9 10.5:0 11:5 11.5:0 12:-5 12.5:2 13:7 13.5:2 14:11 14.5:2 15:7 15.5:2' },
    ],
  },
  sitar: {
    tempo: 108, beats: 16, echo: 0.26,
    parts: [
      { voice: pluck(0.85, 0.9972, 0.16), volume: 0.62, octave: 1, notes: '0:0 .5:3 1:5 2:7 2.5:5 3:7 4:10 5:7 5.5:5 6:3 7:5 8:12 9:10 9.5:12 10:7 11:10 11.5:7 12:5 12.5:7 13:3 13.5:5 14:0 15:-2' },
      { voice: pluck(0.4, 0.9985, 0.08), volume: 0.34, octave: -1, notes: '0:0 1:7 2:12 3:12 4:0 5:7 6:12 7:12 8:0 9:7 10:12 11:12 12:0 13:7 14:12 15:12' },
    ],
  },
};

function classicRing(): Float32Array {
  const out = new Float32Array(RATE * 3);
  for (const start of [0, 0.6]) {
    add(out, start, 0.42, (_i, t) => (Math.sin(Math.PI * 2 * 440 * t) + Math.sin(Math.PI * 2 * 480 * t)) * 0.4 * Math.min(1, t / 0.02, (0.42 - t) / 0.03));
  }
  return out;
}

export function renderTune(id: string): Float32Array {
  const score = SCORES[id as keyof typeof SCORES] as Score | undefined;
  if (!score) return classicRing();
  const beat = 60 / score.tempo;
  const out = new Float32Array(Math.round(score.beats * beat * RATE));
  for (const part of score.parts) {
    for (const note of part.notes.split(' ')) {
      const [at, rest] = note.split(':') as [string, string];
      const [pitch, length = '1'] = rest.split('/');
      part.voice(out, Number(at) * beat, hz(Number(pitch) + part.octave * 12), Number(length) * beat, part.volume);
    }
  }
  // A small room around the music. Two rounds, so the echo also crosses the point where the loop restarts.
  const dry = out.slice();
  for (const [delay, level] of [[0.113, 0.6], [0.197, 0.45], [0.311, 0.32], [0.463, 0.2]] as const) {
    const shift = Math.round(delay * RATE);
    for (let i = 0; i < out.length; i += 1) out[i] = out[i]! + dry[(i - shift + out.length) % out.length]! * level * score.echo;
  }
  let peak = 0;
  for (const value of out) peak = Math.max(peak, Math.abs(value));
  for (let i = 0; i < out.length; i += 1) out[i] = (out[i]! / (peak || 1)) * 0.85;
  return out;
}

// ---------- playing ----------

let context: AudioContext | null = null;
const loaded = new Map<string, Promise<AudioBuffer>>();

/** Browsers allow sound only after a tap. Returns whether sound can be heard now. */
export async function unlockSound(): Promise<boolean> {
  try {
    context ??= new AudioContext();
    if (context.state !== 'running') await Promise.race([context.resume(), new Promise((r) => setTimeout(r, 400))]);
    return context.state === 'running';
  } catch {
    return false;
  }
}

async function build(ctx: AudioContext, tune: string): Promise<AudioBuffer> {
  if (tune.startsWith('custom:')) {
    try {
      const res = await fetch(`${serverUrl()}/api/public/tunes/${encodeURIComponent(tune.slice(7))}`);
      if (res.ok) return await ctx.decodeAudioData(await res.arrayBuffer());
    } catch {
      // Use a built-in tune below, so a call is never silent because of a bad file.
    }
    return build(ctx, 'veena');
  }
  const samples = renderTune(tune);
  const buffer = ctx.createBuffer(1, samples.length, RATE);
  buffer.getChannelData(0).set(samples);
  return buffer;
}

function load(ctx: AudioContext, tune: string): Promise<AudioBuffer> {
  let ready = loaded.get(tune);
  if (!ready) {
    ready = build(ctx, tune);
    loaded.set(tune, ready);
    ready.catch(() => loaded.delete(tune));
  }
  return ready;
}

/** Plays a tune again and again until the returned function is called. */
export function playTune(tune: string, volume: number, seconds?: number): () => void {
  if (tune === 'none') return () => {};
  let stopped = false;
  let end = () => {};
  void unlockSound().then(async () => {
    const ctx = context;
    if (stopped || !ctx) return;
    const buffer = await load(ctx, tune);
    if (stopped) return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = buffer;
    source.loop = true;
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(volume, ctx.currentTime + 0.06);
    source.connect(gain).connect(ctx.destination);
    source.start();
    end = () => {
      gain.gain.cancelScheduledValues(ctx.currentTime);
      gain.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
      source.stop(ctx.currentTime + 0.25);
    };
    if (seconds) window.setTimeout(stop, seconds * 1000);
  });
  const stop = () => {
    if (stopped) return;
    stopped = true;
    end();
  };
  return stop;
}
