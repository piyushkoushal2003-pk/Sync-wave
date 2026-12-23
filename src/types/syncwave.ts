export type TrackSourceType = 'local' | 'url' | 'youtube';

export type DeviceSyncStatus = 'READY' | 'BUFFERING';

export interface TrackItem {
  id: string;
  title: string;
  sourceType: TrackSourceType;
  url: string;
  youtubeId?: string;
  durationSeconds?: number;
  filename?: string;
  mimeType?: string;
  addedAt: number;
}

export interface EqBands {
  hz60: number;
  hz230: number;
  hz910: number;
  hz3600: number;
  hz14000: number;
}

export type EqPresetName = 'Flat' | 'Bass Boost' | 'Club' | 'Rock' | 'Vocal' | 'Custom';

export interface EqSettings {
  bassBoost: number; // 0 to +15 dB
  bands: EqBands; // -12 to +12 dB
  preset: EqPresetName;
}

export interface PlaybackState {
  currentTrackId: string | null;
  isPlaying: boolean;
  offsetSeconds: number;
  startAtServerTime: number | null;
  masterVolume: number; // 0 to 1
}

export interface ConnectedDevice {
  id: string;
  name: string;
  role: 'host' | 'client';
  pingMs: number;
  status: DeviceSyncStatus;
  joinedAt: number;
}

export interface RoomPublicState {
  roomCode: string;
  playlist: TrackItem[];
  playback: PlaybackState;
  eq: EqSettings;
  devices: ConnectedDevice[];
  serverTime: number;
}

export interface RoomInvitePayload {
  roomCode: string;
  joinUrl: string;
  lanIp: string;
  lanUrl: string;
  qrCodeDataUrl: string;
  barcodeDataUrl: string;
}

export const EQ_PRESETS: Record<Exclude<EqPresetName, 'Custom'>, { bassBoost: number; bands: EqBands }> = {
  Flat: {
    bassBoost: 0,
    bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
  },
  'Bass Boost': {
    bassBoost: 10,
    bands: { hz60: 6, hz230: 3, hz910: 0, hz3600: 1, hz14000: 2 },
  },
  Club: {
    bassBoost: 12,
    bands: { hz60: 7, hz230: 4, hz910: -1, hz3600: 3, hz14000: 5 },
  },
  Rock: {
    bassBoost: 5,
    bands: { hz60: 4, hz230: 2, hz910: -2, hz3600: 4, hz14000: 5 },
  },
  Vocal: {
    bassBoost: 1,
    bands: { hz60: -2, hz230: 1, hz910: 5, hz3600: 4, hz14000: 1 },
  },
};

export const DEFAULT_EQ_SETTINGS: EqSettings = {
  bassBoost: 0,
  bands: { hz60: 0, hz230: 0, hz910: 0, hz3600: 0, hz14000: 0 },
  preset: 'Flat',
};
