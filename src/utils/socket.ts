import { io } from 'socket.io-client';
import type { Socket } from 'socket.io-client';

let sharedSocket: Socket | null = null;

export function getSocket(): Socket {
  if (!sharedSocket) {
    sharedSocket = io({
      autoConnect: false,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 700,
      reconnectionDelayMax: 4000,
      // Polling first guarantees reliable handshake behind mobile hotspots, Cloud Run, and proxies,
      // then automatically upgrades to native WebSocket.
      transports: ['polling', 'websocket'],
      upgrade: true,
      withCredentials: true,
    });
  }
  return sharedSocket;
}

export function ensureSocketConnected(): Socket {
  const socket = getSocket();
  if (!socket.connected) {
    socket.connect();
  }
  return socket;
}
