import { createContext, useContext, useState } from 'react';
import type { ReactNode } from 'react';

interface SessionState {
  hostRoomCode: string | null;
  hostToken: string | null;
  deviceName: string;
  audioUnlocked: boolean;
  setHostSession: (roomCode: string, token: string) => void;
  clearHostSession: () => void;
  setDeviceName: (name: string) => void;
  setAudioUnlocked: (unlocked: boolean) => void;
}

const SessionContext = createContext<SessionState | null>(null);

function getDefaultDeviceName(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/iPhone/i.test(ua)) return 'iPhone Speaker';
  if (/iPad/i.test(ua)) return 'iPad Speaker';
  if (/Android/i.test(ua)) return 'Android Speaker';
  if (/Mac/i.test(ua)) return 'MacBook Speaker';
  if (/Windows/i.test(ua)) return 'Windows Speaker';
  return 'SyncWave Speaker';
}

/**
 * Holds host session credentials and audio unlock state strictly in React memory
 * (never persisting auth tokens to localStorage).
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const [hostRoomCode, setHostRoomCode] = useState<string | null>(null);
  const [hostToken, setHostToken] = useState<string | null>(null);
  const [deviceName, setDeviceName] = useState<string>(() => getDefaultDeviceName());
  const [audioUnlocked, setAudioUnlocked] = useState<boolean>(false);

  const setHostSession = (roomCode: string, token: string) => {
    setHostRoomCode(roomCode);
    setHostToken(token);
  };

  const clearHostSession = () => {
    setHostRoomCode(null);
    setHostToken(null);
  };

  return (
    <SessionContext.Provider
      value={{
        hostRoomCode,
        hostToken,
        deviceName,
        audioUnlocked,
        setHostSession,
        clearHostSession,
        setDeviceName,
        setAudioUnlocked,
      }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionState {
  const ctx = useContext(SessionContext);
  if (!ctx) {
    throw new Error('useSession must be used inside SessionProvider');
  }
  return ctx;
}
