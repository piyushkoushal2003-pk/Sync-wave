import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bwipjs from 'bwip-js/node';
import dotenv from 'dotenv';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { Server as SocketIOServer } from 'socket.io';
import type { Socket } from 'socket.io';
import { DEFAULT_EQ_SETTINGS } from './src/types/syncwave.ts';
import type {
  ConnectedDevice,
  DeviceSyncStatus,
  EqPresetName,
  EqSettings,
  PlaybackState,
  RoomPublicState,
  TrackItem,
} from './src/types/syncwave.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const NODE_ENV = process.env.NODE_ENV || 'development';
const UPLOADS_ROOT = path.resolve(__dirname, 'uploads');
const MAX_ACTIVE_ROOMS = 100;
const MAX_CLIENTS_PER_ROOM = 50;
const MAX_FILE_SIZE_BYTES = 30 * 1024 * 1024; // 30 MB per file (safe under 32 MB proxy/Cloud Run cap)
const MAX_FILES_PER_UPLOAD = 20;
const SYNC_LEAD_TIME_MS = 800;
const HOST_RECONNECT_GRACE_MS = 25_000;
const ROOM_IDLE_TTL_MS = 4 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60_000;

const ALLOWED_AUDIO_EXTS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.oga',
  '.flac',
  '.aac',
  '.webm',
  '.opus',
  '.mp4',
  '.mpeg',
  '.mpga',
  '.3gp',
  '.amr',
]);

const VALID_PRESETS = new Set<EqPresetName>([
  'Flat',
  'Bass Boost',
  'Club',
  'Rock',
  'Vocal',
  'Custom',
]);

interface InternalRoom {
  roomCode: string;
  hostToken: string;
  hostSocketId: string | null;
  playlist: TrackItem[];
  playback: PlaybackState;
  eq: EqSettings;
  devices: Map<string, ConnectedDevice>;
  createdAt: number;
  lastActivityAt: number;
  hostDisconnectTimer: ReturnType<typeof setTimeout> | null;
  lastPingBroadcastAt: number;
}

const rooms = new Map<string, InternalRoom>();
const socketMembership = new Map<string, { roomCode: string; role: 'host' | 'client' }>();
const rateBuckets = new Map<string, number[]>();

function isRateLimited(
  ip: string,
  bucket: string,
  maxRequests: number,
  windowMs = RATE_LIMIT_WINDOW_MS
): boolean {
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const timestamps = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (timestamps.length >= maxRequests) {
    rateBuckets.set(key, timestamps);
    return true;
  }
  timestamps.push(now);
  rateBuckets.set(key, timestamps);
  return false;
}

function pruneRateBuckets(): void {
  const now = Date.now();
  for (const [key, timestamps] of rateBuckets.entries()) {
    const fresh = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
    if (fresh.length === 0) {
      rateBuckets.delete(key);
    } else {
      rateBuckets.set(key, fresh);
    }
  }
}

/**
 * Ensures uploads/ exists and removes any stale room folders left behind
 * by a previous ungraceful restart since rooms are ephemeral in-memory sessions.
 */
function initializeUploadsRoot(): void {
  if (!fs.existsSync(UPLOADS_ROOT)) {
    fs.mkdirSync(UPLOADS_ROOT, { recursive: true });
    return;
  }
  try {
    const entries = fs.readdirSync(UPLOADS_ROOT);
    for (const entry of entries) {
      if (/^\d{6}$/.test(entry)) {
        const staleDir = path.resolve(UPLOADS_ROOT, entry);
        if (staleDir.startsWith(UPLOADS_ROOT + path.sep)) {
          fs.rmSync(staleDir, { recursive: true, force: true });
        }
      }
    }
  } catch (error) {
    console.error('[SyncWave] Failed to purge stale upload directories on boot:', error);
  }
}

function isValidRoomCode(code: unknown): code is string {
  return typeof code === 'string' && /^\d{6}$/.test(code);
}

function isValidSafeFilename(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[a-f0-9-]+\.(mp3|wav|m4a|ogg|oga|flac|aac|webm|opus|mp4|mpeg|mpga|3gp|amr)$/i.test(name)
  );
}

function sanitizeDisplayText(input: unknown, fallback: string, maxLen: number): string {
  if (typeof input !== 'string') return fallback;
  const cleaned = input.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return fallback;
  return cleaned.slice(0, maxLen);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function getLanIpv4(): string {
  const interfaces = os.networkInterfaces();
  const candidates: string[] = [];

  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && entry.address) {
        candidates.push(entry.address);
      }
    }
  }

  // Prioritize typical Wi-Fi / mobile hotspot private ranges over link-local
  const wifiPreferred = candidates.find(
    (ip) => ip.startsWith('192.168.') || ip.startsWith('10.') || /^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)
  );
  return wifiPreferred || candidates[0] || '127.0.0.1';
}

