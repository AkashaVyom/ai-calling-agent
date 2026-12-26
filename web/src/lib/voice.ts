import type { Room } from 'livekit-client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CallRecorder } from './recorder';

export type VoiceStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'lost';

export function describeMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Your browser is blocking the microphone. Tap the icon beside the web address, allow the microphone, then try again.';
  }
  if (name === 'NotFoundError') return 'We could not find a microphone. Please connect one and try again.';
  if (name === 'NotReadableError') return 'Another app is using your microphone. Close it and try again.';
  return 'We could not connect the voice. Please check your internet and try again.';
}

/** Asks for the microphone before a call starts, so nobody rings for a customer who cannot speak. */
export async function askForMicrophone(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new DOMException('This page needs a secure (https) address.', 'SecurityError');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stream.getTracks().forEach((track) => track.stop());
}

/** One voice connection, with mute, reconnecting and clean-up. */
export function useVoice() {
  const room = useRef<Room | null>(null);
  const speakers = useRef<HTMLElement[]>([]);
  const recorder = useRef<CallRecorder | null>(null);
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [muted, setMuted] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false);

  const disconnect = useCallback(async () => {
    const current = room.current;
    room.current = null;
    recorder.current?.stop();
    recorder.current = null;
    speakers.current.forEach((el) => el.remove());
    speakers.current = [];
    setStatus('idle');
    setMuted(false);
    setSoundBlocked(false);
    await current?.disconnect().catch(() => {});
  }, []);

  const connect = useCallback(
    async (url: string, token: string, record?: CallRecorder) => {
      await disconnect();
      setStatus('connecting');
      const { Room, RoomEvent, Track } = await import('livekit-client');
      const next = new Room({ audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      room.current = next;
      recorder.current = record ?? null;
      const current = () => room.current === next; // Ignore late events of an older connection.
      next
        .on(RoomEvent.TrackSubscribed, (track) => {
          if (track.kind !== Track.Kind.Audio || !current()) return;
          const element = track.attach();
          element.hidden = true;
          document.body.appendChild(element);
          speakers.current.push(element);
          record?.add(track.mediaStreamTrack);
        })
        .on(RoomEvent.LocalTrackPublished, (published) => {
          if (published.track?.kind === Track.Kind.Audio) record?.add(published.track.mediaStreamTrack);
        })
        .on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el.remove()))
        .on(RoomEvent.AudioPlaybackStatusChanged, () => current() && setSoundBlocked(!next.canPlaybackAudio))
        .on(RoomEvent.Reconnecting, () => current() && setStatus('reconnecting'))
        .on(RoomEvent.Reconnected, () => current() && setStatus('connected'))
        .on(RoomEvent.Disconnected, () => current() && setStatus('lost'));
      try {
        await next.connect(url, token);
        await next.localParticipant.setMicrophoneEnabled(true);
      } catch (err) {
        if (current()) await disconnect();
        throw err;
      }
      if (current()) {
        setStatus('connected');
        setSoundBlocked(!next.canPlaybackAudio);
      } else {
        await next.disconnect(); // The call ended while we were connecting.
      }
    },
    [disconnect]
  );

  const toggleMute = useCallback(async () => {
    if (!room.current) return;
    await room.current.localParticipant.setMicrophoneEnabled(muted);
    setMuted(!muted);
  }, [muted]);

  const allowSound = useCallback(() => void room.current?.startAudio().catch(() => {}), []);

  useEffect(() => () => void disconnect(), [disconnect]);
  return { status, muted, soundBlocked, connect, disconnect, toggleMute, allowSound };
}
