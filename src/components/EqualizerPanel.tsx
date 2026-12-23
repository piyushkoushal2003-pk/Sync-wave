import { RotateCcw } from 'lucide-react';
import { EQ_PRESETS } from '../types/syncwave';
import type { EqBands, EqPresetName, EqSettings } from '../types/syncwave';

interface EqualizerPanelProps {
  eq: EqSettings;
  onChange: (nextEq: EqSettings) => void;
  disabled?: boolean;
  note?: string;
}

const BAND_META: Array<{ key: keyof EqBands; label: string }> = [
  { key: 'hz60', label: '60 Hz' },
  { key: 'hz230', label: '230 Hz' },
  { key: 'hz910', label: '910 Hz' },
  { key: 'hz3600', label: '3.6 kHz' },
  { key: 'hz14000', label: '14 kHz' },
];

const PRESET_NAMES: Array<Exclude<EqPresetName, 'Custom'>> = [
  'Flat',
  'Bass Boost',
  'Club',
  'Rock',
  'Vocal',
];

function formatDb(value: number): string {
  if (value > 0) return `+${value} dB`;
  return `${value} dB`;
}

export function EqualizerPanel({ eq, onChange, disabled = false, note }: EqualizerPanelProps) {
  const handlePresetSelect = (preset: Exclude<EqPresetName, 'Custom'>) => {
    const config = EQ_PRESETS[preset];
    onChange({
      bassBoost: config.bassBoost,
      bands: { ...config.bands },
      preset,
    });
  };

  const handleBassChange = (value: number) => {
    onChange({
      ...eq,
      bassBoost: value,
      preset: 'Custom',
    });
  };

  const handleBandChange = (key: keyof EqBands, value: number) => {
    onChange({
      ...eq,
      bands: {
        ...eq.bands,
        [key]: value,
      },
      preset: 'Custom',
    });
  };

  return (
    <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Bass Boost & 5-Band Equalizer</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Synced live to every connected speaker via Web Audio BiquadFilterNodes
          </p>
        </div>
        <button
          type="button"
          onClick={() => handlePresetSelect('Flat')}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 border border-zinc-800 rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-50"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          Reset Flat
        </button>
      </div>

      {/* Presets */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 bg-[#09090B] rounded-xl border border-zinc-800/70 mb-6">
        {PRESET_NAMES.map((preset) => {
          const active = eq.preset === preset;
          return (
            <button
              key={preset}
              type="button"
              disabled={disabled}
              onClick={() => handlePresetSelect(preset)}
              className={`flex-1 min-w-[78px] min-h-[40px] px-3 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-[#FF5500] text-white'
                  : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900'
              }`}
            >
              {preset}
            </button>
          );
        })}
      </div>

      {/* Bass Boost Control (0 dB to +15 dB @ 90Hz low-shelf) */}
      <div className="mb-6 pb-6 border-b border-zinc-800/80">
        <div className="flex items-center justify-between mb-2">
          <div>
            <label htmlFor="bass-boost-slider" className="text-sm font-medium text-zinc-100">
              Bass Boost
            </label>
            <span className="text-xs text-zinc-500 ml-2">90 Hz Low-Shelf</span>
          </div>
          <span className="font-mono tabular-nums text-sm font-semibold text-[#FF5500]">
            {formatDb(eq.bassBoost)}
          </span>
        </div>
        <div className="flex items-center gap-3 min-h-[44px]">
          <span className="font-mono tabular-nums text-xs text-zinc-500 w-9">0 dB</span>
          <input
            id="bass-boost-slider"
            type="range"
            min={0}
            max={15}
            step={1}
            value={eq.bassBoost}
            disabled={disabled}
            onChange={(e) => handleBassChange(Number(e.target.value))}
            className="syncwave-slider flex-1"
          />
          <span className="font-mono tabular-nums text-xs text-zinc-500 w-12 text-right">
            +15 dB
          </span>
        </div>
      </div>

      {/* 5-Band Equalizer Sliders */}
      <div className="grid grid-cols-1 sm:grid-cols-5 gap-4">
        {BAND_META.map((band) => {
          const val = eq.bands[band.key];
          return (
            <div
              key={band.key}
              className="flex sm:flex-col items-center justify-between gap-3 sm:gap-2.5 bg-[#0D0D10] border border-zinc-800/70 rounded-xl px-3.5 py-3"
            >
              <div className="flex sm:flex-col items-center gap-2 sm:gap-0.5 w-24 sm:w-full">
                <span className="font-mono tabular-nums text-xs font-semibold text-zinc-200">
                  {band.label}
                </span>
                <span
                  className={`font-mono tabular-nums text-xs ${
                    val > 0
                      ? 'text-[#FF5500]'
                      : val < 0
                        ? 'text-sky-400'
                        : 'text-zinc-500'
                  }`}
                >
                  {formatDb(val)}
                </span>
              </div>
              <input
                type="range"
                aria-label={`${band.label} equalizer band`}
                min={-12}
                max={12}
                step={1}
                value={val}
                disabled={disabled}
                onChange={(e) => handleBandChange(band.key, Number(e.target.value))}
                className="syncwave-slider flex-1 sm:w-full"
              />
            </div>
          );
        })}
      </div>

      {note && <p className="text-xs text-zinc-400 mt-4">{note}</p>}
    </section>
  );
}
