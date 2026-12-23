import { ArrowRight, AudioWaveform } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { audioEngine } from '../utils/audioEngine';

export function LandingPage() {
  const navigate = useNavigate();

  const handleStart = async () => {
    // Opportunistically warm up AudioContext on first user interaction
    await audioEngine.unlock();
    navigate('/mode');
  };

  return (
    <main className="relative min-h-screen w-full bg-[#09090B] text-zinc-100 flex flex-col items-center justify-center px-6 py-12 overflow-hidden">
      {/* Subtle radial acoustic glow focused strictly behind primary focal anchor */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[540px] h-[540px] rounded-full opacity-20 blur-[110px]"
        style={{ background: 'radial-gradient(circle, #FF5500 0%, rgba(255,85,0,0) 70%)' }}
      />

      <div className="relative z-10 w-full max-w-2xl flex flex-col items-center text-center">
        {/* SyncWave Brand Emblem */}
        <div className="w-16 h-16 rounded-2xl bg-[#121216] border border-zinc-800 flex items-center justify-center mb-8 shadow-lg">
          <AudioWaveform className="w-8 h-8 text-[#FF5500]" strokeWidth={2.2} />
        </div>

        {/* Display Brand Wordmark */}
        <h1 className="text-5xl sm:text-7xl font-extrabold tracking-tight text-white [text-wrap:balance]">
          SyncWave
        </h1>

        {/* Crisp One-Line Tagline */}
        <p className="mt-5 text-lg sm:text-xl text-zinc-400 max-w-md [text-wrap:balance] leading-relaxed">
          Turn every device into one loud speaker
        </p>

        {/* Primary Glowing CTA */}
        <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-3.5">
          <button
            type="button"
            onClick={handleStart}
            className="group inline-flex items-center justify-center gap-3 min-h-[56px] px-9 py-4 rounded-2xl bg-[#FF5500] hover:bg-[#FF6A1F] active:scale-[0.98] text-white text-lg font-semibold tracking-tight transition-all duration-150 shadow-[0_0_40px_rgba(255,85,0,0.45)] hover:shadow-[0_0_56px_rgba(255,85,0,0.62)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#FF5500] whitespace-nowrap cursor-pointer"
          >
            <span>Let&apos;s Rock</span>
            <ArrowRight className="w-5 h-5 transition-transform duration-150 group-hover:translate-x-1" />
          </button>
          <PWAInstallButton variant="prominent" />
        </div>

        {/* Quiet unboxed capability line */}
        <div className="mt-14 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-zinc-500">
          <span>Millisecond NTP Sync</span>
          <span aria-hidden="true">·</span>
          <span>Offline Local Audio &amp; YouTube</span>
          <span aria-hidden="true">·</span>
          <span>Shared 5-Band EQ &amp; Bass Boost</span>
        </div>
      </div>
    </main>
  );
}