function extractYouTubeId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0];
      return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = parsed.pathname.split('/').filter(Boolean);
      if ((parts[0] === 'embed' || parts[0] === 'shorts' || parts[0] === 'live') && parts[1]) {
        return /^[a-zA-Z0-9_-]{11}$/.test(parts[1]) ? parts[1] : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function isValidHttpUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function generateUniqueRoomCode(): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pin = String(crypto.randomInt(100000, 1000000));
    if (!rooms.has(pin)) {
      return pin;
    }
  }
  throw new Error('Unable to allocate a unique 6-digit Room PIN');
}

function getRoomUploadDir(roomCode: string): string {
  const dir = path.resolve(UPLOADS_ROOT, roomCode);
  if (!dir.startsWith(UPLOADS_ROOT + path.sep)) {
    throw new Error('Invalid room upload directory');
  }
  return dir;
}

function cleanupRoomUploads(roomCode: string): void {
  try {
    if (!isValidRoomCode(roomCode)) return;
    const roomDir = getRoomUploadDir(roomCode);
    if (fs.existsSync(roomDir)) {
      fs.rmSync(roomDir, { recursive: true, force: true });
    }
  } catch (error) {
    console.error(`[SyncWave] Failed to clean uploads for room ${roomCode}:`, error);
  }
}

function computeLiveOffsetSeconds(playback: PlaybackState, nowMs = Date.now()): number {
  if (!playback.isPlaying || playback.startAtServerTime === null) {
    return Math.max(0, playback.offsetSeconds);
  }
  const elapsedSeconds = (nowMs - playback.startAtServerTime) / 1000;
  return Math.max(0, playback.offsetSeconds + elapsedSeconds);
}

function serializeRoomState(room: InternalRoom): RoomPublicState {
  return {
    roomCode: room.roomCode,
    playlist: room.playlist,
    playback: { ...room.playback },
    eq: {
      bassBoost: room.eq.bassBoost,
      bands: { ...room.eq.bands },
      preset: room.eq.preset,
    },
    devices: Array.from(room.devices.values()),
    serverTime: Date.now(),
  };
}

function verifyHostAuth(room: InternalRoom, token: unknown, socketId?: string): boolean {
  if (typeof token === 'string' && token.length > 0) {
    const expected = Buffer.from(room.hostToken, 'utf8');
    const provided = Buffer.from(token, 'utf8');
    if (expected.length === provided.length && crypto.timingSafeEqual(expected, provided)) {
      return true;
    }
  }
  if (socketId && room.hostSocketId && room.hostSocketId === socketId) {
    return true;
  }
  return false;
}

function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    return header.slice(7).trim();
  }
  return '';
}

function resolveJoinUrls(req: Request, roomCode: string): {
  joinUrl: string;
  lanIp: string;
  lanUrl: string;
} {
  const lanIp = getLanIpv4();
  const lanUrl = `http://${lanIp}:${PORT}/join?pin=${roomCode}`;

  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)
    ?.split(',')[0]
    ?.trim();
  const rawHost = forwardedHost || req.headers.host || `${lanIp}:${PORT}`;
  const proto = forwardedProto || req.protocol || 'http';

  const hostnameOnly = rawHost.split(':')[0]?.toLowerCase() || '';
  const isLocalHost =
    hostnameOnly === 'localhost' ||
    hostnameOnly === '127.0.0.1' ||
    hostnameOnly === '0.0.0.0';

  const joinUrl = isLocalHost
    ? lanUrl
    : `${proto}://${rawHost}/join?pin=${roomCode}`;

  return { joinUrl, lanIp, lanUrl };
}

function formatUploadError(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: string }).code;
    if (code === 'LIMIT_FILE_SIZE') {
      return 'Audio file exceeds the 30 MB per-file limit.';
    }
    if (code === 'LIMIT_FILE_COUNT') {
      return `You can upload up to ${MAX_FILES_PER_UPLOAD} audio files per batch.`;
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return 'Audio upload failed.';
}

