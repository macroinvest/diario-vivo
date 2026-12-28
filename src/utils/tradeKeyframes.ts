import type { SensorRoiRect } from '../types/diario.ts';
import { computeCompositeGrid } from './multiScreenCapture.ts';
import { applyPrivacyMasksToCanvas } from './sensorRoi.ts';

export type KeyframeMoment =
  | 'PRE_ENTRADA'
  | 'ENTRADA'
  | 'MEP'
  | 'MEN'
  | 'ADICAO'
  | 'PARCIAL'
  | 'SAIDA';

export interface TradeKeyframe {
  id: string;
  opId?: string;
  moment: KeyframeMoment;
  label: string;
  capturedAt: string;
  capturedMs: number;
  elapsedSec: number;
  pontos?: number | null;
  resultadoAberto?: number | null;
  imageDataUrl: string;
}

export interface KeyframeMomentMeta {
  moment: KeyframeMoment;
  label: string;
  shortLabel: string;
  badgeClass: string;
}

export const KEYFRAME_MOMENT_META: Record<KeyframeMoment, KeyframeMomentMeta> = {
  PRE_ENTRADA: {
    moment: 'PRE_ENTRADA',
    label: 'Pré-entrada',
    shortLabel: 'PRE',
    badgeClass: 'bg-slate-600 text-white',
  },
  ENTRADA: {
    moment: 'ENTRADA',
    label: 'Entrada',
    shortLabel: 'ENT',
    badgeClass: 'bg-sky-600 text-white',
  },
  MEP: {
    moment: 'MEP',
    label: 'MEP (Máx +)',
    shortLabel: 'MEP',
    badgeClass: 'bg-emerald-600 text-white',
  },
  MEN: {
    moment: 'MEN',
    label: 'MEN (Máx -)',
    shortLabel: 'MEN',
    badgeClass: 'bg-rose-600 text-white',
  },
  ADICAO: {
    moment: 'ADICAO',
    label: 'Adição',
    shortLabel: 'ADD',
    badgeClass: 'bg-amber-600 text-white',
  },
  PARCIAL: {
    moment: 'PARCIAL',
    label: 'Parcial',
    shortLabel: 'PARC',
    badgeClass: 'bg-indigo-600 text-white',
  },
  SAIDA: {
    moment: 'SAIDA',
    label: 'Saída',
    shortLabel: 'SAI',
    badgeClass: 'bg-purple-600 text-white',
  },
};

export interface PreEntryBufferItem {
  ms: number;
  capturedAt: string;
  imageDataUrl: string;
}

/**
 * Picks a pre-entry frame captured at least `minRollbackMs` before entry
 * (falling back to the oldest frame available inside the buffer).
 */
export function pickPreEntryFrame(
  buffer: PreEntryBufferItem[],
  entryMs: number,
  minRollbackMs = 4000
): PreEntryBufferItem | null {
  if (buffer.length === 0) return null;
  const older = buffer.filter((item) => item.ms <= entryMs - minRollbackMs);
  if (older.length > 0) {
    return older[older.length - 1];
  }
  return buffer[0];
}

/**
 * Returns the minimum favorable/adverse point delta required before refreshing an MEP/MEN keyframe
 * so fast ticks never trigger continuous 4-screen canvas composites during active trading.
 */
export function minKeyframeDeltaForAsset(asset: string | null | undefined): number {
  const norm = String(asset || '').toUpperCase();
  if (norm.startsWith('WIN') || norm.startsWith('IND')) return 30;
  return 1.5;
}

/**
 * Returns whether the new MEP/MEN extreme justifies replacing the saved keyframe
 * (avoids churn on sub-tick noise and enforces an optional minimum time interval).
 */
