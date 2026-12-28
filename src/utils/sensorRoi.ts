import type { SensorRoiKind, SensorRoiRect, SensorSlotConfig } from '../types/diario.ts';

export interface RoiKindMeta {
  kind: SensorRoiKind;
  label: string;
  shortLabel: string;
  stroke: string;
  fill: string;
  badgeBg: string;
  description: string;
}

export const ROI_KIND_META: Record<SensorRoiKind, RoiKindMeta> = {
  qtd: {
    kind: 'qtd',
    label: 'Qtd (Boleta Profit)',
    shortLabel: 'QTD',
    stroke: '#10b981',
    fill: 'rgba(16, 185, 129, 0.16)',
    badgeBg: '#059669',
    description: 'Linha "Qtd" inteira (rótulo à esquerda + pílula -/1C/2V à direita)',
  },
  medio: {
    kind: 'medio',
    label: 'Médio (Boleta Profit)',
    shortLabel: 'MED',
    stroke: '#0ea5e9',
    fill: 'rgba(14, 165, 233, 0.16)',
    badgeBg: '#0284c7',
    description: 'Linha "Médio" com o preço médio da posição aberta',
  },
  bid_ask: {
    kind: 'bid_ask',
    label: 'Bid / Ask (Boleta Profit)',
    shortLabel: 'BID',
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.16)',
    badgeBg: '#d97706',
    description: 'Faixa "Bid: ... Ask: ..." usada para validar preço e fallback',
  },
  res_aberto: {
    kind: 'res_aberto',
    label: 'Res. Aberto (R$)',
    shortLabel: 'RA',
    stroke: '#3b82f6',
    fill: 'rgba(59, 130, 246, 0.16)',
    badgeBg: '#2563eb',
    description: 'Linha "Res. Aberto" em R$ (detecção de taxa e P_Last exato)',
  },
  res_dia: {
    kind: 'res_dia',
    label: 'Res. do Dia (R$)',
    shortLabel: 'RD',
    stroke: '#a855f7',
    fill: 'rgba(168, 85, 247, 0.16)',
    badgeBg: '#9333ea',
    description: 'Linha "Res. do Dia" em R$ (calcula Δ exato ao encerrar o trade)',
  },
  ultimo: {
    kind: 'ultimo',
    label: 'Último Preço (Last)',
    shortLabel: 'LAST',
    stroke: '#ec4899',
    fill: 'rgba(236, 72, 153, 0.16)',
    badgeBg: '#db2777',
    description: 'Opcional: último negócio (Last) no cabeçalho do gráfico, SuperDOM, boleta ou T&T — cruza com a boleta para cravar MEP/MEN',
  },
  relatorio_ops: {
    kind: 'relatorio_ops',
    label: 'Relatório de Operações (MEP/MEN Oficial)',
    shortLabel: 'REL',
    stroke: '#06b6d4',
    fill: 'rgba(6, 182, 212, 0.16)',
    badgeBg: '#0891b2',
    description: 'Camada 2: marque o cabeçalho + linhas visíveis da aba Operações do Relatório de Performance. 1,5s após zerar, lê a última linha nova com IA visual para cravar 100% MEP/MEN do Profit.',
  },
  posicao: {
    kind: 'posicao',
    label: 'Posição / Contratos',
    shortLabel: 'POS',
    stroke: '#10b981',
    fill: 'rgba(16, 185, 129, 0.14)',
    badgeBg: '#047857',
    description: 'Recorte legado da região de posição',
  },
  resultado: {
    kind: 'resultado',
    label: 'Pontos / Resultado R$',
    shortLabel: 'PTS',
    stroke: '#0ea5e9',
    fill: 'rgba(14, 165, 233, 0.14)',
    badgeBg: '#0369a1',
    description: 'Recorte legado da região de resultado',
  },
  superdom: {
    kind: 'superdom',
    label: 'SuperDOM / Book',
    shortLabel: 'DOM',
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.14)',
    badgeBg: '#b45309',
    description: 'Fila de ordens, book e preço atual no SuperDOM',
  },
  grafico: {
    kind: 'grafico',
    label: 'Contexto do Gráfico',
    shortLabel: 'GRAF',
    stroke: '#8b5cf6',
    fill: 'rgba(139, 92, 246, 0.14)',
    badgeBg: '#7c3aed',
    description: 'Região de candle, linha de entrada e stop/gain',
  },
  times: {
    kind: 'times',
    label: 'Times & Trades / Ordens',
    shortLabel: 'T&T',
    stroke: '#06b6d4',
    fill: 'rgba(6, 182, 212, 0.14)',
    badgeBg: '#0891b2',
    description: 'Lista de execuções recentes e histórico de negócios',
  },
  privacidade: {
    kind: 'privacidade',
    label: 'Privacidade (tarja preta)',
    shortLabel: 'PRIV',
    stroke: '#64748b',
    fill: 'rgba(2, 6, 23, 0.85)',
    badgeBg: '#334155',
    description: 'Cobre saldo, CPF ou dados pessoais na IA e na gravação .webm',
  },
};

