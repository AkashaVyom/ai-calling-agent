let context: AudioContext | null = null;
let timer: number | null = null;

function burst(seconds: number, volume: number): void {
  if (context?.state !== 'running') return;
  const now = context.currentTime;
  const gain = context.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.03);
  gain.gain.setValueAtTime(volume, now + seconds - 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
  gain.connect(context.destination);
  for (const frequency of [440, 480]) {
    const tone = context.createOscillator();
    tone.frequency.value = frequency;
    tone.connect(gain);
    tone.start(now);
    tone.stop(now + seconds + 0.02);
  }
}

/** Browsers allow sound only after a tap. Returns whether the ring can be heard now. */
export async function unlockRing(playTest = false): Promise<boolean> {
  try {
    context ??= new AudioContext();
    if (context.state !== 'running') await Promise.race([context.resume(), new Promise((r) => setTimeout(r, 400))]);
  } catch {
    return false;
  }
  if (playTest) burst(0.45, 0.2);
  return context.state === 'running';
}

export function startRing(): void {
  if (timer !== null) return;
  const ring = () => {
    burst(0.85, 0.4);
    navigator.vibrate?.(400);
  };
  ring();
  timer = window.setInterval(ring, 1800);
}

export function stopRing(): void {
  if (timer === null) return;
  window.clearInterval(timer);
  timer = null;
  navigator.vibrate?.(0);
}
