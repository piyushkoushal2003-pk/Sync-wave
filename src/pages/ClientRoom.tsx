import {
  AudioWaveform,
  Loader2,
  LogOut,
  Minus,
  Plus,
  RotateCcw,
  Sliders,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Visualizer } from '../components/Visualizer';
import { YouTubeSyncPlayer } from '../components/YouTubeSyncPlayer';
import { useSession } from '../context/SessionContext';
import { DEFAULT_EQ_SETTINGS } from '../types/syncwave';
import type {
  DeviceSyncStatus,
  EqSettings,
  PlaybackState,
  RoomPublicState,
  TrackItem,
} from '../types/syncwave';
import { audioEngine } from '../utils/audioEngine';
import { ClockSyncClient } from '../utils/clockSync';
import type { ClockSyncSnapshot } from '../utils/clockSync';
import { ensureSocketConnected } from '../utils/socket';
import { useWakeLock } from '../utils/useWakeLock';

interface PendingPlayCmd {
  trackId: string;
  startAtServerTime: number;
  offsetSeconds: number;
}

export function ClientRoom() {
  const { roomCode = '' } = useParams<{ roomCode: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { deviceName, audioUnlocked, setAudioUnlocked } = useSession();

  const unlockedFromJoin = Boolean(
    (location.state as { unlockedFromJoin?: boolean } | null)?.unlockedFromJoin
  );

  const [unlockedReady, setUnlockedReady] = useState<boolean>(
    () => unlockedFromJoin || audioUnlocked || audioEngine.isUnlocked()
  );
  const [playlist, setPlaylist] = useState<TrackItem[]>([]);
  const [playback, setPlayback] = useState<PlaybackState>({
    currentTrackId: null,
    isPlaying: false,
    offsetSeconds: 0,
    startAtServerTime: null,
    masterVolume: 0.9,
  });
  const [eq, setEq] = useState<EqSettings>(DEFAULT_EQ_SETTINGS);
  const [syncStatus, setSyncStatus] = useState<DeviceSyncStatus>('BUFFERING');
  const [clockSync, setClockSync] = useState<ClockSyncSnapshot>({
    clockOffsetMs: 0,
    rttMs: 0,
    sampleCount: 0,
    synced: false,
  });

  const isValidPin = /^\d{6}$/.test(roomCode);

  const [manualNudgeMs, setManualNudgeMs] = useState<number>(() => audioEngine.getManualNudgeMs());
  const [localVolume, setLocalVolume] = useState<number>(1.0);
  const [localMuted, setLocalMuted] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState<boolean>(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);

  const clockSyncRef = useRef<ClockSyncClient | null>(null);
  const playlistRef = useRef<TrackItem[]>([]);
  const playbackRef = useRef<PlaybackState>(playback);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadingTrackIdRef = useRef<string | null>(null);
  const pendingPlayRef = useRef<PendingPlayCmd | null>(null);
  const endedRemotelyRef = useRef<boolean>(false);

  playlistRef.current = playlist;
  playbackRef.current = playback;

  const currentTrack = playlist.find((t) => t.id === playback.currentTrackId) || null;
  const isYouTubeTrack = currentTrack?.sourceType === 'youtube' && Boolean(currentTrack.youtubeId);

  const emitDeviceStatus = useCallback(
    (status: DeviceSyncStatus) => {
      setSyncStatus(status);
      const socket = ensureSocketConnected();
      if (socket.connected) {
        socket.emit('device:status', { roomCode, status });
      }
    },
    [roomCode]
  );

  const loadTrackForClient = useCallback(
    async (track: TrackItem) => {
      if (track.sourceType === 'youtube') {
        audioEngine.stop();
        loadedTrackIdRef.current = track.id;
        loadingTrackIdRef.current = null;
        emitDeviceStatus('READY');
        return;
      }

      loadingTrackIdRef.current = track.id;
      emitDeviceStatus('BUFFERING');
      try {
        await audioEngine.loadTrack(track.url);
        if (loadingTrackIdRef.current !== track.id) return;
        loadedTrackIdRef.current = track.id;
        loadingTrackIdRef.current = null;
        emitDeviceStatus('READY');

        const pending = pendingPlayRef.current;
        if (pending && pending.trackId === track.id) {
          pendingPlayRef.current = null;
          const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
          audioEngine.schedulePlay(pending.startAtServerTime, pending.offsetSeconds, offsetMs);
        }
      } catch (err) {
        if (loadingTrackIdRef.current === track.id) {
          loadingTrackIdRef.current = null;
          setErrorMsg(
            err instanceof Error
              ? err.message
              : 'Failed to decode audio stream on this device.'
          );
        }
      }
    },
    [emitDeviceStatus]
  );

  useEffect(() => {
    audioEngine.setOnAutoplayBlocked(setAutoplayBlocked);
    return () => audioEngine.setOnAutoplayBlocked(null);
  }, []);

  const handleTapUnlock = async () => {
    await audioEngine.unlock();
    setAudioUnlocked(true);
    setUnlockedReady(true);
    setAutoplayBlocked(false);
  };

  const handleResumeSound = async () => {
    const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
    await audioEngine.resumeBlockedPlayback(offsetMs);
    setAutoplayBlocked(false);
  };

  const handleVisibilityVisible = useCallback(() => {
    const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
    void audioEngine.handleVisibilityResume(offsetMs);
  }, []);

  useWakeLock(unlockedReady && isValidPin, handleVisibilityVisible);

  // Connect to Socket.io room and run NTP clock sync once audio is unlocked
  useEffect(() => {
    if (!unlockedReady || !isValidPin) return;

    endedRemotelyRef.current = false;
    const socket = ensureSocketConnected();
    const syncClient = new ClockSyncClient(socket, roomCode);
    clockSyncRef.current = syncClient;
    const unsubscribeClock = syncClient.subscribe((snap) => {
      setClockSync(snap);
      if (snap.synced) {
        audioEngine.realignClockOffset(snap.clockOffsetMs);
      }
    });

    const joinAsClient = () => {
      setReconnecting(false);
      socket.emit('client:join', {
        roomCode,
        deviceName: deviceName.trim() || 'Guest Speaker',
      });
    };

    const handleDisconnect = () => {
      setReconnecting(true);
    };

    const handleRoomState = (state: RoomPublicState) => {
      syncClient.seedInitialOffset(state.serverTime);
      setErrorMsg(null);
      setPlaylist(state.playlist);
      setPlayback(state.playback);
      setEq(state.eq);
      audioEngine.applyEq(state.eq);
      audioEngine.setMasterVolume(state.playback.masterVolume);

      const activeTrack = state.playlist.find((t) => t.id === state.playback.currentTrackId);
      if (!activeTrack) {
        audioEngine.stop();
        loadedTrackIdRef.current = null;
        emitDeviceStatus('READY');
        return;
      }

      if (state.playback.isPlaying && state.playback.startAtServerTime !== null) {
        pendingPlayRef.current = {
          trackId: activeTrack.id,
          startAtServerTime: state.playback.startAtServerTime,
          offsetSeconds: state.playback.offsetSeconds,
        };
      }
      void loadTrackForClient(activeTrack);
    };

    const handlePlaylistUpdate = ({ playlist: nextList }: { playlist: TrackItem[] }) => {
      setPlaylist(nextList);
    };

    const handleTrackLoad = ({
      track,
      playback: nextPlayback,
    }: {
      track: TrackItem | null;
      playback: PlaybackState;
    }) => {
      setPlayback(nextPlayback);
      pendingPlayRef.current = null;
      if (!track) {
        audioEngine.stop();
        loadedTrackIdRef.current = null;
        emitDeviceStatus('READY');
        return;
      }
      void loadTrackForClient(track);
    };

    const handlePlaybackPlay = ({
      trackId,
      offsetSeconds,
      startAtServerTime,
      masterVolume,
    }: {
      trackId: string;
      offsetSeconds: number;
      startAtServerTime: number;
      masterVolume: number;
    }) => {
      setPlayback((prev) => ({
        ...prev,
        currentTrackId: trackId,
        isPlaying: true,
        offsetSeconds,
        startAtServerTime,
        masterVolume,
      }));
      audioEngine.setMasterVolume(masterVolume);

      const track = playlistRef.current.find((t) => t.id === trackId);
      if (!track || track.sourceType === 'youtube') return;

      if (loadedTrackIdRef.current === trackId) {
        const offsetMs = syncClient.getSnapshot().clockOffsetMs;
        audioEngine.schedulePlay(startAtServerTime, offsetSeconds, offsetMs);
      } else {
        pendingPlayRef.current = { trackId, startAtServerTime, offsetSeconds };
        if (loadingTrackIdRef.current !== trackId) {
          void loadTrackForClient(track);
        }
      }
    };

    const handlePlaybackPause = ({ offsetSeconds }: { offsetSeconds: number }) => {
      setPlayback((prev) => ({
        ...prev,
        isPlaying: false,
        offsetSeconds,
        startAtServerTime: null,
      }));
      pendingPlayRef.current = null;
      audioEngine.pause(offsetSeconds);
    };

    const handlePlaybackSeek = ({
      offsetSeconds,
      isPlaying,
      startAtServerTime,
    }: {
      offsetSeconds: number;
      isPlaying: boolean;
      startAtServerTime: number | null;
    }) => {
      setPlayback((prev) => ({
        ...prev,
        offsetSeconds,
        isPlaying,
        startAtServerTime,
      }));

      const track = playlistRef.current.find((t) => t.id === playbackRef.current.currentTrackId);
      if (!track || track.sourceType === 'youtube') return;

      if (isPlaying && startAtServerTime !== null) {
        if (loadedTrackIdRef.current === track.id) {
          const offsetMs = syncClient.getSnapshot().clockOffsetMs;
          audioEngine.schedulePlay(startAtServerTime, offsetSeconds, offsetMs);
        } else {
          pendingPlayRef.current = { trackId: track.id, startAtServerTime, offsetSeconds };
        }
      } else {
        audioEngine.pause(offsetSeconds);
      }
    };

    const handleEqUpdate = ({ eq: nextEq }: { eq: EqSettings }) => {
      setEq(nextEq);
      audioEngine.applyEq(nextEq);
    };

    const handleVolumeUpdate = ({ masterVolume }: { masterVolume: number }) => {
      setPlayback((prev) => ({ ...prev, masterVolume }));
      audioEngine.setMasterVolume(masterVolume);
    };

    const handleRoomClosed = ({ reason }: { reason?: string }) => {
      endedRemotelyRef.current = true;
      audioEngine.stop();
      navigate('/mode', {
        replace: true,
        state: { notice: reason || 'The host ended this party.' },
      });
    };

    const handleDeviceKicked = ({ reason }: { reason?: string }) => {
      endedRemotelyRef.current = true;
      audioEngine.stop();
      navigate('/mode', {
        replace: true,
        state: { notice: reason || 'You were disconnected by the host.' },
      });
    };

    const handleRoomError = ({ message }: { message?: string }) => {
      setErrorMsg(message || 'Could not connect to this room.');
    };

    socket.on('connect', joinAsClient);
    socket.on('disconnect', handleDisconnect);
    socket.on('room:state', handleRoomState);
    socket.on('playlist:update', handlePlaylistUpdate);
    socket.on('track:load', handleTrackLoad);
    socket.on('playback:play', handlePlaybackPlay);
    socket.on('playback:pause', handlePlaybackPause);
    socket.on('playback:seek', handlePlaybackSeek);
    socket.on('eq:update', handleEqUpdate);
    socket.on('volume:update', handleVolumeUpdate);
    socket.on('room:closed', handleRoomClosed);
    socket.on('device:kicked', handleDeviceKicked);
    socket.on('room:error', handleRoomError);

    if (socket.connected) {
      joinAsClient();
    }
    syncClient.start();

    return () => {
      unsubscribeClock();
      syncClient.stop();
      if (!endedRemotelyRef.current && socket.connected) {
        socket.emit('client:leave', { roomCode });
      }
      socket.off('connect', joinAsClient);
      socket.off('disconnect', handleDisconnect);
      socket.off('room:state', handleRoomState);
      socket.off('playlist:update', handlePlaylistUpdate);
      socket.off('track:load', handleTrackLoad);
      socket.off('playback:play', handlePlaybackPlay);
      socket.off('playback:pause', handlePlaybackPause);
      socket.off('playback:seek', handlePlaybackSeek);
      socket.off('eq:update', handleEqUpdate);
      socket.off('volume:update', handleVolumeUpdate);
      socket.off('room:closed', handleRoomClosed);
      socket.off('device:kicked', handleDeviceKicked);
      socket.off('room:error', handleRoomError);
      audioEngine.stop();
    };
  }, [unlockedReady, isValidPin, roomCode, deviceName, loadTrackForClient, emitDeviceStatus, navigate]);

  const handleNudgeChange = (nextNudge: number) => {
    const clamped = Math.min(150, Math.max(-150, Math.round(nextNudge / 5) * 5));
    setManualNudgeMs(clamped);
    const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
    audioEngine.setManualNudgeMs(clamped, offsetMs);
  };

  const handleLocalVolumeChange = (vol: number) => {
    setLocalVolume(vol);
    if (localMuted && vol > 0) {
      setLocalMuted(false);
      audioEngine.setLocalMuted(false);
    }
    audioEngine.setLocalVolume(vol);
  };

  const handleToggleLocalMute = () => {
    const nextMuted = !localMuted;
    setLocalMuted(nextMuted);
    audioEngine.setLocalMuted(nextMuted);
  };

  const handleLeaveRoom = () => {
    endedRemotelyRef.current = true;
    audioEngine.stop();
    const socket = ensureSocketConnected();
    if (socket.connected) {
      socket.emit('client:leave', { roomCode });
    }
    navigate('/mode', { replace: true });
  };

  if (!isValidPin) {
    return (
      <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col items-center justify-center px-6 text-center">
        <div className="w-full max-w-md rounded-2xl bg-[#121216] border border-zinc-800 p-7">
          <AudioWaveform className="w-8 h-8 text-[#FF5500] mx-auto mb-4" />
          <h1 className="text-xl font-bold text-white">Invalid Room PIN</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Room codes must be 6 digits. Enter a valid PIN or scan the host&apos;s QR code to join.
          </p>
          <Link
            to="/join"
            className="mt-6 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-sm font-semibold inline-flex items-center justify-center"
          >
            Go to Join Party
          </Link>
        </div>
      </div>
    );
  }

  // Direct URL visit fallback: unlock mobile AudioContext before connecting
  if (!unlockedReady) {
    return (
      <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col items-center justify-center px-6">
        <div className="w-full max-w-md rounded-2xl bg-[#121216] border border-zinc-800 p-7 text-center">
          <div className="w-14 h-14 rounded-2xl bg-[#FF5500]/15 border border-[#FF5500]/30 flex items-center justify-center mx-auto mb-5">
            <Volume2 className="w-7 h-7 text-[#FF5500]" />
          </div>
          <h1 className="text-2xl font-bold text-white">Room {roomCode}</h1>
          <p className="mt-2 text-sm text-zinc-400">
            Tap below to unlock your device&apos;s audio engine and sync with the party speaker
            system.
          </p>
          <button
            type="button"
            onClick={() => void handleTapUnlock()}
            className="mt-6 w-full min-h-[54px] px-6 py-3.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-base font-semibold shadow-[0_0_32px_rgba(255,85,0,0.4)] transition-all cursor-pointer"
          >
            Tap to Unlock Audio &amp; Connect
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-[#09090B]/90 backdrop-blur-md border-b border-zinc-800/80">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="inline-flex items-center gap-2 text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              <AudioWaveform className="w-5 h-5 text-[#FF5500]" />
              <span>SyncWave</span>
            </span>
            <span className="font-mono tabular-nums text-xs text-zinc-400 truncate">
              · PIN {roomCode}
            </span>
          </div>

          <button
            type="button"
            onClick={handleLeaveRoom}
            className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-xl bg-zinc-900 hover:bg-red-950/70 border border-zinc-700 hover:border-red-800/70 text-zinc-100 hover:text-red-200 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>Leave Room / Disconnect</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {reconnecting && (
          <div
            role="status"
            className="mb-6 rounded-xl bg-amber-950/50 border border-amber-700/70 px-4 py-3 text-sm text-amber-200 flex items-center gap-2.5"
          >
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>Connection interrupted. Re-syncing with Room {roomCode}...</span>
          </div>
        )}

        {autoplayBlocked && playback.isPlaying && (
          <div
            role="alert"
            className="mb-6 rounded-xl bg-[#FF5500]/15 border border-[#FF5500]/60 px-4 py-3.5 flex flex-wrap items-center justify-between gap-3"
          >
            <span className="text-sm text-zinc-100">
              Your browser paused background audio. Tap once to enable synced sound.
            </span>
            <button
              type="button"
              onClick={() => void handleResumeSound()}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-sm font-semibold whitespace-nowrap cursor-pointer"
            >
              Tap to Enable Sound
            </button>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="mb-6 rounded-xl bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200 flex items-center justify-between gap-4"
          >
            <span>{errorMsg}</span>
            <button
              type="button"
              onClick={handleLeaveRoom}
              className="text-xs font-semibold underline cursor-pointer shrink-0"
            >
              Return
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Primary Speaker Stage (7 cols) */}
          <section className="lg:col-span-7 rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums mb-4">
              <div className="flex items-center gap-2">
                <span
                  className={`font-semibold ${
                    syncStatus === 'READY' ? 'text-emerald-400' : 'text-amber-400'
                  }`}
                >
                  {syncStatus}
                </span>
                <span className="text-zinc-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-zinc-400">
                  {clockSync.synced ? `${clockSync.rttMs} ms ping` : 'Calibrating...'}
                </span>
                <span className="text-zinc-600" aria-hidden="true">
                  ·
                </span>
                <span className="text-zinc-400">
                  Offset {clockSync.clockOffsetMs >= 0 ? '+' : ''}
                  {Math.round(clockSync.clockOffsetMs)} ms
                </span>
              </div>
              <span className="text-zinc-400 truncate max-w-[180px]">{deviceName}</span>
            </div>

            <div className="mb-5">
              <span className="text-xs text-zinc-400">
                {playback.isPlaying ? 'Now Playing in Sync' : 'Waiting for Host Playback'}
              </span>
              <h1 className="mt-1 text-2xl sm:text-3xl font-bold text-white leading-tight [text-wrap:balance]">
                {currentTrack ? currentTrack.title : 'Connected & Ready'}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
                <span>EQ: {eq.preset}</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">Bass +{eq.bassBoost} dB</span>
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">
                  Master {Math.round(playback.masterVolume * 100)}%
                </span>
              </div>
            </div>

            {/* YouTube Sync Player when host queues a YouTube track */}
            {isYouTubeTrack && currentTrack.youtubeId && (
              <div className="mb-4">
                <YouTubeSyncPlayer
                  videoId={currentTrack.youtubeId}
                  isPlaying={playback.isPlaying}
                  startAtServerTime={playback.startAtServerTime}
                  offsetSeconds={playback.offsetSeconds}
                  clockOffsetMs={clockSync.clockOffsetMs}
                  manualNudgeMs={manualNudgeMs}
                  volume={playback.masterVolume * localVolume}
                  muted={localMuted}
                />
              </div>
            )}

            <Visualizer
              isPlaying={playback.isPlaying}
              isYouTube={isYouTubeTrack}
              height={180}
              barCount={36}
            />
          </section>

          {/* Local Speaker Tuning & Volume (5 cols) */}
          <div className="lg:col-span-5 space-y-6">
            {/* Manual Sync Nudge Control (-150ms to +150ms in 5ms steps) */}
            <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
              <div className="flex items-start justify-between gap-3 mb-4">
                <div>
                  <div className="flex items-center gap-2">
                    <Sliders className="w-4 h-4 text-[#FF5500]" />
                    <h2 className="text-lg font-semibold text-zinc-100">Manual Sync Nudge</h2>
                  </div>
                  <p className="text-xs text-zinc-400 mt-1">
                    Fine-tune hardware speaker delay on your device model in real time
                  </p>
                </div>
                <span className="font-mono tabular-nums text-base font-bold text-[#FF5500] shrink-0">
                  {manualNudgeMs > 0 ? `+${manualNudgeMs}` : manualNudgeMs} ms
                </span>
              </div>

              <div className="flex items-center gap-3 min-h-[44px]">
                <span className="font-mono tabular-nums text-xs text-zinc-500 w-12">-150ms</span>
                <input
                  type="range"
                  aria-label="Manual sync nudge in milliseconds"
                  min={-150}
                  max={150}
                  step={5}
                  value={manualNudgeMs}
                  onChange={(e) => handleNudgeChange(Number(e.target.value))}
                  className="syncwave-slider flex-1"
                />
                <span className="font-mono tabular-nums text-xs text-zinc-500 w-12 text-right">
                  +150ms
                </span>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => handleNudgeChange(manualNudgeMs - 5)}
                  className="min-h-[44px] rounded-xl bg-[#0D0D10] hover:bg-zinc-900 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-200 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                  <span>5 ms</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleNudgeChange(0)}
                  className="min-h-[44px] rounded-xl bg-[#0D0D10] hover:bg-zinc-900 border border-zinc-800 text-xs font-medium text-zinc-300 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Reset</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleNudgeChange(manualNudgeMs + 5)}
                  className="min-h-[44px] rounded-xl bg-[#0D0D10] hover:bg-zinc-900 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-200 inline-flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>5 ms</span>
                </button>
              </div>
              <p className="mt-3 text-xs text-zinc-500">
                Use negative values if this speaker sounds behind the room, or positive values if it
                plays ahead.
              </p>
            </section>

            {/* Local Device Volume */}
            <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-100">Local Device Volume</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Adjusts only this speaker without changing the room master level
                  </p>
                </div>
                <span className="font-mono tabular-nums text-sm font-semibold text-zinc-200">
                  {localMuted ? '0%' : `${Math.round(localVolume * 100)}%`}
                </span>
              </div>

              <div className="flex items-center gap-3 min-h-[44px]">
                <button
                  type="button"
                  aria-label={localMuted ? 'Unmute local speaker' : 'Mute local speaker'}
                  onClick={handleToggleLocalMute}
                  className="w-11 h-11 rounded-xl bg-[#0D0D10] hover:bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-200 shrink-0 cursor-pointer"
                >
                  {localMuted ? (
                    <VolumeX className="w-5 h-5 text-amber-400" />
                  ) : (
                    <Volume2 className="w-5 h-5 text-[#FF5500]" />
                  )}
                </button>
                <input
                  type="range"
                  aria-label="Local device volume"
                  min={0}
                  max={1}
                  step={0.01}
                  value={localMuted ? 0 : localVolume}
                  onChange={(e) => handleLocalVolumeChange(Number(e.target.value))}
                  className="syncwave-slider flex-1"
                />
              </div>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
