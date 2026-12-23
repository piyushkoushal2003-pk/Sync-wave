import {
  AudioWaveform,
  FolderOpen,
  Link2,
  ListMusic,
  Loader2,
  LogOut,
  Music,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Upload,
  UserX,
  Users,
  Volume2,
  VolumeX,
  Youtube,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { EqualizerPanel } from '../components/EqualizerPanel';
import { InvitePanel } from '../components/InvitePanel';
import { Visualizer } from '../components/Visualizer';
import { YouTubeSyncPlayer } from '../components/YouTubeSyncPlayer';
import { useSession } from '../context/SessionContext';
import { DEFAULT_EQ_SETTINGS } from '../types/syncwave';
import type {
  ConnectedDevice,
  EqSettings,
  PlaybackState,
  RoomInvitePayload,
  RoomPublicState,
  TrackItem,
} from '../types/syncwave';
import {
  audioEngine,
  createDemoGrooveWavFile,
  isSupportedAudioFile,
} from '../utils/audioEngine';
import { ClockSyncClient } from '../utils/clockSync';
import type { ClockSyncSnapshot } from '../utils/clockSync';
import {
  extractAudioFilesFromDrop,
  pickFolderViaFileSystemApi,
} from '../utils/folderPicker';
import { ensureSocketConnected } from '../utils/socket';
import { useWakeLock } from '../utils/useWakeLock';
import { formatTime } from '../utils/youtube';

interface PendingPlayCmd {
  trackId: string;
  startAtServerTime: number;
  offsetSeconds: number;
}

export function HostRoom() {
  const { roomCode = '' } = useParams<{ roomCode: string }>();
  const navigate = useNavigate();
  const { hostRoomCode, hostToken, clearHostSession } = useSession();

  const authorized = Boolean(hostToken && hostRoomCode === roomCode && /^\d{6}$/.test(roomCode));

  const [invite, setInvite] = useState<RoomInvitePayload | null>(null);
  const [inviteLoading, setInviteLoading] = useState(true);
  const [playlist, setPlaylist] = useState<TrackItem[]>([]);
  const [playback, setPlayback] = useState<PlaybackState>({
    currentTrackId: null,
    isPlaying: false,
    offsetSeconds: 0,
    startAtServerTime: null,
    masterVolume: 0.9,
  });
  const [eq, setEq] = useState<EqSettings>(DEFAULT_EQ_SETTINGS);
  const [devices, setDevices] = useState<ConnectedDevice[]>([]);
  const [clockSync, setClockSync] = useState<ClockSyncSnapshot>({
    clockOffsetMs: 0,
    rttMs: 0,
    sampleCount: 0,
    synced: false,
  });

  const [trackLoading, setTrackLoading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    fileName: string;
  } | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [urlTitleInput, setUrlTitleInput] = useState('');
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [hostMuted, setHostMuted] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [positionSeconds, setPositionSeconds] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const clockSyncRef = useRef<ClockSyncClient | null>(null);
  const playlistRef = useRef<TrackItem[]>([]);
  const playbackRef = useRef<PlaybackState>(playback);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadingTrackIdRef = useRef<string | null>(null);
  const pendingPlayRef = useRef<PendingPlayCmd | null>(null);

  playlistRef.current = playlist;
  playbackRef.current = playback;

  const currentTrack = playlist.find((t) => t.id === playback.currentTrackId) || null;
  const isYouTubeTrack = currentTrack?.sourceType === 'youtube' && Boolean(currentTrack.youtubeId);

  const handleVisibilityVisible = useCallback(() => {
    const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
    void audioEngine.handleVisibilityResume(offsetMs);
  }, []);

  useWakeLock(authorized, handleVisibilityVisible);

  // Configure native folder selection attributes on the hidden folder input
  useEffect(() => {
    const input = folderInputRef.current;
    if (!input) return;
    input.setAttribute('webkitdirectory', '');
    input.setAttribute('directory', '');
    input.setAttribute('mozdirectory', '');
  }, [authorized]);

  // Listen for browser autoplay blocks so host can recover audio in one tap
  useEffect(() => {
    audioEngine.setOnAutoplayBlocked(setAutoplayBlocked);
    return () => audioEngine.setOnAutoplayBlocked(null);
  }, []);

  const handleResumeSound = async () => {
    await audioEngine.unlock();
    const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
    audioEngine.resumeBlockedPlayback(offsetMs);
    setAutoplayBlocked(false);
  };

  // Warn before accidental page reload/close while hosting a live room
  useEffect(() => {
    if (!authorized) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [authorized]);

  const emitHostStatus = useCallback(
    (status: 'READY' | 'BUFFERING') => {
      const socket = ensureSocketConnected();
      if (socket.connected) {
        socket.emit('device:status', { roomCode, status });
      }
    },
    [roomCode]
  );

  const loadLocalAudioForHost = useCallback(
    async (track: TrackItem) => {
      if (track.sourceType === 'youtube') {
        audioEngine.stop();
        loadedTrackIdRef.current = track.id;
        loadingTrackIdRef.current = null;
        setTrackLoading(false);
        emitHostStatus('READY');
        return;
      }

      loadingTrackIdRef.current = track.id;
      setTrackLoading(true);
      emitHostStatus('BUFFERING');
      try {
        const meta = await audioEngine.loadTrack(track.url);
        if (loadingTrackIdRef.current !== track.id) return;
        loadedTrackIdRef.current = track.id;
        loadingTrackIdRef.current = null;
        setDurationSeconds(meta.durationSeconds);
        setTrackLoading(false);
        emitHostStatus('READY');

        const pending = pendingPlayRef.current;
        if (pending && pending.trackId === track.id) {
          pendingPlayRef.current = null;
          const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
          audioEngine.schedulePlay(pending.startAtServerTime, pending.offsetSeconds, offsetMs);
        }
      } catch (err) {
        if (loadingTrackIdRef.current === track.id) {
          loadingTrackIdRef.current = null;
          setTrackLoading(false);
          setBannerError(
            err instanceof Error
              ? `Could not decode "${track.title}": ${err.message}`
              : `Could not play "${track.title}" on this browser.`
          );
        }
      }
    },
    [emitHostStatus]
  );

  // Fetch room QR code + 1D Barcode + LAN URL
  useEffect(() => {
    if (!authorized) return;
    let active = true;
    setInviteLoading(true);
    fetch(`/api/rooms/${roomCode}/invite`)
      .then((res) => res.json())
      .then((data) => {
        if (active && !data.error) {
          setInvite(data);
        }
      })
      .catch(() => {
        if (active) setBannerError('Could not load invite QR and barcode.');
      })
      .finally(() => {
        if (active) setInviteLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authorized, roomCode]);

  // Socket.io connection, NTP clock sync, and room event listeners
  useEffect(() => {
    if (!authorized || !hostToken) return;

    const socket = ensureSocketConnected();
    const syncClient = new ClockSyncClient(socket, roomCode);
    clockSyncRef.current = syncClient;
    const unsubscribeClock = syncClient.subscribe((snap) => {
      setClockSync(snap);
      if (snap.synced) {
        audioEngine.realignClockOffset(snap.clockOffsetMs);
      }
    });

    const joinAsHost = () => {
      setReconnecting(false);
      socket.emit('host:join', {
        roomCode,
        hostToken,
        deviceName: 'Host Console',
      });
    };

    const handleDisconnect = () => {
      setReconnecting(true);
    };

    const handleRoomState = (state: RoomPublicState) => {
      syncClient.seedInitialOffset(state.serverTime);
      setPlaylist(state.playlist);
      setPlayback(state.playback);
      setEq(state.eq);
      setDevices(state.devices);
      audioEngine.applyEq(state.eq);
      audioEngine.setMasterVolume(state.playback.masterVolume);

      const activeTrack = state.playlist.find((t) => t.id === state.playback.currentTrackId);
      if (activeTrack && loadedTrackIdRef.current !== activeTrack.id) {
        if (state.playback.isPlaying && state.playback.startAtServerTime !== null) {
          pendingPlayRef.current = {
            trackId: activeTrack.id,
            startAtServerTime: state.playback.startAtServerTime,
            offsetSeconds: state.playback.offsetSeconds,
          };
        }
        void loadLocalAudioForHost(activeTrack);
      }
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
      setPositionSeconds(nextPlayback.offsetSeconds);
      setDurationSeconds(0);
      pendingPlayRef.current = null;

      if (!track) {
        audioEngine.stop();
        loadedTrackIdRef.current = null;
        return;
      }
      void loadLocalAudioForHost(track);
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
          void loadLocalAudioForHost(track);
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
      setPositionSeconds(offsetSeconds);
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
      setPositionSeconds(offsetSeconds);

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

    const handleDevicesUpdate = ({ devices: nextDevices }: { devices: ConnectedDevice[] }) => {
      setDevices(nextDevices);
    };

    const handleRoomClosed = ({ reason }: { reason?: string }) => {
      audioEngine.stop();
      clearHostSession();
      navigate('/mode', {
        replace: true,
        state: { notice: reason || 'Room closed.' },
      });
    };

    const handleRoomError = ({ message }: { message?: string }) => {
      if (message) setBannerError(message);
    };

    socket.on('connect', joinAsHost);
    socket.on('disconnect', handleDisconnect);
    socket.on('room:state', handleRoomState);
    socket.on('playlist:update', handlePlaylistUpdate);
    socket.on('track:load', handleTrackLoad);
    socket.on('playback:play', handlePlaybackPlay);
    socket.on('playback:pause', handlePlaybackPause);
    socket.on('playback:seek', handlePlaybackSeek);
    socket.on('eq:update', handleEqUpdate);
    socket.on('volume:update', handleVolumeUpdate);
    socket.on('devices:update', handleDevicesUpdate);
    socket.on('room:closed', handleRoomClosed);
    socket.on('room:error', handleRoomError);

    if (socket.connected) {
      joinAsHost();
    }
    syncClient.start();

    return () => {
      unsubscribeClock();
      syncClient.stop();
      socket.off('connect', joinAsHost);
      socket.off('disconnect', handleDisconnect);
      socket.off('room:state', handleRoomState);
      socket.off('playlist:update', handlePlaylistUpdate);
      socket.off('track:load', handleTrackLoad);
      socket.off('playback:play', handlePlaybackPlay);
      socket.off('playback:pause', handlePlaybackPause);
      socket.off('playback:seek', handlePlaybackSeek);
      socket.off('eq:update', handleEqUpdate);
      socket.off('volume:update', handleVolumeUpdate);
      socket.off('devices:update', handleDevicesUpdate);
      socket.off('room:closed', handleRoomClosed);
      socket.off('room:error', handleRoomError);
      audioEngine.setOnEnded(null);
      audioEngine.stop();
    };
  }, [authorized, roomCode, hostToken, loadLocalAudioForHost, clearHostSession, navigate]);

  // Auto-advance queue when active track ends
  const handleTrackEnded = useCallback(() => {
    if (!hostToken) return;
    const list = playlistRef.current;
    const activeId = playbackRef.current.currentTrackId;
    if (list.length === 0 || !activeId) return;
    const idx = list.findIndex((t) => t.id === activeId);
    const socket = ensureSocketConnected();
    if (idx >= 0 && idx + 1 < list.length) {
      socket.emit('track:load', {
        roomCode,
        hostToken,
        trackId: list[idx + 1].id,
        autoPlay: true,
      });
    } else {
      socket.emit('playback:pause', {
        roomCode,
        hostToken,
        offsetSeconds: 0,
      });
    }
  }, [roomCode, hostToken]);

  useEffect(() => {
    audioEngine.setOnEnded(handleTrackEnded);
    return () => audioEngine.setOnEnded(null);
  }, [handleTrackEnded]);

  // Smooth playback position ticker for the seek bar
  useEffect(() => {
    if (!playback.isPlaying) {
      setPositionSeconds(playback.offsetSeconds);
      return;
    }

    const timer = setInterval(() => {
      if (seeking) return;
      if (playback.startAtServerTime === null) return;
      const offsetMs = clockSyncRef.current?.getSnapshot().clockOffsetMs ?? 0;
      const nowServer = Date.now() + offsetMs;
      const elapsed = Math.max(0, (nowServer - playback.startAtServerTime) / 1000);
      const nextPos = playback.offsetSeconds + elapsed;
      setPositionSeconds(durationSeconds > 0 ? Math.min(durationSeconds, nextPos) : nextPos);
    }, 150);

    return () => clearInterval(timer);
  }, [playback.isPlaying, playback.startAtServerTime, playback.offsetSeconds, durationSeconds, seeking]);

  // Sequential 1-by-1 uploader (bypasses proxy body limits and makes Track 1 playable immediately)
  const uploadAudioFiles = async (rawFiles: File[], extraSkippedNonAudio = 0) => {
    if (!hostToken || rawFiles.length === 0) return;

    const MAX_SINGLE_FILE_BYTES = 30 * 1024 * 1024;
    let skippedNonAudio = extraSkippedNonAudio;
    let skippedTooLarge = 0;
    const validFiles: File[] = [];

    for (const file of rawFiles) {
      if (!isSupportedAudioFile(file)) {
        skippedNonAudio += 1;
        continue;
      }
      if (file.size <= 0) {
        continue;
      }
      if (file.size > MAX_SINGLE_FILE_BYTES) {
        skippedTooLarge += 1;
        continue;
      }
      validFiles.push(file);
    }

    setBannerError(null);
    setUploadNotice(null);

    if (validFiles.length === 0) {
      if (skippedTooLarge > 0 && skippedNonAudio === 0) {
        setBannerError('Selected audio files exceed the 30 MB per-file limit.');
      } else {
        setBannerError(
          'No supported audio files found. Supported formats: MP3, WAV, M4A, AAC, OGG, FLAC, OPUS, WEBM.'
        );
      }
      return;
    }

    if (validFiles.length > 1) {
      validFiles.sort((a, b) => {
        const keyA = a.webkitRelativePath || a.name;
        const keyB = b.webkitRelativePath || b.name;
        return keyA.localeCompare(keyB, undefined, { numeric: true, sensitivity: 'base' });
      });
    }

    setUploading(true);
    let uploadedCount = 0;
    const failureReasons: string[] = [];

    try {
      for (let i = 0; i < validFiles.length; i += 1) {
        const file = validFiles[i];
        setUploadProgress({
          current: i + 1,
          total: validFiles.length,
          fileName: file.name,
        });

        try {
          const formData = new FormData();
          formData.append('audioFiles', file, file.name);

          const res = await fetch(`/api/rooms/${roomCode}/upload`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              Authorization: `Bearer ${hostToken}`,
            },
            body: formData,
          });

          const rawBody = await res.text();
          let data: { error?: string; tracks?: unknown[] } = {};
          try {
            data = rawBody ? (JSON.parse(rawBody) as { error?: string; tracks?: unknown[] }) : {};
          } catch {
            // Non-JSON proxy error page (e.g. 413/502)
          }

          if (!res.ok) {
            if (res.status === 413) {
              failureReasons.push(`"${file.name}" is too large for upload (max 30 MB).`);
            } else {
              failureReasons.push(data.error || `Failed to upload "${file.name}" (HTTP ${res.status}).`);
            }
            continue;
          }

          uploadedCount += Array.isArray(data.tracks) ? data.tracks.length : 1;
        } catch (err) {
          failureReasons.push(
            err instanceof Error ? err.message : `Network error uploading "${file.name}".`
          );
        }
      }

      if (uploadedCount > 0) {
        const notes: string[] = [];
        if (skippedNonAudio > 0) {
          notes.push(`${skippedNonAudio} non-audio skipped`);
        }
        if (skippedTooLarge > 0) {
          notes.push(`${skippedTooLarge} over 30 MB skipped`);
        }
        if (failureReasons.length > 0) {
          notes.push(`${failureReasons.length} failed`);
        }
        const suffix = notes.length > 0 ? ` (${notes.join(', ')})` : '';
        setUploadNotice(
          `Added ${uploadedCount} ${uploadedCount === 1 ? 'song' : 'songs'} to the queue${suffix}.`
        );
        if (failureReasons.length > 0) {
          setBannerError(failureReasons[0]);
        }
      } else {
        setBannerError(failureReasons[0] || 'Unable to upload selected audio files.');
      }
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  };

  const handleOpenFilePicker = () => {
    void audioEngine.unlock();
    fileInputRef.current?.click();
  };

  const handleOpenFolderPicker = async () => {
    void audioEngine.unlock();
    setBannerError(null);
    setUploadNotice(null);

    const apiResult = await pickFolderViaFileSystemApi();
    if (apiResult === 'cancelled') {
      return;
    }
    if (apiResult !== null) {
      if (apiResult.files.length === 0) {
        setBannerError(
          'No supported audio files found in that folder. Supported: MP3, WAV, M4A, AAC, OGG, FLAC, OPUS.'
        );
        return;
      }
      void uploadAudioFiles(apiResult.files, apiResult.skippedNonAudio);
      return;
    }

    // Fallback for Safari, Firefox, Android, iOS, and sandboxed iframes
    folderInputRef.current?.click();
  };

  const handleFilePickerChange = (e: ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (selected.length > 0) {
      void uploadAudioFiles(selected);
    }
  };

  const handleDragOverFiles = (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    if (!uploading) {
      setIsDraggingFiles(true);
    }
  };

  const handleDragLeaveFiles = (e: DragEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingFiles(false);
  };

  const handleDropFiles = async (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDraggingFiles(false);
    if (uploading || !hostToken) return;
    void audioEngine.unlock();
    const dropped = await extractAudioFilesFromDrop(e.dataTransfer);
    if (dropped.length === 0) {
      setBannerError(
        'No supported audio files found in the dropped items (MP3, WAV, M4A, AAC, OGG, FLAC, OPUS).'
      );
      return;
    }
    void uploadAudioFiles(dropped);
  };

  const handleAddDemoBeat = () => {
    void audioEngine.unlock();
    const demoFile = createDemoGrooveWavFile();
    void uploadAudioFiles([demoFile]);
  };

  const handleAddOnlineUrl = (e: FormEvent) => {
    e.preventDefault();
    if (!hostToken || !urlInput.trim()) return;
    setBannerError(null);
    const socket = ensureSocketConnected();
    socket.emit('track:add-url', {
      roomCode,
      hostToken,
      url: urlInput.trim(),
      title: urlTitleInput.trim() || undefined,
    });
    setUrlInput('');
    setUrlTitleInput('');
  };

  const handlePlayPause = async () => {
    if (!hostToken || !currentTrack) return;
    await audioEngine.unlock();
    const socket = ensureSocketConnected();
    if (playback.isPlaying) {
      socket.emit('playback:pause', {
        roomCode,
        hostToken,
        offsetSeconds: positionSeconds,
      });
    } else {
      socket.emit('playback:play', {
        roomCode,
        hostToken,
        offsetSeconds: positionSeconds,
      });
    }
  };

  const handleSelectTrack = async (trackId: string, autoPlay = false) => {
    if (!hostToken) return;
    await audioEngine.unlock();
    const socket = ensureSocketConnected();
    socket.emit('track:load', {
      roomCode,
      hostToken,
      trackId,
      autoPlay,
    });
  };

  const handleSkip = (direction: -1 | 1) => {
    if (playlist.length === 0 || !currentTrack) return;
    const idx = playlist.findIndex((t) => t.id === currentTrack.id);
    if (idx === -1) return;
    const targetIdx = (idx + direction + playlist.length) % playlist.length;
    void handleSelectTrack(playlist[targetIdx].id, playback.isPlaying);
  };

  const handleRemoveTrack = (trackId: string) => {
    if (!hostToken) return;
    const socket = ensureSocketConnected();
    socket.emit('track:remove', { roomCode, hostToken, trackId });
  };

  const handleSeekCommit = (targetSeconds: number) => {
    setSeeking(false);
    setPositionSeconds(targetSeconds);
    if (!hostToken) return;
    const socket = ensureSocketConnected();
    socket.emit('playback:seek', {
      roomCode,
      hostToken,
      offsetSeconds: targetSeconds,
    });
  };

  const handleEqChange = (nextEq: EqSettings) => {
    setEq(nextEq);
    audioEngine.applyEq(nextEq);
    if (!hostToken) return;
    const socket = ensureSocketConnected();
    socket.emit('eq:update', {
      roomCode,
      hostToken,
      eq: nextEq,
    });
  };

  const handleMasterVolumeChange = (volume: number) => {
    setPlayback((prev) => ({ ...prev, masterVolume: volume }));
    audioEngine.setMasterVolume(volume);
    if (!hostToken) return;
    const socket = ensureSocketConnected();
    socket.emit('volume:update', {
      roomCode,
      hostToken,
      masterVolume: volume,
    });
  };

  const handleToggleHostMute = () => {
    const nextMuted = !hostMuted;
    setHostMuted(nextMuted);
    audioEngine.setLocalMuted(nextMuted);
  };

  const handleKickDevice = (targetSocketId: string) => {
    if (!hostToken) return;
    const socket = ensureSocketConnected();
    socket.emit('device:kick', {
      roomCode,
      hostToken,
      targetSocketId,
    });
  };

  const handleEndRoom = () => {
    if (hostToken) {
      const socket = ensureSocketConnected();
      socket.emit('room:close', { roomCode, hostToken });
    }
    audioEngine.stop();
    clearHostSession();
    navigate('/mode', {
      replace: true,
      state: { notice: `Room ${roomCode} ended and uploaded audio cleaned up.` },
    });
  };

  // Unauthorized / refreshed host session recovery screen
  if (!authorized) {
    return (
      <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col items-center justify-center px-6 text-center">
        <div className="max-w-md rounded-2xl bg-[#121216] border border-zinc-800 p-7">
          <AudioWaveform className="w-8 h-8 text-[#FF5500] mx-auto mb-4" />
          <h1 className="text-xl font-bold text-white">Host session expired</h1>
          <p className="mt-2 text-sm text-zinc-400">
            For security, host controls are tied to your active browser session. Create a new
            private room or join as a guest speaker.
          </p>
          <div className="mt-6 flex flex-col sm:flex-row gap-3 justify-center">
            <Link
              to="/mode"
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-sm font-semibold inline-flex items-center justify-center"
            >
              Back to Mode Select
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const clientCount = devices.filter((d) => d.role === 'client').length;

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-[#09090B]/90 backdrop-blur-md border-b border-zinc-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <span className="inline-flex items-center gap-2 text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0">
              <AudioWaveform className="w-5 h-5 text-[#FF5500]" />
              <span>SyncWave</span>
            </span>
            <div className="hidden sm:flex items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums truncate">
              <span aria-hidden="true">·</span>
              <span>PIN {roomCode}</span>
              <span aria-hidden="true">·</span>
              <span>{devices.length} {devices.length === 1 ? 'device' : 'devices'}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={handleEndRoom}
            className="inline-flex items-center gap-2 min-h-[42px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-500 text-white text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <LogOut className="w-4 h-4" />
            <span>End Room / Disconnect</span>
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        {reconnecting && (
          <div
            role="status"
            className="mb-6 rounded-xl bg-amber-950/50 border border-amber-700/70 px-4 py-3 text-sm text-amber-200 flex items-center gap-2.5"
          >
            <Loader2 className="w-4 h-4 animate-spin shrink-0" />
            <span>Connection interrupted. Reconnecting to Room {roomCode}...</span>
          </div>
        )}

        {autoplayBlocked && playback.isPlaying && (
          <div
            role="alert"
            className="mb-6 rounded-xl bg-[#FF5500]/15 border border-[#FF5500]/60 px-4 py-3.5 text-sm text-zinc-100 flex flex-wrap items-center justify-between gap-3"
          >
            <span>Browser paused speaker output on this device. Tap once to resume sound in sync.</span>
            <button
              type="button"
              onClick={() => void handleResumeSound()}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-xs sm:text-sm font-semibold whitespace-nowrap cursor-pointer"
            >
              Tap to Enable Sound
            </button>
          </div>
        )}

        {bannerError && (
          <div
            role="alert"
            className="mb-6 rounded-xl bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200 flex items-center justify-between gap-4"
          >
            <span>{bannerError}</span>
            <button
              type="button"
              onClick={() => setBannerError(null)}
              className="text-xs text-red-300 hover:text-white underline cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Primary Column (7 cols): Player Deck, Visualizer, Music Sources, Queue, EQ */}
          <div className="lg:col-span-7 space-y-6">
            {/* Master Deck & Visualizer */}
            <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-xs text-zinc-400">
                    <span>Master Deck</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {clockSync.synced ? `Clock ${clockSync.rttMs} ms` : 'Calibrating clock...'}
                    </span>
                  </div>
                  <h1 className="mt-1 text-xl sm:text-2xl font-bold text-white truncate">
                    {currentTrack ? currentTrack.title : 'No track loaded yet'}
                  </h1>
                </div>

                <button
                  type="button"
                  onClick={handleToggleHostMute}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-medium text-zinc-200 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {hostMuted ? (
                    <>
                      <VolumeX className="w-4 h-4 text-amber-400" />
                      <span>Host Muted</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-4 h-4 text-[#FF5500]" />
                      <span>Host Speaker On</span>
                    </>
                  )}
                </button>
              </div>

              {/* YouTube IFrame Player when a YouTube link is active */}
              {isYouTubeTrack && currentTrack.youtubeId && (
                <div className="mb-4">
                  <YouTubeSyncPlayer
                    videoId={currentTrack.youtubeId}
                    isPlaying={playback.isPlaying}
                    startAtServerTime={playback.startAtServerTime}
                    offsetSeconds={playback.offsetSeconds}
                    clockOffsetMs={clockSync.clockOffsetMs}
                    manualNudgeMs={0}
                    volume={playback.masterVolume}
                    muted={hostMuted}
                    onReady={(dur) => {
                      if (dur > 0) setDurationSeconds(dur);
                    }}
                    onDuration={(dur) => {
                      if (dur > 0) setDurationSeconds(dur);
                    }}
                    onEnded={handleTrackEnded}
                  />
                </div>
              )}

              {/* Real-time Frequency Visualizer */}
              <Visualizer
                isPlaying={playback.isPlaying}
                isYouTube={isYouTubeTrack}
                height={144}
                barCount={42}
              />

              {/* Seek Scrubber */}
              <div className="mt-5">
                <input
                  type="range"
                  aria-label="Seek track position"
                  min={0}
                  max={Math.max(durationSeconds, 1)}
                  step={0.1}
                  value={Math.min(positionSeconds, Math.max(durationSeconds, 1))}
                  disabled={!currentTrack || durationSeconds <= 0}
                  onPointerDown={() => setSeeking(true)}
                  onChange={(e) => setPositionSeconds(Number(e.target.value))}
                  onPointerUp={(e) => handleSeekCommit(Number((e.target as HTMLInputElement).value))}
                  onPointerCancel={() => setSeeking(false)}
                  onBlur={() => setSeeking(false)}
                  onKeyUp={(e) => handleSeekCommit(Number((e.target as HTMLInputElement).value))}
                  className="syncwave-slider w-full"
                />
                <div className="mt-1.5 flex items-center justify-between font-mono tabular-nums text-xs text-zinc-400">
                  <span>{formatTime(positionSeconds)}</span>
                  <span>{durationSeconds > 0 ? formatTime(durationSeconds) : '--:--'}</span>
                </div>
              </div>

              {/* Transport Controls + Master Volume */}
              <div className="mt-5 flex flex-col sm:flex-row items-center justify-between gap-5">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    aria-label="Previous track"
                    disabled={playlist.length < 2}
                    onClick={() => handleSkip(-1)}
                    className="w-11 h-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 flex items-center justify-center text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <SkipBack className="w-5 h-5" />
                  </button>

                  <button
                    type="button"
                    aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                    disabled={!currentTrack || trackLoading}
                    onClick={() => void handlePlayPause()}
                    className="min-w-[128px] h-12 px-6 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] disabled:opacity-45 text-white font-semibold inline-flex items-center justify-center gap-2 shadow-[0_0_24px_rgba(255,85,0,0.35)] transition-all cursor-pointer"
                  >
                    {trackLoading ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Loading</span>
                      </>
                    ) : playback.isPlaying ? (
                      <>
                        <Pause className="w-5 h-5" />
                        <span>Pause</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-5 h-5" />
                        <span>Play Sync</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    aria-label="Next track"
                    disabled={playlist.length < 2}
                    onClick={() => handleSkip(1)}
                    className="w-11 h-11 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 flex items-center justify-center text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
                  >
                    <SkipForward className="w-5 h-5" />
                  </button>
                </div>

                {/* Master Volume */}
                <div className="w-full sm:w-56 flex items-center gap-3">
                  <Volume2 className="w-4 h-4 text-zinc-400 shrink-0" />
                  <input
                    type="range"
                    aria-label="Master room volume"
                    min={0}
                    max={1}
                    step={0.01}
                    value={playback.masterVolume}
                    onChange={(e) => handleMasterVolumeChange(Number(e.target.value))}
                    className="syncwave-slider flex-1"
                  />
                  <span className="font-mono tabular-nums text-xs text-zinc-300 w-9 text-right">
                    {Math.round(playback.masterVolume * 100)}%
                  </span>
                </div>
              </div>
            </section>

            {/* Equalizer & Bass Boost */}
            <EqualizerPanel
              eq={eq}
              onChange={handleEqChange}
              note={
                isYouTubeTrack
                  ? 'YouTube playback stays time-synced across all speakers. Switch to a local device file or CORS-enabled audio URL for live Web Audio EQ & Bass Boost.'
                  : undefined
              }
            />

            {/* Music Sources & Playlist Queue */}
            <section
              onDragOver={handleDragOverFiles}
              onDragLeave={handleDragLeaveFiles}
              onDrop={(e) => void handleDropFiles(e)}
              className={`rounded-2xl bg-[#121216] border p-5 sm:p-6 transition-colors ${
                isDraggingFiles
                  ? 'border-[#FF5500] bg-[#FF5500]/5'
                  : 'border-zinc-800/80'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-100">Music Sources &amp; Queue</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Pick audio files or an entire music folder from your file manager, drag &amp;
                    drop them here, or paste a YouTube / direct audio link
                  </p>
                </div>
                <span className="font-mono tabular-nums text-xs text-zinc-500">
                  {playlist.length} {playlist.length === 1 ? 'track' : 'tracks'}
                </span>
              </div>

              {/* Hidden File Manager Pickers (Files + Full Folder) */}
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.oga,.flac,.opus,.webm,.mp4,.3gp,.amr"
                multiple
                onChange={handleFilePickerChange}
                className="hidden"
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                onChange={handleFilePickerChange}
                className="hidden"
              />

              <div className="flex flex-wrap gap-3 mb-4">
                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleOpenFilePicker}
                  className="inline-flex items-center justify-center gap-2 min-h-[46px] px-5 py-2.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] disabled:opacity-50 text-white text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>
                        Uploading
                        {uploadProgress
                          ? ` ${uploadProgress.current}/${uploadProgress.total}`
                          : '...'}
                      </span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4" />
                      <span>Select Music Files</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => void handleOpenFolderPicker()}
                  className="inline-flex items-center justify-center gap-2 min-h-[46px] px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 disabled:opacity-50 text-zinc-100 text-sm font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FolderOpen className="w-4 h-4 text-[#FF5500]" />
                  <span>Select Music Folder</span>
                </button>

                <button
                  type="button"
                  disabled={uploading}
                  onClick={handleAddDemoBeat}
                  className="inline-flex items-center justify-center gap-2 min-h-[46px] px-4 py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 disabled:opacity-50 text-zinc-300 text-sm font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Sparkles className="w-4 h-4 text-[#FF5500]" />
                  <span>Add Sync Test Beat</span>
                </button>
              </div>

              {uploadProgress && (
                <div className="mb-4 rounded-xl bg-[#0D0D10] border border-zinc-800 px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2 text-xs text-zinc-300 mb-2">
                    <span className="truncate">
                      Uploading {uploadProgress.fileName}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-400 shrink-0">
                      {uploadProgress.current} / {uploadProgress.total}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full bg-[#FF5500] transition-all duration-200"
                      style={{
                        width: `${Math.round(
                          (uploadProgress.current / Math.max(uploadProgress.total, 1)) * 100
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {uploadNotice && !uploadProgress && (
                <div className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-emerald-950/40 border border-emerald-800/60 px-3.5 py-2.5 text-xs text-emerald-200">
                  <span>{uploadNotice}</span>
                  <button
                    type="button"
                    onClick={() => setUploadNotice(null)}
                    className="text-emerald-300 hover:text-white underline shrink-0 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {/* Online Direct Audio URL or YouTube Link Form */}
              <form
                onSubmit={handleAddOnlineUrl}
                className="rounded-xl bg-[#0D0D10] border border-zinc-800/80 p-3.5 mb-5 space-y-2.5"
              >
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                  <Link2 className="w-3.5 h-3.5 text-[#FF5500]" />
                  <span>Add Online Audio URL or YouTube Link</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <input
                    type="url"
                    required
                    value={urlInput}
                    onChange={(e) => setUrlInput(e.target.value)}
                    placeholder="https://youtube.com/watch?v=... or direct .mp3/.wav URL"
                    className="sm:col-span-7 min-h-[44px] px-3.5 rounded-lg bg-[#09090B] border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-[#FF5500] focus:outline-none"
                  />
                  <input
                    type="text"
                    maxLength={80}
                    value={urlTitleInput}
                    onChange={(e) => setUrlTitleInput(e.target.value)}
                    placeholder="Track label (optional)"
                    className="sm:col-span-3 min-h-[44px] px-3.5 rounded-lg bg-[#09090B] border border-zinc-800 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-[#FF5500] focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="sm:col-span-2 min-h-[44px] px-4 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add</span>
                  </button>
                </div>
              </form>

              {/* Playlist Queue List */}
              {playlist.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 px-5 py-8 text-center">
                  <ListMusic className="w-6 h-6 text-zinc-600 mx-auto mb-2" />
                  <p className="text-sm text-zinc-400">
                    Your party queue is empty. Select audio files from your device, add a YouTube
                    link, or load the built-in test beat.
                  </p>
                </div>
              ) : (
                <ul className="divide-y divide-zinc-800/70 rounded-xl bg-[#0D0D10] border border-zinc-800/80 overflow-hidden">
                  {playlist.map((track, idx) => {
                    const isActive = track.id === playback.currentTrackId;
                    return (
                      <li
                        key={track.id}
                        className={`flex items-center justify-between gap-3 px-4 py-3 transition-colors ${
                          isActive ? 'bg-[#FF5500]/10' : 'hover:bg-zinc-900/60'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => void handleSelectTrack(track.id, true)}
                          className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          <span className="font-mono tabular-nums text-xs text-zinc-500 w-5 shrink-0">
                            {idx + 1}
                          </span>
                          <span className="w-8 h-8 rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
                            {track.sourceType === 'youtube' ? (
                              <Youtube className="w-4 h-4 text-red-400" />
                            ) : (
                              <Music
                                className={`w-4 h-4 ${
                                  isActive ? 'text-[#FF5500]' : 'text-zinc-400'
                                }`}
                              />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p
                              className={`text-sm font-medium truncate ${
                                isActive ? 'text-white' : 'text-zinc-200'
                              }`}
                            >
                              {track.title}
                            </p>
                            <p className="text-xs text-zinc-500">
                              {track.sourceType === 'local'
                                ? 'Device Audio'
                                : track.sourceType === 'youtube'
                                  ? 'YouTube Sync'
                                  : 'Online Stream'}
                              {isActive && playback.isPlaying ? ' · Playing' : ''}
                            </p>
                          </div>
                        </button>

                        <button
                          type="button"
                          aria-label={`Remove ${track.title}`}
                          onClick={() => handleRemoveTrack(track.id)}
                          className="w-10 h-10 rounded-lg text-zinc-500 hover:text-red-400 hover:bg-zinc-900 flex items-center justify-center transition-colors shrink-0 cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Right Column (5 cols): Private Room Invite + Connected Devices Monitor */}
          <div className="lg:col-span-5 space-y-6">
            <InvitePanel roomCode={roomCode} invite={invite} loading={inviteLoading} />

            {/* Connected Devices Monitor */}
            <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
              <div className="flex items-center justify-between gap-3 mb-4">
                <div>
                  <h2 className="text-lg font-semibold text-zinc-100">Connected Speakers</h2>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Live NTP round-trip latency and buffer status
                  </p>
                </div>
                <span className="font-mono tabular-nums text-xs text-zinc-400">
                  {clientCount} {clientCount === 1 ? 'guest' : 'guests'}
                </span>
              </div>

              {devices.length === 0 ? (
                <div className="rounded-xl bg-[#0D0D10] border border-zinc-800/80 p-6 text-center">
                  <Users className="w-6 h-6 text-zinc-600 mx-auto mb-2" />
                  <p className="text-sm text-zinc-400">Connecting host console...</p>
                </div>
              ) : (
                <ul className="divide-y divide-zinc-800/70 rounded-xl bg-[#0D0D10] border border-zinc-800/80 overflow-hidden">
                  {devices.map((device) => (
                    <li
                      key={device.id}
                      className="flex items-center justify-between gap-3 px-4 py-3.5"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-100 truncate">
                          {device.name}
                          {device.role === 'host' && (
                            <span className="text-xs font-normal text-zinc-400 ml-1.5">
                              (Host)
                            </span>
                          )}
                        </p>
                        <div className="mt-0.5 flex items-center gap-2 text-xs font-mono tabular-nums">
                          <span
                            className={
                              device.status === 'READY' ? 'text-emerald-400' : 'text-amber-400'
                            }
                          >
                            {device.status}
                          </span>
                          <span className="text-zinc-600" aria-hidden="true">
                            ·
                          </span>
                          <span className="text-zinc-400">{device.pingMs} ms ping</span>
                        </div>
                      </div>

                      {device.role === 'client' && (
                        <button
                          type="button"
                          onClick={() => handleKickDevice(device.id)}
                          aria-label={`Kick ${device.name}`}
                          className="inline-flex items-center gap-1.5 min-h-[38px] px-3 rounded-lg bg-zinc-900 hover:bg-red-950/70 border border-zinc-800 hover:border-red-800/70 text-xs font-medium text-zinc-300 hover:text-red-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          <span>Kick</span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {clientCount === 0 && (
                <p className="mt-3 text-xs text-zinc-500">
                  Have friends scan the QR code or enter PIN{' '}
                  <span className="font-mono text-zinc-300">{roomCode}</span> on their phones to
                  multiply your sound system.
                </p>
              )}
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