export function shouldUpdateExtremeKeyframe(
  kind: 'MEP' | 'MEN',
  prevSavedPts: number | null | undefined,
  currentPts: number | null | undefined,
  minDeltaPts = 0.25,
  options?: { lastSavedMs?: number | null; nowMs?: number; minIntervalMs?: number }
): boolean {
  if (currentPts == null || !Number.isFinite(currentPts)) return false;
  if (
    options?.minIntervalMs &&
    options.minIntervalMs > 0 &&
    options.lastSavedMs != null &&
    Number.isFinite(options.lastSavedMs) &&
    options.nowMs != null &&
    options.nowMs - options.lastSavedMs < options.minIntervalMs
  ) {
    return false;
  }
  if (kind === 'MEP') {
    if (currentPts <= 0) return false;
    if (prevSavedPts == null || !Number.isFinite(prevSavedPts)) return true;
    return currentPts - prevSavedPts >= minDeltaPts;
  }
  if (currentPts >= 0) return false;
  if (prevSavedPts == null || !Number.isFinite(prevSavedPts)) return true;
  return prevSavedPts - currentPts >= minDeltaPts;
}

/**
 * Deduplicates keyframes per moment, keeps the strongest extreme for MEP/MEN,
 * sorts chronologically, and caps the final set at `maxFrames` (default 6)
 * to keep multimodal AI audits ultra-cheap (~1.5k-2.5k image tokens).
 */
export function selectBestAuditKeyframes(
  frames: TradeKeyframe[],
  maxFrames = 6
): TradeKeyframe[] {
  if (frames.length === 0) return [];
  const cap = Math.max(1, Math.min(8, Math.floor(maxFrames)));

  const byMoment = new Map<KeyframeMoment, TradeKeyframe>();
  for (const frame of frames) {
    const existing = byMoment.get(frame.moment);
    if (!existing) {
      byMoment.set(frame.moment, frame);
      continue;
    }
    if (frame.moment === 'MEP') {
      const prev = existing.pontos ?? -Infinity;
      const cur = frame.pontos ?? -Infinity;
      if (cur >= prev) byMoment.set(frame.moment, frame);
    } else if (frame.moment === 'MEN') {
      const prev = existing.pontos ?? Infinity;
      const cur = frame.pontos ?? Infinity;
      if (cur <= prev) byMoment.set(frame.moment, frame);
    } else if (frame.moment === 'ENTRADA') {
      // Keep the earliest confirmed entry frame
      if (frame.capturedMs < existing.capturedMs) byMoment.set(frame.moment, frame);
    } else {
      // PRE_ENTRADA, ADICAO, PARCIAL, SAIDA: keep latest
      if (frame.capturedMs >= existing.capturedMs) byMoment.set(frame.moment, frame);
    }
  }

  let selected = [...byMoment.values()];
  if (selected.length > cap) {
    // Priority order when capping: ENTRADA, SAIDA, MEP, MEN, PRE_ENTRADA, PARCIAL, ADICAO
    const priority: Record<KeyframeMoment, number> = {
      ENTRADA: 1,
      SAIDA: 2,
      MEP: 3,
      MEN: 4,
      PRE_ENTRADA: 5,
      PARCIAL: 6,
      ADICAO: 7,
    };
    selected = selected
      .sort((a, b) => priority[a.moment] - priority[b.moment])
      .slice(0, cap);
  }

  return selected.sort((a, b) => a.capturedMs - b.capturedMs);
}

/**
 * Rough token estimate for a multimodal keyframe audit (images + transcript + prompt/response).
 */
export function estimateKeyframeAuditTokens(
  frameCount: number,
  transcriptChars = 0
): number {
  const imageTokens = Math.max(0, frameCount) * 258;
  const textTokens = Math.ceil(Math.max(0, transcriptChars) / 4);
  const promptOverhead = 850;
  return imageTokens + textTokens + promptOverhead;
}

export interface KeyframeScreenSource {
  label: string;
  video: HTMLVideoElement | null;
  rois?: SensorRoiRect[];
}

let reusableKeyframeCanvas: HTMLCanvasElement | null = null;