async function startServer(): Promise<void> {
  initializeUploadsRoot();

  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Baseline security headers (without X-Frame-Options so preview iframes continue working)
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(self)');
    next();
  });

  const httpServer = http.createServer(app);
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (!origin) {
        callback(null, true);
        return;
      }
      try {
        const parsedOrigin = new URL(origin);
        const originHost = parsedOrigin.host.toLowerCase();
        const originHostname = parsedOrigin.hostname.toLowerCase();
        const forwardedHost = (
          (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim() ||
          req.headers.host ||
          ''
        ).toLowerCase();

        const isSameOrigin = Boolean(forwardedHost && originHost === forwardedHost);
        const isLocalOrLan =
          originHostname === 'localhost' ||
          originHostname === '127.0.0.1' ||
          originHostname.startsWith('192.168.') ||
          originHostname.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(originHostname) ||
          originHostname.endsWith('.local');

        const appUrlHost = process.env.APP_URL
          ? (() => {
              try {
                return new URL(process.env.APP_URL).host.toLowerCase();
              } catch {
                return '';
              }
            })()
          : '';

        const allowed =
          isSameOrigin ||
          isLocalOrLan ||
          Boolean(appUrlHost && originHost === appUrlHost) ||
          NODE_ENV !== 'production';

        callback(null, allowed);
      } catch {
        callback(null, false);
      }
    },
    pingInterval: 10000,
    pingTimeout: 25000,
    maxHttpBufferSize: 1e6,
  });

  function closeAndCleanupRoom(roomCode: string, reason: string): void {
    const room = rooms.get(roomCode);
    if (!room) return;

    if (room.hostDisconnectTimer) {
      clearTimeout(room.hostDisconnectTimer);
      room.hostDisconnectTimer = null;
    }

    io.to(roomCode).emit('room:closed', { roomCode, reason });

    for (const [sockId, membership] of socketMembership.entries()) {
      if (membership.roomCode === roomCode) {
        socketMembership.delete(sockId);
      }
    }

    io.in(roomCode).socketsLeave(roomCode);
    rooms.delete(roomCode);
    cleanupRoomUploads(roomCode);
  }

  // Multer storage with strict roomCode validation and safe random filenames
  const audioStorage = multer.diskStorage({
    destination: (req, _file, cb) => {
      const roomCode = req.params.roomCode;
      if (!isValidRoomCode(roomCode)) {
        cb(new Error('Invalid Room PIN'), '');
        return;
      }
      const room = rooms.get(roomCode);
      if (!room) {
        cb(new Error('Room not found'), '');
        return;
      }
      const dir = getRoomUploadDir(roomCode);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const safeExt = ALLOWED_AUDIO_EXTS.has(ext) ? ext : '.mp3';
      const safeName = `${crypto.randomUUID()}${safeExt}`;
      cb(null, safeName);
    },
  });

  const uploadMiddleware = multer({
    storage: audioStorage,
    limits: {
      fileSize: MAX_FILE_SIZE_BYTES,
      files: MAX_FILES_PER_UPLOAD,
    },
    fileFilter: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      const mime = (file.mimetype || '').toLowerCase();
      // Mobile browsers sometimes report empty MIME, octet-stream, or video/mp4 for audio files
      const validMime =
        mime === '' ||
        mime.startsWith('audio/') ||
        mime === 'video/webm' ||
        mime === 'video/mp4' ||
        mime === 'video/3gpp' ||
        mime === 'application/ogg' ||
        mime === 'application/octet-stream';
      if ((ALLOWED_AUDIO_EXTS.has(ext) && validMime) || mime.startsWith('audio/')) {
        cb(null, true);
      } else {
        // Silently skip non-audio files inside uploaded folders instead of failing the batch
        cb(null, false);
      }
    },
  });

  // Health & network info
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      lanIp: getLanIpv4(),
      activeRooms: rooms.size,
      serverTime: Date.now(),
    });
  });

  // Create a new private room
  app.post('/api/rooms', (req: Request, res: Response) => {
    const clientIp = req.ip || 'unknown';
    if (isRateLimited(clientIp, 'create-room', 20, RATE_LIMIT_WINDOW_MS)) {
      res.status(429).json({ error: 'Too many rooms created recently. Please wait a moment.' });
      return;
    }

    if (rooms.size >= MAX_ACTIVE_ROOMS) {
      res.status(503).json({ error: 'Server room capacity reached. Try again shortly.' });
      return;
    }

    const roomCode = generateUniqueRoomCode();
    const hostToken = crypto.randomBytes(24).toString('hex');
    const now = Date.now();

    const room: InternalRoom = {
      roomCode,
      hostToken,
      hostSocketId: null,
      playlist: [],
      playback: {
        currentTrackId: null,
        isPlaying: false,
        offsetSeconds: 0,
        startAtServerTime: null,
        masterVolume: 0.9,
      },
      eq: {
        bassBoost: DEFAULT_EQ_SETTINGS.bassBoost,
        bands: { ...DEFAULT_EQ_SETTINGS.bands },
        preset: DEFAULT_EQ_SETTINGS.preset,
      },
      devices: new Map(),
      createdAt: now,
      lastActivityAt: now,
      hostDisconnectTimer: null,
      lastPingBroadcastAt: 0,
    };

    rooms.set(roomCode, room);
    res.status(201).json({
      roomCode,
      hostToken,
      lanIp: getLanIpv4(),
      serverTime: now,
    });
  });

  // Check if room exists (used by Join Party page)
  app.get('/api/rooms/:roomCode', (req: Request, res: Response) => {
    const { roomCode } = req.params;
    if (!isValidRoomCode(roomCode)) {
      res.status(400).json({ exists: false, error: 'Room PIN must be 6 digits.' });
      return;
    }

    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ exists: false, error: 'Room not found or has ended.' });
      return;
    }

    const activeTrack = room.playlist.find((t) => t.id === room.playback.currentTrackId) || null;
    res.json({
      exists: true,
      roomCode: room.roomCode,
      deviceCount: room.devices.size,
      currentTrackTitle: activeTrack?.title || null,
    });
  });

  // Generate QR Code and 1D Code128 Barcode for a room
  app.get('/api/rooms/:roomCode/invite', async (req: Request, res: Response) => {
    const { roomCode } = req.params;
    if (!isValidRoomCode(roomCode)) {
      res.status(400).json({ error: 'Invalid 6-digit Room PIN.' });
      return;
    }

    const room = rooms.get(roomCode);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    try {
      const { joinUrl, lanIp, lanUrl } = resolveJoinUrls(req, roomCode);
      const qrCodeDataUrl = await QRCode.toDataURL(joinUrl, {
        width: 300,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#09090B',
          light: '#FFFFFF',
        },
      });

      const barcodeBuffer = await bwipjs.toBuffer({
        bcid: 'code128',
        text: `SYNCWAVE-${roomCode}`,
        scale: 3,
        height: 12,
        includetext: true,
        textxalign: 'center',
        backgroundcolor: 'ffffff',
        barcolor: '09090b',
        paddingwidth: 10,
        paddingheight: 6,
      });

      const barcodeDataUrl = `data:image/png;base64,${barcodeBuffer.toString('base64')}`;

      res.json({
        roomCode,
        joinUrl,
        lanIp,
        lanUrl,
        qrCodeDataUrl,
        barcodeDataUrl,
      });
    } catch (error) {
      console.error('[SyncWave] Invite generation failed:', error);
      res.status(500).json({ error: 'Could not generate invite codes.' });
    }
  });

  // Upload downloaded local audio files from Host device
  app.post(
    '/api/rooms/:roomCode/upload',
    (req: Request, res: Response, next: NextFunction) => {
      const clientIp = req.ip || 'unknown';
      // Allow folder imports (sequential single-file uploads) up to 180 files/minute
      if (isRateLimited(clientIp, 'upload-audio', 180, RATE_LIMIT_WINDOW_MS)) {
        res.status(429).json({ error: 'Upload rate limit exceeded. Please wait a moment.' });
        return;
      }

      const { roomCode } = req.params;
      if (!isValidRoomCode(roomCode)) {
        res.status(400).json({ error: 'Invalid Room PIN.' });
        return;
      }

      const room = rooms.get(roomCode);
      if (!room) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }

      const token = extractBearerToken(req);
      if (!verifyHostAuth(room, token)) {
        res.status(403).json({ error: 'Only the room host can upload audio tracks.' });
        return;
      }

      uploadMiddleware.array('audioFiles', MAX_FILES_PER_UPLOAD)(req, res, (err) => {
        if (err) {
          res.status(400).json({ error: formatUploadError(err) });
          return;
        }
        next();
      });
    },
    (req: Request, res: Response) => {
      const { roomCode } = req.params;
      const room = rooms.get(roomCode);
      if (!room) {
        res.status(404).json({ error: 'Room not found.' });
        return;
      }

      const files = (req.files as Express.Multer.File[] | undefined) || [];
      if (files.length === 0) {
        res.status(400).json({ error: 'No audio files were provided.' });
        return;
      }

      const addedTracks: TrackItem[] = files.map((file) => {
        const baseName = path.basename(file.originalname, path.extname(file.originalname));
        const cleanTitle = sanitizeDisplayText(baseName, 'Untitled Track', 120);
        return {
          id: crypto.randomUUID(),
          title: cleanTitle,
          sourceType: 'local',
          url: `/api/uploads/${roomCode}/${file.filename}`,
          filename: file.filename,
          mimeType: file.mimetype || 'audio/mpeg',
          addedAt: Date.now(),
        };
      });

      room.playlist.push(...addedTracks);
      room.lastActivityAt = Date.now();

      io.to(roomCode).emit('playlist:update', { playlist: room.playlist });

      // Auto-select the first uploaded track if nothing is loaded yet
      if (!room.playback.currentTrackId && addedTracks.length > 0) {
        room.playback.currentTrackId = addedTracks[0].id;
        room.playback.isPlaying = false;
        room.playback.offsetSeconds = 0;
        room.playback.startAtServerTime = null;
        io.to(roomCode).emit('track:load', {
          track: addedTracks[0],
          playback: { ...room.playback },
        });
      }

      res.status(201).json({
        tracks: addedTracks,
        playlist: room.playlist,
      });
    }
  );

  // Stream uploaded local audio files safely with strict path confinement
  app.get('/api/uploads/:roomCode/:filename', (req: Request, res: Response) => {
    const { roomCode, filename } = req.params;
    if (!isValidRoomCode(roomCode) || !isValidSafeFilename(filename)) {
      res.status(400).json({ error: 'Invalid audio path.' });
      return;
    }

    if (!rooms.has(roomCode)) {
      res.status(404).json({ error: 'Room session has ended.' });
      return;
    }

    const roomDir = getRoomUploadDir(roomCode);
    const resolvedFile = path.resolve(roomDir, filename);
    if (!resolvedFile.startsWith(roomDir + path.sep)) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    if (!fs.existsSync(resolvedFile)) {
      res.status(404).json({ error: 'Audio file not found.' });
      return;
    }

    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.sendFile(resolvedFile);
  });

  // Ensure unmatched /api/* routes always return clean JSON 404 (never index.html)
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Room-scoped Socket.io controller
  io.on('connection', (socket: Socket) => {
    // Host attaches to their room
    socket.on(
      'host:join',
      (payload: { roomCode?: string; hostToken?: string; deviceName?: string }) => {
        const { roomCode, hostToken, deviceName } = payload || {};
        if (!isValidRoomCode(roomCode)) {
          socket.emit('room:error', { message: 'Invalid 6-digit Room PIN.' });
          return;
        }

        const room = rooms.get(roomCode);
        if (!room) {
          socket.emit('room:error', { message: 'This room no longer exists.' });
          return;
        }

        if (!verifyHostAuth(room, hostToken)) {
          socket.emit('room:error', { message: 'Host authorization failed for this room.' });
          return;
        }

        if (room.hostDisconnectTimer) {
          clearTimeout(room.hostDisconnectTimer);
          room.hostDisconnectTimer = null;
        }

        // Remove previous host socket record if reconnecting
        if (room.hostSocketId && room.hostSocketId !== socket.id) {
          room.devices.delete(room.hostSocketId);
          socketMembership.delete(room.hostSocketId);
        }

        room.hostSocketId = socket.id;
        room.lastActivityAt = Date.now();
        socket.join(roomCode);
        socketMembership.set(socket.id, { roomCode, role: 'host' });

        room.devices.set(socket.id, {
          id: socket.id,
          name: sanitizeDisplayText(deviceName, 'Host Device', 40),
          role: 'host',
          pingMs: 0,
          status: 'READY',
          joinedAt: Date.now(),
        });

        socket.emit('room:state', serializeRoomState(room));
        io.to(roomCode).emit('devices:update', {
          devices: Array.from(room.devices.values()),
        });
      }
    );

    // Client speaker joins a private room
    socket.on('client:join', (payload: { roomCode?: string; deviceName?: string }) => {
      const { roomCode, deviceName } = payload || {};
      if (!isValidRoomCode(roomCode)) {
        socket.emit('room:error', { message: 'Invalid 6-digit Room PIN.' });
        return;
      }

      const room = rooms.get(roomCode);
      if (!room) {
        socket.emit('room:error', { message: 'Room not found or already closed.' });
        return;
      }

      if (room.devices.size >= MAX_CLIENTS_PER_ROOM + 1 && !room.devices.has(socket.id)) {
        socket.emit('room:error', { message: 'This party room is full.' });
        return;
      }

      room.lastActivityAt = Date.now();
      socket.join(roomCode);
      socketMembership.set(socket.id, { roomCode, role: 'client' });

      const cleanName = sanitizeDisplayText(deviceName, 'Guest Speaker', 40);
      room.devices.set(socket.id, {
        id: socket.id,
        name: cleanName,
        role: 'client',
        pingMs: 0,
        status: room.playback.currentTrackId ? 'BUFFERING' : 'READY',
        joinedAt: Date.now(),
      });

      socket.emit('room:state', serializeRoomState(room));
      io.to(roomCode).emit('devices:update', {
        devices: Array.from(room.devices.values()),
      });
    });

    // NTP-style millisecond clock sync ping/pong
    socket.on(
      'sync:ping',
      (payload: { roomCode?: string; t0?: number; rttMs?: number }) => {
        const now = Date.now();
        const { roomCode, t0, rttMs } = payload || {};
        if (typeof t0 !== 'number' || !Number.isFinite(t0)) return;

        socket.emit('sync:pong', {
          t0,
          serverTime: now,
        });

        if (isValidRoomCode(roomCode) && typeof rttMs === 'number' && Number.isFinite(rttMs)) {
          const room = rooms.get(roomCode);
          const device = room?.devices.get(socket.id);
          if (room && device) {
            const clampedPing = Math.round(clampNumber(rttMs, 0, 9999, 0));
            const changed = Math.abs(device.pingMs - clampedPing) >= 2;
            device.pingMs = clampedPing;
            if (changed && now - room.lastPingBroadcastAt > 1500) {
              room.lastPingBroadcastAt = now;
              io.to(roomCode).emit('devices:update', {
                devices: Array.from(room.devices.values()),
              });
            }
          }
        }
      }
    );

    // Client or Host updates readiness status (READY / BUFFERING)
    socket.on(
      'device:status',
      (payload: { roomCode?: string; status?: DeviceSyncStatus }) => {
        const { roomCode, status } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        if (status !== 'READY' && status !== 'BUFFERING') return;

        const room = rooms.get(roomCode);
        const device = room?.devices.get(socket.id);
        if (!room || !device) return;

        if (device.status !== status) {
          device.status = status;
          io.to(roomCode).emit('devices:update', {
            devices: Array.from(room.devices.values()),
          });
        }
      }
    );

    // Host adds an online audio URL or YouTube link
    socket.on(
      'track:add-url',
      (payload: { roomCode?: string; hostToken?: string; url?: string; title?: string }) => {
        const { roomCode, hostToken, url, title } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) {
          socket.emit('room:error', { message: 'Unauthorized host action.' });
          return;
        }

        if (!isValidHttpUrl(url)) {
          socket.emit('room:error', {
            message: 'Please enter a valid http:// or https:// audio or YouTube URL.',
          });
          return;
        }

        const trimmedUrl = url.trim();
        const youtubeId = extractYouTubeId(trimmedUrl);
        let fallbackTitle = 'Online Stream';
        if (youtubeId) {
          fallbackTitle = `YouTube Video (${youtubeId})`;
        } else {
          try {
            const parsed = new URL(trimmedUrl);
            const lastSeg = decodeURIComponent(
              parsed.pathname.split('/').filter(Boolean).pop() || ''
            );
            fallbackTitle = lastSeg.replace(/\.[^.]+$/, '') || parsed.hostname;
          } catch {
            fallbackTitle = 'Online Audio Stream';
          }
        }

        const track: TrackItem = {
          id: crypto.randomUUID(),
          title: sanitizeDisplayText(title, fallbackTitle, 120),
          sourceType: youtubeId ? 'youtube' : 'url',
          url: trimmedUrl,
          youtubeId: youtubeId || undefined,
          addedAt: Date.now(),
        };

        room.playlist.push(track);
        room.lastActivityAt = Date.now();

        io.to(roomCode).emit('playlist:update', { playlist: room.playlist });

        if (!room.playback.currentTrackId) {
          room.playback.currentTrackId = track.id;
          room.playback.isPlaying = false;
          room.playback.offsetSeconds = 0;
          room.playback.startAtServerTime = null;
          io.to(roomCode).emit('track:load', {
            track,
            playback: { ...room.playback },
          });
        }
      }
    );

    // Host loads/selects a specific track from the playlist
    socket.on(
      'track:load',
      (payload: {
        roomCode?: string;
        hostToken?: string;
        trackId?: string;
        autoPlay?: boolean;
      }) => {
        const { roomCode, hostToken, trackId, autoPlay } = payload || {};
        if (!isValidRoomCode(roomCode) || typeof trackId !== 'string') return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        const track = room.playlist.find((t) => t.id === trackId);
        if (!track) return;

        room.lastActivityAt = Date.now();
        room.playback.currentTrackId = track.id;
        room.playback.offsetSeconds = 0;
        room.playback.isPlaying = false;
        room.playback.startAtServerTime = null;

        // Mark guest devices as BUFFERING until they decode the new track
        for (const dev of room.devices.values()) {
          if (dev.role === 'client') {
            dev.status = 'BUFFERING';
          }
        }

        io.to(roomCode).emit('devices:update', {
          devices: Array.from(room.devices.values()),
        });
        io.to(roomCode).emit('track:load', {
          track,
          playback: { ...room.playback },
        });

        if (autoPlay) {
          const startAtServerTime = Date.now() + SYNC_LEAD_TIME_MS;
          room.playback.isPlaying = true;
          room.playback.startAtServerTime = startAtServerTime;
          io.to(roomCode).emit('playback:play', {
            trackId: track.id,
            offsetSeconds: 0,
            startAtServerTime,
            masterVolume: room.playback.masterVolume,
          });
        }
      }
    );

    // Host removes a track from playlist
    socket.on(
      'track:remove',
      (payload: { roomCode?: string; hostToken?: string; trackId?: string }) => {
        const { roomCode, hostToken, trackId } = payload || {};
        if (!isValidRoomCode(roomCode) || typeof trackId !== 'string') return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        const idx = room.playlist.findIndex((t) => t.id === trackId);
        if (idx === -1) return;

        const [removed] = room.playlist.splice(idx, 1);
        room.lastActivityAt = Date.now();

        if (
          removed.sourceType === 'local' &&
          removed.filename &&
          isValidSafeFilename(removed.filename)
        ) {
          try {
            const roomDir = getRoomUploadDir(roomCode);
            const targetFile = path.resolve(roomDir, removed.filename);
            if (targetFile.startsWith(roomDir + path.sep) && fs.existsSync(targetFile)) {
              fs.unlinkSync(targetFile);
            }
          } catch {
            // Non-fatal file unlink error
          }
        }

        io.to(roomCode).emit('playlist:update', { playlist: room.playlist });

        if (room.playback.currentTrackId === removed.id) {
          const nextTrack = room.playlist[idx] || room.playlist[0] || null;
          room.playback.currentTrackId = nextTrack ? nextTrack.id : null;
          room.playback.isPlaying = false;
          room.playback.offsetSeconds = 0;
          room.playback.startAtServerTime = null;
          io.to(roomCode).emit('track:load', {
            track: nextTrack,
            playback: { ...room.playback },
          });
        }
      }
    );

    // Host triggers synchronized Play (startAtServerTime = Date.now() + 800)
    socket.on(
      'playback:play',
      (payload: { roomCode?: string; hostToken?: string; offsetSeconds?: number }) => {
        const { roomCode, hostToken, offsetSeconds } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        if (!room.playback.currentTrackId && room.playlist.length > 0) {
          room.playback.currentTrackId = room.playlist[0].id;
        }
        if (!room.playback.currentTrackId) return;

        const safeOffset = clampNumber(
          offsetSeconds,
          0,
          86400,
          computeLiveOffsetSeconds(room.playback)
        );
        const startAtServerTime = Date.now() + SYNC_LEAD_TIME_MS;

        room.playback.isPlaying = true;
        room.playback.offsetSeconds = safeOffset;
        room.playback.startAtServerTime = startAtServerTime;
        room.lastActivityAt = Date.now();

        io.to(roomCode).emit('playback:play', {
          trackId: room.playback.currentTrackId,
          offsetSeconds: safeOffset,
          startAtServerTime,
          masterVolume: room.playback.masterVolume,
        });
      }
    );

    // Host triggers synchronized Pause
    socket.on(
      'playback:pause',
      (payload: { roomCode?: string; hostToken?: string; offsetSeconds?: number }) => {
        const { roomCode, hostToken, offsetSeconds } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        const computed = computeLiveOffsetSeconds(room.playback);
        const safeOffset = clampNumber(offsetSeconds, 0, 86400, computed);

        room.playback.isPlaying = false;
        room.playback.offsetSeconds = safeOffset;
        room.playback.startAtServerTime = null;
        room.lastActivityAt = Date.now();

        io.to(roomCode).emit('playback:pause', {
          offsetSeconds: safeOffset,
        });
      }
    );

    // Host triggers synchronized Seek (schedules startAtServerTime = Date.now() + 800 if playing)
    socket.on(
      'playback:seek',
      (payload: { roomCode?: string; hostToken?: string; offsetSeconds?: number }) => {
        const { roomCode, hostToken, offsetSeconds } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        const safeOffset = clampNumber(offsetSeconds, 0, 86400, 0);
        room.playback.offsetSeconds = safeOffset;
        room.lastActivityAt = Date.now();

        if (room.playback.isPlaying) {
          const startAtServerTime = Date.now() + SYNC_LEAD_TIME_MS;
          room.playback.startAtServerTime = startAtServerTime;
          io.to(roomCode).emit('playback:seek', {
            offsetSeconds: safeOffset,
            isPlaying: true,
            startAtServerTime,
          });
        } else {
          room.playback.startAtServerTime = null;
          io.to(roomCode).emit('playback:seek', {
            offsetSeconds: safeOffset,
            isPlaying: false,
            startAtServerTime: null,
          });
        }
      }
    );

    // Host broadcasts real-time Bass Boost & 5-Band EQ changes
    socket.on(
      'eq:update',
      (payload: { roomCode?: string; hostToken?: string; eq?: EqSettings }) => {
        const { roomCode, hostToken, eq } = payload || {};
        if (!isValidRoomCode(roomCode) || !eq || !eq.bands) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        const sanitizedEq: EqSettings = {
          bassBoost: clampNumber(eq.bassBoost, 0, 15, 0),
          bands: {
            hz60: clampNumber(eq.bands.hz60, -12, 12, 0),
            hz230: clampNumber(eq.bands.hz230, -12, 12, 0),
            hz910: clampNumber(eq.bands.hz910, -12, 12, 0),
            hz3600: clampNumber(eq.bands.hz3600, -12, 12, 0),
            hz14000: clampNumber(eq.bands.hz14000, -12, 12, 0),
          },
          preset: VALID_PRESETS.has(eq.preset) ? eq.preset : 'Custom',
        };

        room.eq = sanitizedEq;
        room.lastActivityAt = Date.now();
        io.to(roomCode).emit('eq:update', { eq: sanitizedEq });
      }
    );

    // Host updates Master Volume across all speakers
    socket.on(
      'volume:update',
      (payload: { roomCode?: string; hostToken?: string; masterVolume?: number }) => {
        const { roomCode, hostToken, masterVolume } = payload || {};
        if (!isValidRoomCode(roomCode)) return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

        room.playback.masterVolume = clampNumber(masterVolume, 0, 1, 0.9);
        room.lastActivityAt = Date.now();
        io.to(roomCode).emit('volume:update', {
          masterVolume: room.playback.masterVolume,
        });
      }
    );

    // Host kicks an individual client speaker
    socket.on(
      'device:kick',
      (payload: { roomCode?: string; hostToken?: string; targetSocketId?: string }) => {
        const { roomCode, hostToken, targetSocketId } = payload || {};
        if (!isValidRoomCode(roomCode) || typeof targetSocketId !== 'string') return;
        const room = rooms.get(roomCode);
        if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;
        if (targetSocketId === room.hostSocketId) return;

        const targetSocket = io.sockets.sockets.get(targetSocketId);
        if (targetSocket) {
          targetSocket.emit('device:kicked', {
            roomCode,
            reason: 'You were removed from the room by the host.',
          });
          targetSocket.leave(roomCode);
        }

        room.devices.delete(targetSocketId);
        socketMembership.delete(targetSocketId);
        io.to(roomCode).emit('devices:update', {
          devices: Array.from(room.devices.values()),
        });
      }
    );

    // Client cleanly leaves a room
    socket.on('client:leave', (payload: { roomCode?: string }) => {
      const { roomCode } = payload || {};
      const membership = socketMembership.get(socket.id);
      const targetCode = isValidRoomCode(roomCode) ? roomCode : membership?.roomCode;
      if (!targetCode) return;

      const room = rooms.get(targetCode);
      socket.leave(targetCode);
      socketMembership.delete(socket.id);

      if (room) {
        room.devices.delete(socket.id);
        io.to(targetCode).emit('devices:update', {
          devices: Array.from(room.devices.values()),
        });
      }
    });

    // Host explicitly ends the room and cleans up session files
    socket.on('room:close', (payload: { roomCode?: string; hostToken?: string }) => {
      const { roomCode, hostToken } = payload || {};
      if (!isValidRoomCode(roomCode)) return;
      const room = rooms.get(roomCode);
      if (!room || !verifyHostAuth(room, hostToken, socket.id)) return;

      closeAndCleanupRoom(roomCode, 'The host ended this party session.');
    });

    // Socket disconnect cleanup
    socket.on('disconnect', () => {
      const membership = socketMembership.get(socket.id);
      socketMembership.delete(socket.id);
      if (!membership) return;

      const room = rooms.get(membership.roomCode);
      if (!room) return;

      room.devices.delete(socket.id);
      io.to(room.roomCode).emit('devices:update', {
        devices: Array.from(room.devices.values()),
      });

      if (membership.role === 'host' && room.hostSocketId === socket.id) {
        room.hostSocketId = null;
        if (room.hostDisconnectTimer) {
          clearTimeout(room.hostDisconnectTimer);
        }
        room.hostDisconnectTimer = setTimeout(() => {
          const current = rooms.get(room.roomCode);
          if (current && current.hostSocketId === null) {
            closeAndCleanupRoom(room.roomCode, 'Host disconnected and the room closed.');
          }
        }, HOST_RECONNECT_GRACE_MS);
      }
    });
  });

  // Periodic idle room cleanup & rate-limit map pruning (every 5 minutes)
  const sweepInterval = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      if (now - room.lastActivityAt > ROOM_IDLE_TTL_MS) {
        closeAndCleanupRoom(code, 'Room expired due to inactivity.');
      }
    }
    pruneRateBuckets();
  }, 5 * 60 * 1000);
  sweepInterval.unref();

  // Mount Vite middleware in development, or serve static dist/ in production
  if (NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distDir, {
        index: false,
        maxAge: '7d',
        setHeaders: (res, filePath) => {
          if (
            filePath.endsWith('sw.js') ||
            filePath.endsWith('manifest.webmanifest') ||
            filePath.endsWith('registerSW.js')
          ) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      })
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Final Express error middleware (never expose stack traces in production)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[SyncWave] Unhandled HTTP error:', err);
    if (res.headersSent) return;
    res.status(500).json({ error: 'Internal server error.' });
  });

  // Graceful cleanup of temporary uploaded audio and sockets on server exit
  let shuttingDown = false;
  const handleShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const code of Array.from(rooms.keys())) {
      closeAndCleanupRoom(code, 'Server shutting down.');
    }
    io.close();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', handleShutdown);
  process.on('SIGTERM', handleShutdown);

  httpServer.listen(PORT, '0.0.0.0', () => {
    const lanIp = getLanIpv4();
    console.log(`[SyncWave] Server running on http://localhost:${PORT}`);
    console.log(`[SyncWave] Local Wi-Fi / Hotspot URL: http://${lanIp}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[SyncWave] Fatal startup error:', err);
  process.exit(1);
});
