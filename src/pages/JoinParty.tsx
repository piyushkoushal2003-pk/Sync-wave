import type { Html5Qrcode } from 'html5-qrcode';
import {
  ArrowLeft,
  AudioWaveform,
  Camera,
  CheckCircle2,
  KeyRound,
  Volume2,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { useSession } from '../context/SessionContext';
import { audioEngine } from '../utils/audioEngine';
import { parseRoomPinFromScan } from '../utils/youtube';

interface MatchedRoomInfo {
  roomCode: string;
  deviceCount: number;
  currentTrackTitle: string | null;
}

const SCANNER_ELEMENT_ID = 'syncwave-qr-barcode-reader';

export function JoinParty() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { deviceName, setDeviceName, setAudioUnlocked } = useSession();

  const [pinInput, setPinInput] = useState<string>(() => {
    const fromQuery = searchParams.get('pin') || '';
    return fromQuery.replace(/\D/g, '').slice(0, 6);
  });
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [matchedRoom, setMatchedRoom] = useState<MatchedRoomInfo | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerError, setScannerError] = useState<string | null>(null);

  const scannerRef = useRef<Html5Qrcode | null>(null);
  const autoCheckedPinRef = useRef<string | null>(null);

  const stopCameraScanner = async () => {
    const instance = scannerRef.current;
    scannerRef.current = null;
    if (instance) {
      try {
        if (instance.isScanning) {
          await instance.stop();
        }
        instance.clear();
      } catch {
        // Ignore scanner stop race
      }
    }
    setScannerOpen(false);
  };

  const verifyRoomPin = async (rawPin: string) => {
    const cleanPin = rawPin.replace(/\D/g, '').slice(0, 6);
    if (!/^\d{6}$/.test(cleanPin)) {
      setError('Enter a valid 6-digit Room PIN.');
      return;
    }

    setError(null);
    setChecking(true);
    try {
      const res = await fetch(`/api/rooms/${cleanPin}`);
      const data = await res.json();
      if (!res.ok || !data.exists) {
        throw new Error(data.error || 'Room not found. Double-check the 6-digit PIN.');
      }
      setPinInput(cleanPin);
      setMatchedRoom({
        roomCode: data.roomCode,
        deviceCount: data.deviceCount ?? 0,
        currentTrackTitle: data.currentTrackTitle ?? null,
      });
    } catch (err) {
      setMatchedRoom(null);
      setError(err instanceof Error ? err.message : 'Unable to find that room.');
    } finally {
      setChecking(false);
    }
  };

  // Auto-verify when opened directly from a scanned QR link (?pin=123456)
  useEffect(() => {
    const queryPin = (searchParams.get('pin') || '').replace(/\D/g, '').slice(0, 6);
    if (/^\d{6}$/.test(queryPin) && autoCheckedPinRef.current !== queryPin) {
      autoCheckedPinRef.current = queryPin;
      void verifyRoomPin(queryPin);
    }
  }, [searchParams]);

  // Launch camera scanner for both QR codes and 1D Barcodes
  useEffect(() => {
    if (!scannerOpen) return;

    let cancelled = false;
    setScannerError(null);

    const startScanner = async () => {
      try {
        const { Html5Qrcode: Html5QrcodeClass, Html5QrcodeSupportedFormats } = await import(
          'html5-qrcode'
        );
        if (cancelled) return;

        const reader = new Html5QrcodeClass(SCANNER_ELEMENT_ID, {
          formatsToSupport: [
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.UPC_A,
          ],
          verbose: false,
        });
        scannerRef.current = reader;

        await reader.start(
          { facingMode: 'environment' },
          {
            fps: 12,
            qrbox: { width: 250, height: 170 },
          },
          async (decodedText) => {
            if (cancelled) return;
            const extractedPin = parseRoomPinFromScan(decodedText);
            if (extractedPin) {
              await stopCameraScanner();
              await verifyRoomPin(extractedPin);
            }
          },
          () => {
            // Frame scan miss is normal; keep scanning quietly
          }
        );
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error
              ? err.message
              : 'Camera access was blocked. Allow camera permission or enter the 6-digit PIN manually.';
          setScannerError(msg);
        }
      }
    };

    void startScanner();

    return () => {
      cancelled = true;
      void stopCameraScanner();
    };
  }, [scannerOpen]);

  const handleManualSubmit = (e: FormEvent) => {
    e.preventDefault();
    void verifyRoomPin(pinInput);
  };

  const handleUnlockAndConnect = async () => {
    if (!matchedRoom) return;
    const cleanName = deviceName.trim() || 'Guest Speaker';
    setDeviceName(cleanName);
    await audioEngine.unlock();
    setAudioUnlocked(true);
    navigate(`/room/${matchedRoom.roomCode}`, {
      state: { unlockedFromJoin: true },
    });
  };

  return (
    <div className="min-h-screen bg-[#09090B] text-zinc-100 flex flex-col">
      <header className="w-full max-w-4xl mx-auto px-6 py-5 flex items-center justify-between gap-4">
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
            to="/mode"
            className="inline-flex items-center gap-1.5 min-h-[40px] px-3 text-sm text-zinc-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back</span>
          </Link>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center px-6 py-8">
        <div className="w-full max-w-xl">
          <div className="text-center mb-8">
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-white">
              Join a Party
            </h1>
            <p className="mt-2 text-sm text-zinc-400">
              Name your speaker and connect using the host&apos;s 6-digit PIN, QR code, or Barcode
            </p>
          </div>

          <div className="rounded-2xl bg-[#121216] border border-zinc-800/90 p-6 sm:p-7">
            {/* Step 2: Audio Unlock Gate once room is matched */}
            {matchedRoom ? (
              <div className="text-center py-2">
                <div className="w-14 h-14 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto mb-5">
                  <CheckCircle2 className="w-7 h-7 text-emerald-400" />
                </div>

                <h2 className="text-2xl font-bold text-white">Room {matchedRoom.roomCode} Ready</h2>
                <div className="mt-2 flex items-center justify-center gap-2 text-xs text-zinc-400">
                  <span>{matchedRoom.deviceCount} connected</span>
                  {matchedRoom.currentTrackTitle && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="truncate max-w-[240px]">{matchedRoom.currentTrackTitle}</span>
                    </>
                  )}
                </div>

                <div className="mt-6 text-left">
                  <label
                    htmlFor="unlock-device-name"
                    className="block text-xs font-medium text-zinc-400 mb-1.5"
                  >
                    Your Device Name
                  </label>
                  <input
                    id="unlock-device-name"
                    type="text"
                    maxLength={40}
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="e.g., Piyush's Phone"
                    className="w-full min-h-[46px] px-4 rounded-xl bg-[#09090B] border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:border-[#FF5500] focus:outline-none text-sm"
                  />
                </div>

                <button
                  type="button"
                  onClick={handleUnlockAndConnect}
                  className="mt-6 w-full min-h-[54px] px-6 py-3.5 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] active:scale-[0.99] text-white text-base font-semibold inline-flex items-center justify-center gap-2.5 shadow-[0_0_32px_rgba(255,85,0,0.4)] transition-all cursor-pointer"
                >
                  <Volume2 className="w-5 h-5" />
                  <span>Tap to Unlock Audio &amp; Connect</span>
                </button>

                <p className="mt-3 text-xs text-zinc-500">
                  Required by mobile browsers to unlock Web Audio playback
                </p>

                <button
                  type="button"
                  onClick={() => {
                    setMatchedRoom(null);
                    setError(null);
                  }}
                  className="mt-5 text-xs text-zinc-400 hover:text-white underline underline-offset-4 min-h-[40px] px-3 cursor-pointer"
                >
                  Use a different Room PIN
                </button>
              </div>
            ) : (
              <div>
                {/* Device Name Input */}
                <div className="mb-6">
                  <label
                    htmlFor="join-device-name"
                    className="block text-xs font-medium text-zinc-400 mb-1.5"
                  >
                    Device Name
                  </label>
                  <input
                    id="join-device-name"
                    type="text"
                    maxLength={40}
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="e.g., Piyush's Phone"
                    className="w-full min-h-[46px] px-4 rounded-xl bg-[#09090B] border border-zinc-800 text-zinc-100 placeholder:text-zinc-600 focus:border-[#FF5500] focus:outline-none text-sm"
                  />
                </div>

                {/* Method 1: Manual 6-Digit Room PIN */}
                <form onSubmit={handleManualSubmit} className="space-y-3">
                  <label
                    htmlFor="room-pin-input"
                    className="flex items-center gap-1.5 text-xs font-medium text-zinc-400"
                  >
                    <KeyRound className="w-3.5 h-3.5 text-[#FF5500]" />
                    <span>6-Digit Room PIN</span>
                  </label>
                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      id="room-pin-input"
                      type="text"
                      inputMode="numeric"
                      pattern="\d{6}"
                      maxLength={6}
                      value={pinInput}
                      onChange={(e) => {
                        setError(null);
                        setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                      }}
                      placeholder="000000"
                      className="flex-1 min-h-[52px] px-4 rounded-xl bg-[#09090B] border border-zinc-800 text-white font-mono tabular-nums text-2xl tracking-[0.28em] text-center placeholder:text-zinc-700 focus:border-[#FF5500] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={checking || pinInput.length !== 6}
                      className="min-h-[52px] px-6 rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] disabled:opacity-45 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      {checking ? 'Checking...' : 'Join Room'}
                    </button>
                  </div>
                </form>

                {error && (
                  <p role="alert" className="mt-3 text-xs text-red-400">
                    {error}
                  </p>
                )}

                {/* Hairline divider */}
                <div className="my-6 flex items-center gap-3">
                  <div className="h-px flex-1 bg-zinc-800" />
                  <span className="text-xs text-zinc-500">or scan with camera</span>
                  <div className="h-px flex-1 bg-zinc-800" />
                </div>

                {/* Method 2: Camera QR / Barcode Scanner */}
                {!scannerOpen ? (
                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setScannerOpen(true);
                    }}
                    className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-100 text-sm font-semibold inline-flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
                  >
                    <Camera className="w-4 h-4 text-[#FF5500]" />
                    <span>Scan QR / Barcode</span>
                  </button>
                ) : (
                  <div className="rounded-xl bg-[#09090B] border border-zinc-800 p-4">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-xs font-medium text-zinc-300">
                        Point camera at Host&apos;s QR Code or Barcode
                      </span>
                      <button
                        type="button"
                        onClick={() => void stopCameraScanner()}
                        className="inline-flex items-center gap-1 min-h-[36px] px-2.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-xs text-zinc-300 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        Close
                      </button>
                    </div>
                    <div
                      id={SCANNER_ELEMENT_ID}
                      className="w-full overflow-hidden rounded-lg bg-black min-h-[220px]"
                    />
                    {scannerError && (
                      <p className="mt-3 text-xs text-amber-300 leading-relaxed">{scannerError}</p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
