import { ArrowLeft, AudioWaveform, Radio, Smartphone } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { useSession } from '../context/SessionContext';
import { audioEngine } from '../utils/audioEngine';

interface LocationState {
  notice?: string;
}

export function ModeSelect() {
  const navigate = useNavigate();
  const location = useLocation();
  const { setHostSession, setAudioUnlocked } = useSession();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const notice = (location.state as LocationState | null)?.notice || null;

  const handleHostParty = async () => {
    setError(null);
    setCreating(true);
    try {
      const unlocked = await audioEngine.unlock();
      setAudioUnlocked(unlocked);

      const response = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await response.json();
      if (!response.ok || !data.roomCode || !data.hostToken) {
        throw new Error(data.error || 'Could not create a private room.');
      }

      setHostSession(data.roomCode, data.hostToken);
      navigate(`/host/${data.roomCode}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start a room. Try again.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      <header className="w-full max-w-5xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
        <Link
          to="/"
          className="inline-flex items-center gap-2.5 text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          <AudioWaveform className="w-5 h-5 text-[#FF5500]" />
          <span>SyncWave</span>
        </Link>
        <div className="flex items-center gap-3 shrink-0">
          <PWAInstallButton variant="compact" />
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-sm text-zinc-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Home</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center px-6 py-10">
        <div className="w-full max-w-3xl">
          <div className="text-center mb-10">
            <h1 className="text-3xl sm:text-5xl font-bold tracking-tight text-white [text-wrap:balance]">
              Choose your role
            </h1>
            <p className="mt-3 text-base text-zinc-400">
              Start a private speaker room or link this device to an active party
            </p>
          </div>

          {notice && (
            <div
              role="status"
              className="mb-6 rounded-xl bg-zinc-900 border border-zinc-700 px-4 py-3 text-sm text-zinc-200 text-center"
            >
              {notice}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-6 rounded-xl bg-red-950/50 border border-red-800/70 px-4 py-3 text-sm text-red-200 text-center"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {/* Host a Party Card */}
            <button
              type="button"
              onClick={handleHostParty}
              disabled={creating}
              className="group text-left rounded-2xl bg-[#121216] hover:bg-[#17171D] border border-zinc-800 hover:border-[#FF5500]/70 p-7 transition-all duration-150 flex flex-col justify-between min-h-[250px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5500] cursor-pointer disabled:opacity-60"
            >
              <div>
                <div className="w-12 h-12 rounded-xl bg-[#FF5500]/15 border border-[#FF5500]/30 flex items-center justify-center mb-6">
                  <Radio className="w-6 h-6 text-[#FF5500]" />
                </div>
                <h2 className="text-2xl font-bold text-white">Host a Party</h2>
                <p className="mt-2.5 text-sm text-zinc-400 leading-relaxed">
                  Create a private 6-digit Room PIN, load songs from your device or YouTube, and
                  control shared Bass Boost &amp; 5-Band EQ for every connected speaker.
                </p>
              </div>
              <div className="mt-7 inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 rounded-xl bg-[#FF5500] group-hover:bg-[#FF6A1F] text-white text-sm font-semibold transition-colors w-full sm:w-auto self-start whitespace-nowrap">
                {creating ? 'Creating Room...' : 'Host a Party'}
              </div>
            </button>

            {/* Join a Party Card */}
            <button
              type="button"
              onClick={() => navigate('/join')}
              className="group text-left rounded-2xl bg-[#121216] hover:bg-[#17171D] border border-zinc-800 hover:border-zinc-600 p-7 transition-all duration-150 flex flex-col justify-between min-h-[250px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#FF5500] cursor-pointer"
            >
              <div>
                <div className="w-12 h-12 rounded-xl bg-zinc-900 border border-zinc-700 flex items-center justify-center mb-6">
                  <Smartphone className="w-6 h-6 text-zinc-100" />
                </div>
                <h2 className="text-2xl font-bold text-white">Join a Party</h2>
                <p className="mt-2.5 text-sm text-zinc-400 leading-relaxed">
                  Enter a 6-digit Room PIN or scan the host&apos;s QR code or Barcode with your
                  camera to turn this phone, tablet, or laptop into a synced speaker.
                </p>
              </div>
              <div className="mt-7 inline-flex items-center justify-center min-h-[44px] px-5 py-2.5 rounded-xl bg-zinc-100 group-hover:bg-white text-zinc-950 text-sm font-semibold transition-colors w-full sm:w-auto self-start whitespace-nowrap">
                Join a Party
              </div>
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
