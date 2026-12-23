import type { Socket } from 'socket.io-client';

export interface ClockSyncSnapshot {
  clockOffsetMs: number;
  rttMs: number;
  sampleCount: number;
  synced: boolean;
}

interface SyncSample {
  rttMs: number;
  offsetMs: number;
}

type SyncListener = (snapshot: ClockSyncSnapshot) => void;

const MAX_SAMPLES = 5;
const PING_INTERVAL_MS = 2000;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid];
  }
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * NTP-style millisecond clock synchronization using a rolling median
 * of the last 5 ping/pong samples to reject network jitter.
 */
export class ClockSyncClient {
  private socket: Socket;
  private roomCode: string;
  private samples: SyncSample[] = [];
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private burstTimers: Array<ReturnType<typeof setTimeout>> = [];
  private listeners = new Set<SyncListener>();
  private snapshot: ClockSyncSnapshot = {
    clockOffsetMs: 0,
    rttMs: 0,
    sampleCount: 0,
    synced: false,
  };

  private handlePong = (payload: { t0?: number; serverTime?: number }) => {
    if (typeof payload?.t0 !== 'number' || typeof payload?.serverTime !== 'number') {
      return;
    }
    const t1 = Date.now();
    const rttMs = Math.max(0, t1 - payload.t0);
    const offsetMs = payload.serverTime - (payload.t0 + rttMs / 2);

    this.samples.push({ rttMs, offsetMs });
    if (this.samples.length > MAX_SAMPLES) {
      this.samples.shift();
    }

    const medianOffset = median(this.samples.map((s) => s.offsetMs));
    const medianRtt = median(this.samples.map((s) => s.rttMs));

    this.snapshot = {
      clockOffsetMs: Math.round(medianOffset * 10) / 10,
      rttMs: Math.round(medianRtt),
      sampleCount: this.samples.length,
      synced: true,
    };

    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  };

  constructor(socket: Socket, roomCode: string) {
    this.socket = socket;
    this.roomCode = roomCode;
  }

  /**
   * Seeds an immediate approximate offset from room:state.serverTime before
   * the first NTP ping/pong round completes so late joiners don't start seconds off.
   */
  public seedInitialOffset(serverTimeMs: number): void {
    if (this.samples.length > 0 || !Number.isFinite(serverTimeMs)) return;
    const approxOffset = Math.round((serverTimeMs - Date.now()) * 10) / 10;
    this.snapshot = {
      ...this.snapshot,
      clockOffsetMs: approxOffset,
    };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  public start(): void {
    this.stop();
    this.socket.on('sync:pong', this.handlePong);

    // Rapid initial 4-sample calibration burst for immediate millisecond lock
    const burstDelays = [0, 180, 380, 620];
    this.burstTimers = burstDelays.map((delay) =>
      setTimeout(() => {
        this.sendPing();
      }, delay)
    );

    // Steady-state 2-second NTP ping cadence
    this.intervalId = setInterval(() => {
      this.sendPing();
    }, PING_INTERVAL_MS);
  }

  public stop(): void {
    this.socket.off('sync:pong', this.handlePong);
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    for (const timer of this.burstTimers) {
      clearTimeout(timer);
    }
    this.burstTimers = [];
  }

  public subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): ClockSyncSnapshot {
    return this.snapshot;
  }

  public getServerTimeNow(): number {
    return Date.now() + this.snapshot.clockOffsetMs;
  }

  private sendPing(): void {
    if (!this.socket.connected) return;
    this.socket.emit('sync:ping', {
      roomCode: this.roomCode,
      t0: Date.now(),
      rttMs: this.snapshot.synced ? this.snapshot.rttMs : undefined,
    });
  }
}
