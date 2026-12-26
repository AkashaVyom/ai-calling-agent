import { getToken, serverUrl } from './api';

const PART_MS = 6000;
const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

/**
 * Records both voices of a staff call in this browser and sends the sound in small parts.
 * If something goes wrong, the call itself is never disturbed.
 */
export class CallRecorder {
  private context: AudioContext | null = null;
  private mix: MediaStreamAudioDestinationNode | null = null;
  private recorder: MediaRecorder | null = null;
  private added = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private seq = 0;
  private readonly session = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

  constructor(
    private readonly callId: string,
    private readonly onProblem: () => void
  ) {}

  start(): boolean {
    const type = typeof MediaRecorder === 'undefined' ? undefined : TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    if (!type) return false;
    try {
      this.context = new AudioContext();
      void this.context.resume();
      this.mix = this.context.createMediaStreamDestination();
      this.recorder = new MediaRecorder(this.mix.stream, { mimeType: type, audioBitsPerSecond: 24_000 });
      const mime = type.split(';')[0]!;
      this.recorder.ondataavailable = ({ data }) => {
        if (data.size === 0) return;
        const seq = this.seq;
        this.seq += 1;
        this.queue = this.queue.then(() => this.send(seq, mime, data)); // One after another, in order.
      };
      this.recorder.start(PART_MS);
      return true;
    } catch {
      return false;
    }
  }

  add(track: MediaStreamTrack): void {
    if (!this.context || !this.mix || this.added.has(track.id)) return;
    this.added.add(track.id);
    this.context.createMediaStreamSource(new MediaStream([track])).connect(this.mix);
  }

  /** The last part is sent in the background, while the person already does something else. */
  stop(): void {
    if (this.recorder?.state !== 'inactive') this.recorder?.stop();
    window.setTimeout(() => void this.context?.close().catch(() => {}), 1000);
  }

  private async send(seq: number, mime: string, data: Blob): Promise<void> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const res = await fetch(`${serverUrl()}/api/calls/${this.callId}/staff/recording/${this.session}/${seq}?mime=${mime}`, {
          method: 'POST', body: data, headers: { 'Content-Type': 'application/octet-stream', Authorization: `Bearer ${getToken()}` },
        });
        if (res.ok) return;
        if (res.status < 500) break; // Trying again cannot help.
      } catch {
        // No internet for a moment.
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
    this.onProblem();
  }
}
