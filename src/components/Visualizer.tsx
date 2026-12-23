import { useEffect, useRef } from 'react';
import { audioEngine } from '../utils/audioEngine';

interface VisualizerProps {
  isPlaying: boolean;
  isYouTube?: boolean;
  height?: number;
  barCount?: number;
}

export function Visualizer({
  isPlaying,
  isYouTube = false,
  height = 148,
  barCount = 40,
}: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const peaks = new Float32Array(barCount);
    const smoothed = new Float32Array(barCount);
    const freqData = new Uint8Array(new ArrayBuffer(128));
    let animationId = 0;
    let phase = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const targetW = Math.max(1, Math.floor(rect.width * dpr));
      const targetH = Math.max(1, Math.floor(height * dpr));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const render = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const h = height;

      ctx.clearRect(0, 0, width, h);

      // Subtle studio reference grid lines
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = 1;
      for (let line = 1; line <= 3; line += 1) {
        const y = Math.round((h / 4) * line) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.stroke();
      }

      const hasLiveFft = !isYouTube && isPlaying && audioEngine.getFrequencyData(freqData);
      phase += isPlaying ? 0.08 : 0.018;

      const gap = 4;
      const barWidth = Math.max(3, (width - gap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i += 1) {
        let targetNorm = 0.04;

        if (hasLiveFft) {
          // Map logarithmic-friendly bins across lower/mid/high spectrum
          const binIndex = Math.min(
            freqData.length - 1,
            Math.floor(Math.pow(i / barCount, 1.35) * (freqData.length * 0.78))
          );
          targetNorm = Math.max(0.04, freqData[binIndex] / 255);
        } else if (isPlaying && isYouTube) {
          // Smooth acoustic pulse for YouTube IFrame playback (browser isolates YT audio from Web Audio)
          const wave =
            Math.sin(phase * 1.4 + i * 0.35) * 0.28 +
            Math.cos(phase * 0.9 - i * 0.18) * 0.22 +
            0.38;
          const envelope = 1 - Math.abs(i / (barCount - 1) - 0.35) * 0.55;
          targetNorm = Math.max(0.08, Math.min(0.92, wave * envelope));
        } else {
          // Calm idle acoustic floor
          targetNorm = 0.045 + Math.sin(phase + i * 0.25) * 0.015;
        }

        smoothed[i] = smoothed[i] * 0.65 + targetNorm * 0.35;
        if (smoothed[i] > peaks[i]) {
          peaks[i] = smoothed[i];
        } else {
          peaks[i] = Math.max(smoothed[i], peaks[i] - 0.012);
        }

        const barHeight = Math.max(4, smoothed[i] * (h - 14));
        const x = i * (barWidth + gap);
        const y = h - barHeight;

        const grad = ctx.createLinearGradient(x, h, x, y);
        grad.addColorStop(0, '#9A2E00');
        grad.addColorStop(0.55, '#FF5500');
        grad.addColorStop(1, '#FF9E66');

        ctx.fillStyle = isPlaying ? grad : 'rgba(161, 161, 170, 0.24)';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, [3, 3, 0, 0]);
        ctx.fill();

        // Peak-hold cap
        if (isPlaying && peaks[i] > 0.08) {
          const peakY = Math.max(2, h - peaks[i] * (h - 14) - 4);
          ctx.fillStyle = '#F4F4F5';
          ctx.fillRect(x, peakY, barWidth, 2);
        }
      }

      animationId = window.requestAnimationFrame(render);
    };

    animationId = window.requestAnimationFrame(render);

    return () => {
      window.cancelAnimationFrame(animationId);
      window.removeEventListener('resize', resize);
    };
  }, [isPlaying, isYouTube, height, barCount]);

  return (
    <div className="w-full overflow-hidden rounded-xl bg-[#0D0D10] border border-zinc-800/80 px-3 pt-3 pb-2">
      <canvas
        ref={canvasRef}
        style={{ height: `${height}px` }}
        className="w-full block"
        aria-label="Live audio frequency visualizer"
      />
    </div>
  );
}
