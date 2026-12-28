import React, { useEffect, useRef } from 'react';
import { Crosshair, ZoomIn } from 'lucide-react';
import type { SensorRoiRect } from '../types/diario.ts';

interface QtdZoomPreviewProps {
  slot: 1 | 2 | 3 | 4 | null;
  roi: SensorRoiRect | null;
  videoEl: HTMLVideoElement | null;
  lastQtdRaw: string;
  paused?: boolean;
  onCalibrate: (slot: 1 | 2 | 3 | 4) => void;
}

const CANVAS_W = 360;
const CANVAS_H = 84;

export function QtdZoomPreview({
  slot,
  roi,
  videoEl,
  lastQtdRaw,
  paused = false,
  onCalibrate,
}: QtdZoomPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (paused || !canvas || !roi || !videoEl) return;

    const draw = () => {
      if (videoEl.readyState < 2 || videoEl.videoWidth <= 0 || videoEl.videoHeight <= 0) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;

      // Pad slightly around the QTD ROI so the trader sees the row and any drift instantly
      const padX = Math.max(0.008, roi.w * 0.22);
      const padY = Math.max(0.008, roi.h * 0.55);

      const sxNorm = Math.max(0, roi.x - padX);
      const syNorm = Math.max(0, roi.y - padY);
      const exNorm = Math.min(1, roi.x + roi.w + padX);
      const eyNorm = Math.min(1, roi.y + roi.h + padY);

      const sx = sxNorm * vw;
      const sy = syNorm * vh;
      const sw = Math.max(1, (exNorm - sxNorm) * vw);
      const sh = Math.max(1, (eyNorm - syNorm) * vh);

      ctx.fillStyle = '#020617';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);

      // Fit padded crop preserving aspect ratio so text is never stretched
      const srcAspect = sw / sh;
      const dstAspect = CANVAS_W / CANVAS_H;
      let dw = CANVAS_W;
      let dh = CANVAS_H;
      let dx = 0;
      let dy = 0;
      if (srcAspect > dstAspect) {
        dh = CANVAS_W / srcAspect;
        dy = (CANVAS_H - dh) / 2;
      } else {
        dw = CANVAS_H * srcAspect;
        dx = (CANVAS_W - dw) / 2;
      }

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(videoEl, sx, sy, sw, sh, dx, dy, dw, dh);

      // Draw the exact QTD mask rectangle over the zoomed preview
      const rx = dx + ((roi.x - sxNorm) / (exNorm - sxNorm)) * dw;
      const ry = dy + ((roi.y - syNorm) / (eyNorm - syNorm)) * dh;
      const rw = (roi.w / (exNorm - sxNorm)) * dw;
      const rh = (roi.h / (eyNorm - syNorm)) * dh;

      ctx.strokeStyle = '#10b981';
      ctx.lineWidth = 2;
      ctx.strokeRect(rx, ry, rw, rh);
    };

    draw();
    const id = window.setInterval(draw, 450);
    return () => window.clearInterval(id);
  }, [paused, roi, videoEl]);

  const targetSlot: 1 | 2 | 3 | 4 = slot ?? 1;

  return (
    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 dark:bg-amber-500/10 p-2 space-y-1.5 text-[11px]">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 font-bold text-slate-800 dark:text-slate-100">
          <ZoomIn className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
          Zoom QTD (400%)
          {lastQtdRaw && (
            <span className="ml-1 rounded bg-slate-900 text-emerald-400 px-1.5 py-0.5 font-mono text-[10px]">
              {lastQtdRaw}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={() => onCalibrate(targetSlot)}
          className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:text-slate-200 shrink-0"
        >
          <Crosshair className="w-2.5 h-2.5 text-emerald-500" />
          {roi ? 'Ajustar ROI' : 'Marcar QTD'}
        </button>
      </div>

      {roi && videoEl ? (
        <canvas
          ref={canvasRef}
          width={CANVAS_W}
          height={CANVAS_H}
          className="w-full h-[76px] rounded border border-slate-300 dark:border-slate-700 bg-slate-950 block"
        />
      ) : (
        <div className="h-[50px] rounded border border-dashed border-amber-500/40 bg-white/70 dark:bg-slate-950/60 flex items-center justify-center px-2 text-center text-[10px] text-slate-600 dark:text-slate-300">
          {!roi
            ? 'Máscara QTD ainda não marcada neste workspace.'
            : `Conecte a Tela ${targetSlot} para ver o zoom ao vivo da quantidade.`}
        </div>
      )}

      <div className="text-[10px] font-semibold text-amber-800 dark:text-amber-300 leading-tight">
        Verifique se a quantidade está no lugar certo
      </div>
    </div>
  );
}
