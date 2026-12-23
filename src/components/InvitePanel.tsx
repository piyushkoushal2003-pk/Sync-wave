import { Check, Copy, QrCode, ScanBarcode, Wifi } from 'lucide-react';
import { useState } from 'react';
import type { RoomInvitePayload } from '../types/syncwave';

interface InvitePanelProps {
  roomCode: string;
  invite: RoomInvitePayload | null;
  loading: boolean;
}

export function InvitePanel({ roomCode, invite, loading }: InvitePanelProps) {
  const [copiedTarget, setCopiedTarget] = useState<'pin' | 'url' | 'lan' | null>(null);

  const copyText = async (text: string, target: 'pin' | 'url' | 'lan') => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedTarget(target);
      setTimeout(() => setCopiedTarget(null), 1800);
    } catch {
      // Fallback ignored if clipboard blocked in non-secure context
    }
  };

  return (
    <section className="rounded-2xl bg-[#121216] border border-zinc-800/80 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h2 className="text-lg font-semibold text-zinc-100">Private Room Invite</h2>
          <p className="text-xs text-zinc-400 mt-0.5">
            Share the 6-digit PIN or scan the QR / Barcode on any phone or laptop
          </p>
        </div>
        {invite && (
          <div className="flex items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
            <Wifi className="w-3.5 h-3.5 text-[#FF5500]" />
            <span>LAN {invite.lanIp}</span>
          </div>
        )}
      </div>

      {/* Prominent 6-digit Room PIN */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#09090B] border border-zinc-800 px-4 py-3.5 mb-5">
        <div>
          <span className="block text-xs text-zinc-400">Room PIN</span>
          <span className="font-mono tabular-nums text-3xl sm:text-4xl font-bold tracking-[0.22em] text-white">
            {roomCode}
          </span>
        </div>
        <button
          type="button"
          onClick={() => copyText(roomCode, 'pin')}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 text-sm font-semibold rounded-xl bg-[#FF5500] hover:bg-[#FF6A1F] text-white transition-colors whitespace-nowrap shrink-0"
        >
          {copiedTarget === 'pin' ? (
            <>
              <Check className="w-4 h-4" />
              Copied PIN
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" />
              Copy PIN
            </>
          )}
        </button>
      </div>

      {/* Scannable QR Code + 1D Barcode */}
      {loading || !invite ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="h-52 rounded-xl bg-zinc-900/80 animate-pulse" />
          <div className="h-52 rounded-xl bg-zinc-900/80 animate-pulse" />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="flex flex-col items-center justify-between rounded-xl bg-[#0D0D10] border border-zinc-800/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-zinc-300 mb-3">
              <QrCode className="w-4 h-4 text-[#FF5500]" />
              <span>Scannable QR Code</span>
            </div>
            <div className="bg-white rounded-xl p-2.5 shadow-sm">
              <img
                src={invite.qrCodeDataUrl}
                alt={`QR code to join SyncWave room ${roomCode}`}
                referrerPolicy="no-referrer"
                className="w-40 h-40 object-contain block"
              />
            </div>
            <span className="text-xs text-zinc-500 mt-3 text-center">
              Opens join page automatically
            </span>
          </div>

          <div className="flex flex-col items-center justify-between rounded-xl bg-[#0D0D10] border border-zinc-800/80 p-4">
            <div className="flex items-center gap-2 text-xs font-medium text-zinc-300 mb-3">
              <ScanBarcode className="w-4 h-4 text-[#FF5500]" />
              <span>1D Code128 Barcode</span>
            </div>
            <div className="bg-white rounded-xl px-3 py-4 w-full flex items-center justify-center">
              <img
                src={invite.barcodeDataUrl}
                alt={`Barcode for SyncWave room ${roomCode}`}
                referrerPolicy="no-referrer"
                className="max-h-24 w-auto object-contain block"
              />
            </div>
            <span className="text-xs text-zinc-500 mt-3 text-center">
              Scan inside SyncWave Join scanner
            </span>
          </div>
        </div>
      )}

      {/* Shareable Join Links */}
      {invite && (
        <div className="mt-4 space-y-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl bg-[#0D0D10] border border-zinc-800/70 px-3.5 py-2.5">
            <div className="min-w-0">
              <span className="text-xs text-zinc-500 block">Join Link</span>
              <p className="font-mono text-xs text-zinc-300 truncate">{invite.joinUrl}</p>
            </div>
            <button
              type="button"
              onClick={() => copyText(invite.joinUrl, 'url')}
              className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-zinc-200 hover:text-white bg-zinc-900 border border-zinc-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedTarget === 'url' ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copied Link
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Link
                </>
              )}
            </button>
          </div>

          {invite.lanUrl &&
            invite.lanUrl !== invite.joinUrl &&
            invite.lanIp !== '127.0.0.1' &&
            !invite.lanIp.startsWith('169.254.') && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-xl bg-[#0D0D10] border border-zinc-800/70 px-3.5 py-2.5">
                <div className="min-w-0">
                  <span className="text-xs text-zinc-500 block">Local Wi-Fi / Hotspot Link</span>
                  <p className="font-mono text-xs text-zinc-300 truncate">{invite.lanUrl}</p>
                </div>
                <button
                  type="button"
                  onClick={() => copyText(invite.lanUrl, 'lan')}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-3 text-xs font-medium text-zinc-200 hover:text-white bg-zinc-900 border border-zinc-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {copiedTarget === 'lan' ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      Copied Wi-Fi
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy Wi-Fi
                    </>
                  )}
                </button>
              </div>
            )}
        </div>
      )}
    </section>
  );
}
