import { useEffect, useRef, useState } from 'react';
import { loadYouTubeIframeApi } from '../utils/youtube';
import type { YTPlayerInstance } from '../utils/youtube';

interface YouTubeSyncPlayerProps {
  videoId: string;
  isPlaying: boolean;
  startAtServerTime: number | null;
  offsetSeconds: number;
  clockOffsetMs: number;
  manualNudgeMs: number;
  volume: number; // 0 to 1
  muted?: boolean;
  onReady?: (durationSeconds: number) => void;
  onDuration?: (durationSeconds: number) => void;
  onEnded?: () => void;
}

export function YouTubeSyncPlayer({
  videoId,
  isPlaying,
  startAtServerTime,
  offsetSeconds,
  clockOffsetMs,
  manualNudgeMs,
  volume,
  muted = false,
  onReady,
  onDuration,
  onEnded,
}: YouTubeSyncPlayerProps) {
  const hostElRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const startTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const driftIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [playerReady, setPlayerReady] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const latestPropsRef = useRef({
    isPlaying,
    startAtServerTime,
    offsetSeconds,
    clockOffsetMs,
    manualNudgeMs,
    volume,
    muted,
    onReady,
    onDuration,
    onEnded,
  });
  latestPropsRef.current = {
    isPlaying,
    startAtServerTime,
    offsetSeconds,
    clockOffsetMs,
    manualNudgeMs,
    volume,
    muted,
    onReady,
    onDuration,
    onEnded,
  };

  useEffect(() => {
    let cancelled = false;
    setErrorMsg(null);
    setPlayerReady(false);

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled || !hostElRef.current) return;
        hostElRef.current.innerHTML = '';
        const mountDiv = document.createElement('div');
        hostElRef.current.appendChild(mountDiv);

        playerRef.current = new YT.Player(mountDiv, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              const player = event.target;
              const props = latestPropsRef.current;
              player.setVolume(Math.round(Math.min(1, Math.max(0, props.volume)) * 100));
              if (props.muted) {
                player.mute();
              } else {
                player.unMute();
              }
              setPlayerReady(true);
              const dur = player.getDuration();
              props.onReady?.(Number.isFinite(dur) ? dur : 0);
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const dur = event.target.getDuration();
              if (Number.isFinite(dur) && dur > 0) {
                latestPropsRef.current.onDuration?.(dur);
              }
              if (event.data === YT.PlayerState.ENDED) {
                latestPropsRef.current.onEnded?.();
              }
            },
            onError: () => {
              if (!cancelled) {
                setErrorMsg('This YouTube video could not be embedded or played.');
              }
            },
          },
        });
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Unable to load YouTube Player API.');
        }
      });

    return () => {
      cancelled = true;
      if (startTimerRef.current) {
        clearTimeout(startTimerRef.current);
        startTimerRef.current = null;
      }
      if (driftIntervalRef.current) {
        clearInterval(driftIntervalRef.current);
        driftIntervalRef.current = null;
      }
      try {
        playerRef.current?.destroy();
      } catch {
        // Ignore cleanup errors
      }
      playerRef.current = null;
    };
  }, [videoId]);

  // Keep volume & mute synced
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReady) return;
    player.setVolume(Math.round(Math.min(1, Math.max(0, volume)) * 100));
    if (muted) {
      player.mute();
    } else {
      player.unMute();
    }
  }, [volume, muted, playerReady]);

  // Synchronize exact playback timing + periodic drift correction
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReady) return;

    if (startTimerRef.current) {
      clearTimeout(startTimerRef.current);
      startTimerRef.current = null;
    }
    if (driftIntervalRef.current) {
      clearInterval(driftIntervalRef.current);
      driftIntervalRef.current = null;
    }

    if (!isPlaying || startAtServerTime === null) {
      player.pauseVideo();
      player.seekTo(Math.max(0, offsetSeconds), true);
      return;
    }

    const computeExpectedSeconds = (): number => {
      const nowServer = Date.now() + clockOffsetMs;
      const elapsedSec = (nowServer - startAtServerTime - manualNudgeMs) / 1000;
      return Math.max(0, offsetSeconds + elapsedSec);
    };

    const nowServer = Date.now() + clockOffsetMs;
    const delayMs = startAtServerTime - nowServer + manualNudgeMs;

    if (delayMs > 40) {
      player.pauseVideo();
      player.seekTo(Math.max(0, offsetSeconds), true);
      startTimerRef.current = setTimeout(() => {
        player.seekTo(Math.max(0, offsetSeconds), true);
        player.playVideo();
      }, Math.round(delayMs));
    } else {
      const targetPos = computeExpectedSeconds();
      player.seekTo(targetPos, true);
      player.playVideo();
    }

    // Gentle drift guard every 2.5 seconds (correct only if drift exceeds 250ms)
    driftIntervalRef.current = setInterval(() => {
      const current = player.getCurrentTime();
      const expected = computeExpectedSeconds();
      if (Number.isFinite(current) && Math.abs(current - expected) > 0.25) {
        player.seekTo(expected, true);
      }
    }, 2500);

    return () => {
      if (startTimerRef.current) {
        clearTimeout(startTimerRef.current);
        startTimerRef.current = null;
      }
      if (driftIntervalRef.current) {
        clearInterval(driftIntervalRef.current);
        driftIntervalRef.current = null;
      }
    };
  }, [isPlaying, startAtServerTime, offsetSeconds, clockOffsetMs, manualNudgeMs, playerReady]);

  return (
    <div className="w-full rounded-xl overflow-hidden bg-black border border-zinc-800/90">
      {errorMsg ? (
        <div className="p-4 text-xs text-amber-300 bg-amber-950/30">{errorMsg}</div>
      ) : (
        <div className="aspect-video w-full relative">
          <div ref={hostElRef} className="w-full h-full" />
        </div>
      )}
    </div>
  );
}
