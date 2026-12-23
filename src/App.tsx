import { Component, Suspense, lazy } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { OfflineIndicator } from './components/OfflineIndicator';
import { SessionProvider } from './context/SessionContext';
import { LandingPage } from './pages/LandingPage';
import { ModeSelect } from './pages/ModeSelect';

const JoinParty = lazy(() =>
  import('./pages/JoinParty').then((m) => ({ default: m.JoinParty }))
);
const HostRoom = lazy(() =>
  import('./pages/HostRoom').then((m) => ({ default: m.HostRoom }))
);
const ClientRoom = lazy(() =>
  import('./pages/ClientRoom').then((m) => ({ default: m.ClientRoom }))
);

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  public state: ErrorBoundaryState = { hasError: false };

  public static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[SyncWave] Unexpected UI error:', error, info);
  }

  public render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#09090B] text-zinc-100 flex items-center justify-center px-6 text-center">
          <div className="max-w-md rounded-2xl bg-[#121216] border border-zinc-800 p-7">
            <h1 className="text-xl font-bold text-white">Something went wrong</h1>
            <p className="mt-2 text-sm text-zinc-400">
              SyncWave encountered an unexpected browser error. Reload to reconnect cleanly.
            </p>
            <button
              type="button"
              onClick={() => window.location.assign('/mode')}
              className="mt-6 min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white text-sm font-semibold cursor-pointer"
            >
              Return to SyncWave
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function RouteFallback() {
  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-400 flex items-center justify-center text-sm">
      Loading SyncWave...
    </div>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <SessionProvider>
        <BrowserRouter>
          <Suspense fallback={<RouteFallback />}>
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/mode" element={<ModeSelect />} />
              <Route path="/join" element={<JoinParty />} />
              <Route path="/host/:roomCode" element={<HostRoom />} />
              <Route path="/room/:roomCode" element={<ClientRoom />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
          <OfflineIndicator />
        </BrowserRouter>
      </SessionProvider>
    </AppErrorBoundary>
  );
}