export const BOLETA_ROI_KINDS: SensorRoiKind[] = ['qtd', 'medio', 'bid_ask', 'res_aberto', 'res_dia'];

export const OPTIONAL_OCR_ROI_KINDS: SensorRoiKind[] = ['ultimo', 'relatorio_ops'];

export const CONTEXT_ROI_KINDS: SensorRoiKind[] = [
  'posicao',
  'resultado',
  'superdom',
  'grafico',
  'times',
  'privacidade',
];

export const ROI_KIND_ORDER: SensorRoiKind[] = [...BOLETA_ROI_KINDS, ...OPTIONAL_OCR_ROI_KINDS, ...CONTEXT_ROI_KINDS];

const VALID_KINDS = new Set<SensorRoiKind>(ROI_KIND_ORDER);

export function findBoletaRoi(
  slots: SensorSlotConfig[],
  kind: 'qtd' | 'medio' | 'bid_ask' | 'res_aberto' | 'res_dia' | 'ultimo' | 'relatorio_ops'
): { slot: SensorSlotConfig; roi: SensorRoiRect } | null {
  for (const slot of slots) {
    if (!slot.enabled) continue;
    const roi = slot.rois.find((r) => r.kind === kind);
    if (roi) return { slot, roi };
  }
  for (const slot of slots) {
    if (slot.enabled) continue;
    const roi = slot.rois.find((r) => r.kind === kind);
    if (roi) return { slot, roi };
  }
  return null;
}

export function getBoletaCalibrationSummary(slots: SensorSlotConfig[]): {
  configured: number;
  total: number;
  hasQtd: boolean;
  hasResAberto: boolean;
  hasResDia: boolean;
  hasMedio: boolean;
  hasBidAsk: boolean;
  hasUltimo: boolean;
  hasRelatorioOps: boolean;
  missing: Array<'qtd' | 'medio' | 'bid_ask' | 'res_aberto' | 'res_dia'>;
} {
  const keys = ['qtd', 'medio', 'bid_ask', 'res_aberto', 'res_dia'] as const;
  const present = keys.filter((k) => Boolean(findBoletaRoi(slots, k)));
  const missing = keys.filter((k) => !findBoletaRoi(slots, k));
  return {
    configured: present.length,
    total: keys.length,
    hasQtd: present.includes('qtd'),
    hasMedio: present.includes('medio'),
    hasBidAsk: present.includes('bid_ask'),
    hasResAberto: present.includes('res_aberto'),
    hasResDia: present.includes('res_dia'),
    hasUltimo: Boolean(findBoletaRoi(slots, 'ultimo')),
    hasRelatorioOps: Boolean(findBoletaRoi(slots, 'relatorio_ops')),
    missing,
  };
}

export const DEFAULT_SLOT_NAMES: Record<1 | 2 | 3 | 4, string> = {
  1: 'Gráfico',
  2: 'SuperDOM',
  3: 'Boleta / Posição',
  4: 'Times & Trades',
};