function getReusableKeyframeCanvas(width: number, height: number): HTMLCanvasElement {
  if (!reusableKeyframeCanvas) {
    reusableKeyframeCanvas = document.createElement('canvas');
  }
  if (reusableKeyframeCanvas.width !== width) reusableKeyframeCanvas.width = width;
  if (reusableKeyframeCanvas.height !== height) reusableKeyframeCanvas.height = height;
  return reusableKeyframeCanvas;
}

function drawMultiScreenKeyframeToCanvas(
  sources: KeyframeScreenSource[],
  maxWidth = 1280,
  quality = 0.72
): { canvas: HTMLCanvasElement; quality: number } | null {
  const live = sources.filter(
    (s): s is KeyframeScreenSource & { video: HTMLVideoElement } =>
      Boolean(s.video && s.video.readyState >= 2 && s.video.videoWidth > 0 && s.video.videoHeight > 0)
  );
  if (live.length === 0) return null;

  const first = live[0].video;
  const effectiveMaxW = live.length >= 3 ? Math.max(maxWidth, 1440) : maxWidth;
  const effectiveQuality = live.length >= 3 ? Math.max(quality, 0.74) : quality;
  const baseW = live.length === 1 ? Math.min(effectiveMaxW, first.videoWidth) : effectiveMaxW;
  const baseH =
    live.length === 1
      ? Math.max(360, Math.round((first.videoHeight / Math.max(1, first.videoWidth)) * baseW))
      : Math.round((baseW * 9) / 16);

  const canvas = getReusableKeyframeCanvas(baseW, baseH);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#070A0F';
  ctx.fillRect(0, 0, baseW, baseH);

  const rects = computeCompositeGrid(live.length, baseW, baseH);
  for (let i = 0; i < live.length && i < rects.length; i++) {
    const src = live[i];
    const rect = rects[i];
    const v = src.video;

    const scale = Math.min(rect.w / v.videoWidth, rect.h / v.videoHeight);
    const dw = Math.round(v.videoWidth * scale);
    const dh = Math.round(v.videoHeight * scale);
    const dx = Math.round(rect.x + (rect.w - dw) / 2);
    const dy = Math.round(rect.y + (rect.h - dh) / 2);

    ctx.drawImage(v, dx, dy, dw, dh);
    applyPrivacyMasksToCanvas(ctx, dx, dy, dw, dh, src.rois);

    if (live.length > 1) {
      ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
      ctx.fillRect(dx + 6, dy + 6, Math.min(dw - 12, 170), 20);
      ctx.fillStyle = '#E2E8F0';
      ctx.font = 'bold 11px sans-serif';
      ctx.fillText(src.label.slice(0, 24), dx + 12, dy + 20);
    }
  }

  return { canvas, quality: effectiveQuality };
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Captures all currently active monitors into ONE sharp, privacy-masked JPEG composite.
 * Using a single composite grid per key moment costs ~4x fewer tokens than sending
 * 4 separate images while preserving full chart + book + boleta visibility.
 */
export function captureMultiScreenKeyframeDataUrl(
  sources: KeyframeScreenSource[],
  maxWidth = 1280,
  quality = 0.72
): string | null {
  const drawn = drawMultiScreenKeyframeToCanvas(sources, maxWidth, quality);
  if (!drawn) return null;
  return drawn.canvas.toDataURL('image/jpeg', drawn.quality);
}

/**
 * Draws the exact order-moment frame synchronously (<1ms) onto a reusable canvas,
 * then encodes JPEG off the main thread via canvas.toBlob() to eliminate 20-45ms UI freezes.
 */
export function captureMultiScreenKeyframeDataUrlAsync(
  sources: KeyframeScreenSource[],
  maxWidth = 1280,
  quality = 0.72
): Promise<string | null> {
  const drawn = drawMultiScreenKeyframeToCanvas(sources, maxWidth, quality);
  if (!drawn) return Promise.resolve(null);
  const { canvas, quality: q } = drawn;
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(canvas.toDataURL('image/jpeg', q));
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          void blobToDataUrl(blob).then(resolve);
        },
        'image/jpeg',
        q
      );
    } catch {
      resolve(null);
    }
  });
}
