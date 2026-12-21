import { useCallback, useEffect, useRef, useState } from 'react';
import type { AudioSettings, PlaybackState, Station } from '../shared/types';

/**
 * Generates a tiny 2-second silent 8kHz mono PCM WAV Blob so iOS and Android
 * keep the OS lock-screen Media Session widget active while controlling audio
 * playing out of the Raspberry Pi's 3.5mm aux jack.
 */
function createSilentWavBlobUrl(): string {
  const sampleRate = 8000;
  const numSamples = sampleRate * 2;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

interface UseMediaSessionRemoteOptions {
  state: PlaybackState;
  stations: Station[];
  settings: AudioSettings;
  canControl: boolean;
  onControl: (action: 'pause' | 'resume' | 'stop' | 'next' | 'prev') => void;
  onSelectStation: (stationId: string) => void;
}

export function useMediaSessionRemote({
  state,
  stations,
  settings,
  canControl,
  onControl,
  onSelectStation,
}: UseMediaSessionRemoteOptions) {
  const [lockScreenEnabled, setLockScreenEnabled] = useState(false);
  const silentAudioRef = useRef<HTMLAudioElement | null>(null);
  const wavUrlRef = useRef<string | null>(null);

  // Clean up silent bridge audio on unmount
  useEffect(() => {
    return () => {
      if (silentAudioRef.current) {
        silentAudioRef.current.pause();
        silentAudioRef.current.removeAttribute('src');
        silentAudioRef.current = null;
      }
      if (wavUrlRef.current) {
        URL.revokeObjectURL(wavUrlRef.current);
        wavUrlRef.current = null;
      }
    };
  }, []);

  // Keep silent audio bridge synced with Pi playback when user opts in
  useEffect(() => {
    const el = silentAudioRef.current;
    if (!lockScreenEnabled || !canControl) {
      if (el && !el.paused) el.pause();
      return;
    }

    // In browser preview mode, the live radio <audio> element already drives Media Session
    if (state.driverMode === 'browser' && state.source === 'radio' && state.status === 'playing') {
      if (el && !el.paused) el.pause();
      return;
    }

    if (el) {
      if (state.status === 'playing') {
        void el.play().catch(() => {});
      } else if (!el.paused) {
        el.pause();
      }
    }
  }, [lockScreenEnabled, canControl, state.driverMode, state.source, state.status]);

  const toggleLockScreenRemote = useCallback(async (): Promise<boolean> => {
    if (!canControl) return false;

    if (lockScreenEnabled) {
      if (silentAudioRef.current) {
        silentAudioRef.current.pause();
      }
      setLockScreenEnabled(false);
      return false;
    }

    if (!wavUrlRef.current) {
      wavUrlRef.current = createSilentWavBlobUrl();
    }
    if (!silentAudioRef.current) {
      const audio = new Audio(wavUrlRef.current);
      audio.loop = true;
      audio.volume = 0.01; // Silent PCM samples; non-zero volume ensures OS media focus
      silentAudioRef.current = audio;
    }

    try {
      await silentAudioRef.current.play();
      setLockScreenEnabled(true);
      return true;
    } catch {
      setLockScreenEnabled(false);
      return false;
    }
  }, [canControl, lockScreenEnabled]);

  // Sync live Now Playing metadata & lock screen transport handlers via Media Session API
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
      return;
    }

    const mediaSession = navigator.mediaSession;
    const activeStation = stations.find((s) => s.id === state.stationId) ?? null;
    const isSpotify = state.source === 'spotify';

    const title = isSpotify
      ? state.track?.title || 'Spotify Connect'
      : state.track?.title || activeStation?.name || 'BORIX Receiver';

    const artist = isSpotify
      ? state.track?.artist || settings.spotifyDeviceName
      : state.track?.artist || activeStation?.genre || 'BORIX';

    const album = isSpotify
      ? state.track?.album || `Spotify · ${settings.spotifyDeviceName}`
      : state.track?.album || activeStation?.name || 'BORIX Audio';

    const artwork: MediaImage[] = [];
    if (state.track?.coverUrl && state.track.coverUrl.startsWith('https://')) {
      artwork.push({ src: state.track.coverUrl, sizes: '512x512', type: 'image/jpeg' });
    }
    artwork.push(
      { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
      { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' }
    );

    try {
      mediaSession.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork,
      });

      mediaSession.playbackState =
        state.status === 'playing'
          ? 'playing'
          : state.status === 'paused'
            ? 'paused'
            : 'none';
    } catch {
      // Ignore browsers with partial MediaMetadata support
    }

    const safeSetHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null
    ) => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // Unsupported action on this browser
      }
    };

    if (!canControl) {
      safeSetHandler('play', null);
      safeSetHandler('pause', null);
      safeSetHandler('stop', null);
      safeSetHandler('previoustrack', null);
      safeSetHandler('nexttrack', null);
      return;
    }

    safeSetHandler('play', () => {
      if (state.source === 'idle' && stations.length > 0) {
        onSelectStation(stations[0].id);
      } else {
        onControl('resume');
      }
    });
    safeSetHandler('pause', () => onControl('pause'));
    safeSetHandler('stop', () => onControl('stop'));
    safeSetHandler('previoustrack', () => onControl('prev'));
    safeSetHandler('nexttrack', () => onControl('next'));

    return () => {
      safeSetHandler('play', null);
      safeSetHandler('pause', null);
      safeSetHandler('stop', null);
      safeSetHandler('previoustrack', null);
      safeSetHandler('nexttrack', null);
    };
  }, [
    canControl,
    onControl,
    onSelectStation,
    settings.spotifyDeviceName,
    state.source,
    state.stationId,
    state.status,
    state.track?.album,
    state.track?.artist,
    state.track?.coverUrl,
    state.track?.title,
    stations,
  ]);

  const supported = typeof navigator !== 'undefined' && 'mediaSession' in navigator;

  return {
    lockScreenEnabled,
    lockScreenSupported: supported,
    toggleLockScreenRemote,
  };
}
