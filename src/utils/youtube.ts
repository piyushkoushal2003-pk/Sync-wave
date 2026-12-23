declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId?: string;
          width?: string | number;
          height?: string | number;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
            onError?: (event: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState: {
        UNSTARTED: -1;
        ENDED: 0;
        PLAYING: 1;
        PAUSED: 2;
        BUFFERING: 3;
        CUED: 5;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

export interface YTPlayerInstance {
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (volume: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

let ytApiPromise: Promise<NonNullable<Window['YT']>> | null = null;

export function loadYouTubeIframeApi(): Promise<NonNullable<Window['YT']>> {
  if (window.YT && window.YT.Player) {
    return Promise.resolve(window.YT);
  }
  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise((resolve, reject) => {
    const previousReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      previousReady?.();
      if (window.YT) {
        resolve(window.YT);
      } else {
        reject(new Error('YouTube IFrame API failed to initialize.'));
      }
    };

    const existing = document.querySelector('script[src="https://www.youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => reject(new Error('Failed to load YouTube IFrame API script.'));
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

/**
 * Extracts a 6-digit Room PIN from a QR code URL, Barcode payload (SYNCWAVE-123456), or plain PIN.
 */
export function parseRoomPinFromScan(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (/^\d{6}$/.test(trimmed)) {
    return trimmed;
  }

  const barcodeMatch = trimmed.match(/SYNCWAVE[-_:]?(\d{6})/i);
  if (barcodeMatch) {
    return barcodeMatch[1];
  }

  try {
    const parsed = new URL(trimmed);
    const pinParam = parsed.searchParams.get('pin');
    if (pinParam && /^\d{6}$/.test(pinParam)) {
      return pinParam;
    }
    const pathMatch = parsed.pathname.match(/\/(?:room|host|join)\/(\d{6})/);
    if (pathMatch) {
      return pathMatch[1];
    }
  } catch {
    // Not a URL; fall through to generic 6-digit match
  }

  const fallback = trimmed.match(/\b(\d{6})\b/);
  return fallback ? fallback[1] : null;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
