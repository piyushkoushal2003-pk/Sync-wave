import { useEffect } from 'react';

/**
 * Keeps mobile phone and tablet screens awake while acting as a SyncWave speaker
 * or host console, and automatically re-acquires the lock after tab switches.
 */
export function useWakeLock(active: boolean, onVisible?: () => void): void {
  useEffect(() => {
    if (!active) return;

    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = async () => {
      try {
        if (!('wakeLock' in navigator) || disposed || document.visibilityState !== 'visible') {
          return;
        }
        sentinel = await navigator.wakeLock.request('screen');
      } catch {
        // Wake lock is optional and may be blocked by low-battery mode or browser policy
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void acquire();
        onVisible?.();
      }
    };

    void acquire();
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (sentinel && !sentinel.released) {
        void sentinel.release().catch(() => {});
      }
    };
  }, [active, onVisible]);
}