export function defaultSensorSlots(): SensorSlotConfig[] {
  return ([1, 2, 3, 4] as const).map((slot) => ({
    slot,
    name: DEFAULT_SLOT_NAMES[slot],
    enabled: true,
    rois: [],
  }));
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function normalizeRectFromDrag(
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { x: number; y: number; w: number; h: number } | null {
  const ax = clamp01(x0);
  const ay = clamp01(y0);
  const bx = clamp01(x1);
  const by = clamp01(y1);
  const x = Math.min(ax, bx);
  const y = Math.min(ay, by);
  const w = Math.abs(bx - ax);
  const h = Math.abs(by - ay);
  // Thin Profit Pro rows (e.g. Res. do Dia 163×18 on 1920×1080 = 0.085 × 0.0167) must be allowed.
  if (w < 0.01 || h < 0.008) return null;
  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    w: Number(Math.min(1 - x, w).toFixed(4)),
    h: Number(Math.min(1 - y, h).toFixed(4)),
  };
}

export function normalizeSensorSlots(raw?: SensorSlotConfig[] | null): SensorSlotConfig[] {
  const defaults = defaultSensorSlots();
  if (!Array.isArray(raw) || raw.length === 0) return defaults;

  return ([1, 2, 3, 4] as const).map((slotNum, idx) => {
    const found = raw.find((s) => s && Number(s.slot) === slotNum);
    if (!found) return defaults[idx];

    const rois: SensorRoiRect[] = Array.isArray(found.rois)
      ? found.rois
          .filter((r) => r && typeof r === 'object')
          .slice(0, 12)
          .map((r, rIdx) => {
            const kind: SensorRoiKind = VALID_KINDS.has(r.kind) ? r.kind : 'posicao';
            const x = clamp01(Number(r.x));
            const y = clamp01(Number(r.y));
            const w = Math.max(0.01, Math.min(1 - x, Number(r.w) || 0.1));
            const h = Math.max(0.008, Math.min(1 - y, Number(r.h) || 0.02));
            return {
              id: typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : `roi_${slotNum}_${rIdx + 1}`,
              label:
                typeof r.label === 'string' && r.label.trim()
                  ? r.label.trim().slice(0, 40)
                  : ROI_KIND_META[kind].label,
              kind,
              x: Number(x.toFixed(4)),
              y: Number(y.toFixed(4)),
              w: Number(w.toFixed(4)),
              h: Number(h.toFixed(4)),
            };
          })
      : [];

    const desktopDisplayId =
      typeof found.desktopDisplayId === 'string' && found.desktopDisplayId.trim()
        ? found.desktopDisplayId.trim().slice(0, 80)
        : undefined;
    const desktopDisplayName =
      typeof found.desktopDisplayName === 'string' && found.desktopDisplayName.trim()
        ? found.desktopDisplayName.trim().slice(0, 80)
        : undefined;
    const rawB = found.desktopBounds;
    const desktopBounds =
      rawB &&
      typeof rawB === 'object' &&
      Number.isFinite(Number(rawB.x)) &&
      Number.isFinite(Number(rawB.y)) &&
      Number.isFinite(Number(rawB.width)) &&
      Number.isFinite(Number(rawB.height)) &&
      Number(rawB.width) > 0 &&
      Number(rawB.height) > 0
        ? {
            x: Math.round(Number(rawB.x)),
            y: Math.round(Number(rawB.y)),
            width: Math.round(Number(rawB.width)),
            height: Math.round(Number(rawB.height)),
          }
        : undefined;

    return {
      slot: slotNum,
      name:
        typeof found.name === 'string' && found.name.trim()
          ? found.name.trim().slice(0, 40)
          : DEFAULT_SLOT_NAMES[slotNum],
      enabled: found.enabled !== false,
      rois,
      ...(desktopDisplayId ? { desktopDisplayId } : {}),
      ...(desktopDisplayName ? { desktopDisplayName } : {}),
      ...(desktopBounds ? { desktopBounds } : {}),
    };
  });
}

export function countActiveSensorRois(slots: SensorSlotConfig[]): { sensorCount: number; privacyCount: number } {
  let sensorCount = 0;
  let privacyCount = 0;
  for (const s of slots) {
    for (const r of s.rois) {
      if (r.kind === 'privacidade') privacyCount++;
      else sensorCount++;
    }
  }
  return { sensorCount, privacyCount };
}

/**
 * Draws opaque privacy blackout rectangles over any `privacidade` ROI inside the target draw box.
 */
export function applyPrivacyMasksToCanvas(
  ctx: CanvasRenderingContext2D,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  rois?: SensorRoiRect[]
): void {
  if (!rois || rois.length === 0) return;
  for (const roi of rois) {
    if (roi.kind !== 'privacidade') continue;
    const rx = dx + roi.x * dw;
    const ry = dy + roi.y * dh;
    const rw = roi.w * dw;
    const rh = roi.h * dh;
    ctx.fillStyle = '#020617';
    ctx.fillRect(rx, ry, rw, rh);
    if (rw >= 64 && rh >= 22) {
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('PRIVADO', rx + rw / 2, ry + rh / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
  }
}

/**
 * Captures a full screen frame with privacy blackout zones already applied.
 */
export function captureMaskedFullFrameAsJpeg(
  video: HTMLVideoElement | null | undefined,
  rois?: SensorRoiRect[],
  maxWidth = 1280,
  quality = 0.72
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
  const w = Math.max(320, Math.round(video.videoWidth * scale));
  const h = Math.max(180, Math.round(video.videoHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  applyPrivacyMasksToCanvas(ctx, 0, 0, w, h, rois);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Crops a single Olho do Sensor (ROI) region from the original full-res video frame
 * so Gemini Vision reads tiny broker numbers (pontos, contratos, R$) at sharp resolution.
 */
export function cropRoiFromVideo(
  video: HTMLVideoElement | null | undefined,
  roi: SensorRoiRect,
  allRois?: SensorRoiRect[],
  maxWidth = 960,
  quality = 0.85
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  if (roi.kind === 'privacidade') return null;

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const sx = Math.max(0, Math.floor(roi.x * vw));
  const sy = Math.max(0, Math.floor(roi.y * vh));
  const sw = Math.max(16, Math.min(vw - sx, Math.ceil(roi.w * vw)));
  const sh = Math.max(16, Math.min(vh - sy, Math.ceil(roi.h * vh)));

  const scale = sw > maxWidth ? maxWidth / sw : 1;
  const dw = Math.max(64, Math.round(sw * scale));
  const dh = Math.max(48, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, dw, dh);

  // If any privacy mask overlaps this crop, black out the overlapping area too
  const privacyRois = (allRois ?? []).filter((r) => r.kind === 'privacidade');
  for (const p of privacyRois) {
    const px = ((p.x * vw - sx) / sw) * dw;
    const py = ((p.y * vh - sy) / sh) * dh;
    const pw = ((p.w * vw) / sw) * dw;
    const ph = ((p.h * vh) / sh) * dh;
    if (px + pw > 0 && px < dw && py + ph > 0 && py < dh) {
      ctx.fillStyle = '#020617';
      ctx.fillRect(px, py, pw, ph);
    }
  }

  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Builds the AI payload list for one connected monitor slot:
 * - High-res cropped images for every non-privacy sensor ROI on that slot
 * - Plus a privacy-masked full-screen context frame (lighter resolution if ROIs already exist)
 */
export function buildAiImagesForSlot(
  slot: SensorSlotConfig,
  video: HTMLVideoElement | null | undefined
): Array<{ label: string; imageDataUrl: string }> {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return [];
  }
  const sensorRois = slot.rois.filter((r) => r.kind !== 'privacidade');
  const results: Array<{ label: string; imageDataUrl: string }> = [];

  if (sensorRois.length > 0) {
    for (const roi of sensorRois.slice(0, 4)) {
      const cropped = cropRoiFromVideo(video, roi, slot.rois, 960, 0.85);
      if (cropped) {
        results.push({
          label: `Tela ${slot.slot} — ${slot.name} [ROI ${ROI_KIND_META[roi.kind].shortLabel}: ${roi.label}]`,
          imageDataUrl: cropped,
        });
      }
    }
    const ctxFrame = captureMaskedFullFrameAsJpeg(video, slot.rois, 960, 0.65);
    if (ctxFrame) {
      results.push({
        label: `Tela ${slot.slot} — ${slot.name} (visão geral)`,
        imageDataUrl: ctxFrame,
      });
    }
  } else {
    const full = captureMaskedFullFrameAsJpeg(video, slot.rois, 1280, 0.72);
    if (full) {
      results.push({
        label: `Tela ${slot.slot} — ${slot.name}`,
        imageDataUrl: full,
      });
    }
  }

  return results;
}
