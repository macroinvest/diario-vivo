import type { SensorRoiKind, SensorRoiRect } from '../types/diario.ts';

export type QtdReadState = 'ZERADO' | 'COMPRA' | 'VENDA' | 'OCCLUDED' | 'UNKNOWN';

export interface RgbaBuffer {
  data: Uint8ClampedArray | number[];
  width: number;
  height: number;
}

export const POS_RE = /^(\d{1,3})\s*([CV])$/i;
export const ZERO_TOKENS = new Set(['', '-', '–', '—', '_', '0', '--']);
const MONEY_DEC_RE = /([+\-–—])?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+[.,]\d{2})(?!\d)/g;
const SMART_PRICE_RE = /(\d{1,3}(?:[.,]+\d{3})+[.,]+\d{1,4}|\d{1,3}[.,]+\d{3}(?![.,]?\d)|\d+[.,]+\d{1,4}|\d{4,7})/g;

export const BOLETA_GROUP_KINDS: ReadonlySet<SensorRoiKind> = new Set([
  'qtd',
  'medio',
  'bid_ask',
  'res_aberto',
  'res_dia',
]);

/**
 * Normalizes OCR noise around Profit Pro's rounded position pill (e.g. 'C1C' -> '1C', '1C|' -> '1C', 'IC' -> '1C').
 */
export function normPosRaw(raw: string): string {
  let s = (raw || '').toUpperCase().replace(/\s+/g, '').trim();
  // Remove left rounded pill border misread as C, I, l or |
  s = s.replace(/^[CIL|]+(?=\d+[CV])/, '');
  // Remove right rounded pill border misread as I, l or |
  s = s.replace(/(?<=[CV])[IL|]+$/, '');
  // Duplicate trailing C/V border (e.g. '1CC' -> '1C')
  s = s.replace(/^(\d{1,3}[CV])[CV]$/, '$1');
  // Classic confusion: 'IC' -> '1C', 'IV' -> '1V'
  if (/^[IL|][CV]$/.test(s)) {
    s = `1${s[1]}`;
  }
  return s;
}

/**
 * Detects trade side from Profit Pro's colored position pill (green/olive/blue = COMPRA, red/pink = VENDA).
 */
export function detectPillSide(buf: RgbaBuffer): 'COMPRA' | 'VENDA' | null {
  const { data, width, height } = buf;
  let redPx = 0;
  let buyPx = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r > 82 && r - g > 22 && r - b > 18) {
      redPx++;
    } else if (
      (g > 72 && g - r > 12) ||
      (g > 85 && r > 65 && g - b > 22) ||
      (b > 85 && b - r > 22) ||
      (g > 70 && b > 70 && r < 55)
    ) {
      buyPx++;
    }
  }
  const area = Math.max(1, (width || 1) * (height || 1));
  const minPx = Math.max(8, Math.min(18, Math.round(area * 0.025)));
  if (redPx >= minPx && redPx > buyPx * 1.35) return 'VENDA';
  if (buyPx >= minPx && buyPx > redPx * 1.35) return 'COMPRA';
  return null;
}

/**
 * Computes normalized Mean Absolute RGB Error (0..255) between two RGBA buffers
 * by sampling a 16x8 grid so buffers of slightly different DPI scales still match cleanly.
 * Lower values (< 22) mean the two captures show the exact same screen pixels.
 */
export function computeRgbaSimilarityMae(a: RgbaBuffer, b: RgbaBuffer): number {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return 255;
  }
  const cols = Math.min(20, Math.max(4, Math.min(a.width, b.width)));
  const rows = Math.min(10, Math.max(3, Math.min(a.height, b.height)));
  let sumDiff = 0;
  let count = 0;
  for (let ry = 0; ry < rows; ry++) {
    const ay = Math.min(a.height - 1, Math.floor(((ry + 0.5) / rows) * a.height));
    const by = Math.min(b.height - 1, Math.floor(((ry + 0.5) / rows) * b.height));
    for (let rx = 0; rx < cols; rx++) {
      const ax = Math.min(a.width - 1, Math.floor(((rx + 0.5) / cols) * a.width));
      const bx = Math.min(b.width - 1, Math.floor(((rx + 0.5) / cols) * b.width));
      const ai = (ay * a.width + ax) * 4;
      const bi = (by * b.width + bx) * 4;
      sumDiff +=
        Math.abs((a.data[ai] ?? 0) - (b.data[bi] ?? 0)) +
        Math.abs((a.data[ai + 1] ?? 0) - (b.data[bi + 1] ?? 0)) +
        Math.abs((a.data[ai + 2] ?? 0) - (b.data[bi + 2] ?? 0));
      count += 3;
    }
  }
  return count > 0 ? sumDiff / count : 255;
}

/**
 * Sub-millisecond zero-OCR check for whether a Profit Pro Qtd ROI currently holds an open position.
 * Works for green pills, red pills, blue pills, AND Profit themes where a SHORT ("2 V") is drawn
 * in a dark-green or neutral pill (so color alone never misses an entry or splits on P&L color flip).
 */
export function detectQtdOpenSignal(
  buf: RgbaBuffer,
  baseline: RgbaBuffer | null = null
): { inPosition: boolean; colorHint: 'COMPRA' | 'VENDA' | null; brightGlyphPx: number } {
  const { width, height, data } = buf;
  if (!data || width <= 0 || height <= 0) {
    return { inPosition: false, colorHint: null, brightGlyphPx: 0 };
  }
  const wide = isWideBoletaRow(width, height);
  const xStart = wide && width - Math.round(width * 0.56) >= 40 ? Math.round(width * 0.56) : 0;

  let redPx = 0;
  let buyPx = 0;
  let brightGlyphPx = 0;
  let baseBrightPx = 0;
  const hasMatchingBaseline =
    baseline != null && baseline.width === width && baseline.height === height;
  const bData = hasMatchingBaseline ? baseline.data : null;

  for (let y = 0; y < height; y++) {
    for (let x = xStart; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      if (r > 82 && r - g > 22 && r - b > 18) {
        redPx++;
      } else if (
        (g > 72 && g - r > 12) ||
        (g > 85 && r > 65 && g - b > 22) ||
        (b > 85 && b - r > 22) ||
        (g > 70 && b > 70 && r < 55)
      ) {
        buyPx++;
      }
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (luma >= 145) brightGlyphPx++;
      if (bData) {
        const bluma = 0.299 * bData[i] + 0.587 * bData[i + 1] + 0.114 * bData[i + 2];
        if (bluma >= 145) baseBrightPx++;
      }
    }
  }

  const rightArea = Math.max(1, (width - xStart) * height);
  const minColorPx = Math.max(7, Math.min(14, Math.round(rightArea * 0.02)));
  let colorHint: 'COMPRA' | 'VENDA' | null = null;
  if (redPx >= minColorPx && redPx > buyPx * 1.35) colorHint = 'VENDA';
  else if (buyPx >= minColorPx && buyPx > redPx * 1.35) colorHint = 'COMPRA';

  if (colorHint !== null) {
    return { inPosition: true, colorHint, brightGlyphPx };
  }

  // Fallback for monochrome/dark-theme pills without strong saturation:
  // bright white/gray digits appearing where flat baseline had none
  const newBright = hasMatchingBaseline ? brightGlyphPx - baseBrightPx : brightGlyphPx;
  // Guard against white window occlusion (bright ratio >= 30% of the right slice is a white window, not digits)
  const brightRatio = brightGlyphPx / rightArea;
  const hasNeutralDigits = newBright >= 10 && brightRatio < 0.28;
  return { inPosition: hasNeutralDigits, colorHint: null, brightGlyphPx };
}

/**
 * Detects red negative P&L text in Profit Pro in case OCR drops the thin minus sign.
 */
export function detectRedText(buf: RgbaBuffer): boolean {
  const { data } = buf;
  let redPx = 0;
  let greenPx = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    if (r > 120 && r - g > 38 && r - b > 38) redPx++;
    if (g > 110 && g - r > 28) greenPx++;
  }
  return redPx >= 6 && redPx > greenPx * 2;
}

const _LUMA_HIST = new Uint32Array(256);

/**
 * Computes luminance stats (mean, p75, p84, pmax, pmin) in O(n) using a reusable 256-bin histogram
 * (zero per-frame Float32Array allocations and zero O(n log n) sort).
 */
export function computeLumaStats(buf: RgbaBuffer): { mean: number; p75: number; p84: number; pmax: number; pmin: number } {
  const data = buf.data;
  const n = Math.max(1, Math.floor(data.length / 4));
  _LUMA_HIST.fill(0);
  let sum = 0;
  let pmin = 255;
  let pmax = 0;
  const len = n * 4;
  for (let o = 0; o < len; o += 4) {
    // ITU-R BT.601 fixed-point luma (matches 0.299r + 0.587g + 0.114b within <0.5)
    const l = (77 * data[o] + 150 * data[o + 1] + 29 * data[o + 2] + 128) >> 8;
    _LUMA_HIST[l] += 1;
    sum += l;
    if (l < pmin) pmin = l;
    if (l > pmax) pmax = l;
  }
  const target75 = Math.min(n - 1, Math.floor(n * 0.75));
  const target84 = Math.min(n - 1, Math.floor(n * 0.84));
  let cum = 0;
  let p75 = pmin;
  let p84 = pmin;
  let found75 = false;
  let found84 = false;
  for (let b = pmin; b <= pmax; b++) {
    cum += _LUMA_HIST[b];
    if (!found75 && cum > target75) {
      p75 = b;
      found75 = true;
    }
    if (!found84 && cum > target84) {
      p84 = b;
      found84 = true;
      break;
    }
  }
  return {
    mean: sum / n,
    p75,
    p84,
    pmax,
    pmin,
  };
}

/**
 * Computes a background-color-invariant foreground glyph mask hash for Qtd pills.
 * Normalizes luma via (luma - pmin) / (pmax - pmin) so the exact same "2 V" text rendered on a
 * green profit pill vs red drawdown pill produces the exact same cache key.
 */
export function computeNormalizedGlyphMaskHash(buf: RgbaBuffer, focusRightForWide = false): string {
  const { width, height, data } = buf;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return 'gm:0x0';
  const wide = focusRightForWide && isWideBoletaRow(width, height);
  const startX = wide && width - Math.round(width * 0.56) >= 40 ? Math.round(width * 0.56) : 0;

  let pmin = 255;
  let pmax = 0;
  let sum = 0;
  let count = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = startX; x < width; x++) {
      const o = (rowOff + x) * 4;
      const l = (77 * data[o] + 150 * data[o + 1] + 29 * data[o + 2] + 128) >> 8;
      if (l < pmin) pmin = l;
      if (l > pmax) pmax = l;
      sum += l;
      count += 1;
    }
  }
  const span = pmax - pmin;
  if (span < 28 || count === 0) {
    return `gm:flat:${width - startX}x${height}:${pmax >> 4}`;
  }
  const mean = sum / count;
  const brightOnDark = mean < (pmin + pmax) * 0.55;
  const thr = pmin + span * (brightOnDark ? 0.52 : 0.48);

  const stepX = Math.max(1, Math.floor((width - startX) / 48));
  const stepY = Math.max(1, Math.floor(height / 18));
  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  let fgCount = 0;
  for (let y = 0; y < height; y += stepY) {
    const rowOff = y * width;
    for (let x = startX; x < width; x += stepX) {
      const o = (rowOff + x) * 4;
      const l = (77 * data[o] + 150 * data[o + 1] + 29 * data[o + 2] + 128) >> 8;
      const fg = brightOnDark ? (l >= thr ? 1 : 0) : l <= thr ? 1 : 0;
      fgCount += fg;
      h1 ^= fg | (((x - startX) & 7) << 1);
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 ^= fg + (y & 31) * 31 + ((x - startX) & 63);
      h2 = Math.imul(h2, 2246822507) >>> 0;
    }
  }
  return `gm:${width - startX}x${height}:${fgCount}:${h1.toString(36)}:${h2.toString(36)}`;
}

export function isWideBoletaRow(width: number, height: number): boolean {
  return width >= 115 && width >= height * 4.2;
}

/**
 * Checks whether the boleta row is occluded/collapsed by comparing against the ZERADO baseline.
 * - Left 44% catches windows sliding over the fixed "Qtd" label (diff >= 38%).
 * - Right 56% / full bright-neutral check catches white/light-gray windows (Chrome, OS dialogs, toasts)
 *   overlapping the right side of a dark boleta while leaving the left "Qtd" label exposed.
 */
export function isBoletaRowOccludedBuffer(
  current: RgbaBuffer,
  baseline: RgbaBuffer | null
): { occluded: boolean; ratioFull: number; leftDiff: number } {
  if (!baseline || current.width !== baseline.width || current.height !== baseline.height) {
    return { occluded: false, ratioFull: 0, leftDiff: 0 };
  }
  const { width, height, data } = current;
  const bData = baseline.data;
  const totalPx = Math.max(1, width * height);
  const wide = isWideBoletaRow(width, height);
  const cutL = wide ? Math.max(24, Math.round(width * 0.44)) : 0;
  // Ignore the outermost 12% on the right edge so a neighboring white window grazing the border
  // never falsely freezes a live Profit boleta as OCCLUDED.
  const rightEnd = wide ? Math.max(cutL + 1, Math.round(width * 0.88)) : width;

  let diffAll = 0;
  let diffLeft = 0;
  let lumaSum = 0;
  let baseLumaSum = 0;
  let leftTotal = 0;
  let rightTotal = 0;
  let rightLumaSum = 0;
  let baseRightLumaSum = 0;
  let rightBrightNeutralNew = 0;
  let fullBrightNeutralNew = 0;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];
      const br = bData[idx];
      const bg = bData[idx + 1];
      const bb = bData[idx + 2];
      const dr = Math.abs(r - br);
      const dg = Math.abs(g - bg);
      const db = Math.abs(b - bb);
      const changed = dr > 28 || dg > 28 || db > 28;
      if (changed) diffAll++;

      const cLuma = 0.299 * r + 0.587 * g + 0.114 * b;
      const bLuma = 0.299 * br + 0.587 * bg + 0.114 * bb;
      const sat = Math.max(r, g, b) - Math.min(r, g, b);
      const isNewBrightNeutral = bLuma < 105 && cLuma >= 155 && sat <= 35;

      lumaSum += cLuma;
      baseLumaSum += bLuma;
      if (isNewBrightNeutral) fullBrightNeutralNew++;

      if (wide) {
        if (x < cutL) {
          leftTotal++;
          if (changed) diffLeft++;
        } else if (x < rightEnd) {
          rightTotal++;
          rightLumaSum += cLuma;
          baseRightLumaSum += bLuma;
          if (isNewBrightNeutral) rightBrightNeutralNew++;
        }
      }
    }
  }

  const ratioFull = diffAll / totalPx;
  const leftDiff = leftTotal > 0 ? diffLeft / leftTotal : 0;
  const baseMeanLuma = baseLumaSum / totalPx;
  if (wide) {
    const rightBrightRatio = rightTotal > 0 ? rightBrightNeutralNew / rightTotal : 0;
    const rightMeanLuma = rightTotal > 0 ? rightLumaSum / rightTotal : 0;
    const baseRightMeanLuma = rightTotal > 0 ? baseRightLumaSum / rightTotal : 0;
    const rightWindowCovered =
      baseMeanLuma < 105 &&
      (rightBrightRatio >= 0.16 || (baseRightMeanLuma < 85 && rightMeanLuma >= 158));
    return { occluded: leftDiff >= 0.45 || rightWindowCovered, ratioFull, leftDiff };
  }
  const meanLuma = lumaSum / totalPx;
  const fullBrightRatio = fullBrightNeutralNew / totalPx;
  const occluded =
    (ratioFull >= 0.82 && meanLuma > 125) || (baseMeanLuma < 105 && fullBrightRatio >= 0.2);
  return { occluded, ratioFull, leftDiff: ratioFull };
}

/**
 * Safety net for ultra-fast scalps missed during temporary boleta occlusion.
 * Requires >= 2 stable flat Res. do Dia readings before AND >= 2 stable readings after,
 * recent occlusion, no trade closed in between, and |delta| >= minDeltaMoney.
 */
export function detectMissedScalpByResDia(params: {
  history: Array<{ ms: number; value: number }>;
  lastTradeClosedMs: number;
  lastOcclusionMs: number;
  nowMs: number;
  minDeltaMoney?: number;
  occlusionWindowMs?: number;
}): {
  resDiaAntes: number;
  resDiaDepois: number;
  deltaResDia: number;
  startedMs: number;
  endedMs: number;
} | null {
  const {
    history,
    lastTradeClosedMs,
    lastOcclusionMs,
    nowMs,
    minDeltaMoney = 1.0,
    occlusionWindowMs = 60_000,
  } = params;
  if (!history || history.length < 4) return null;
  if (lastOcclusionMs <= 0 || nowMs - lastOcclusionMs > occlusionWindowMs) return null;

  const after = history.slice(-2);
  if (Math.abs(after[1].value - after[0].value) > 0.5) return null;
  const currVal = after[1].value;

  // Walk backward to find the latest stable pair matching a different value BEFORE the jump
  for (let i = history.length - 3; i >= 1; i--) {
    const p1 = history[i - 1];
    const p2 = history[i];
    if (Math.abs(p2.value - p1.value) > 0.5) continue;
    const prevVal = p2.value;
    const delta = Math.round((currVal - prevVal) * 100) / 100;
    if (Math.abs(delta) < minDeltaMoney) return null;
    if (lastTradeClosedMs >= p2.ms) return null;
    if (lastOcclusionMs < p2.ms - 5000 || lastOcclusionMs > after[1].ms + 5000) return null;
    return {
      resDiaAntes: prevVal,
      resDiaDepois: currVal,
      deltaResDia: delta,
      startedMs: p2.ms,
      endedMs: after[1].ms,
    };
  }
  return null;
}

/**
 * Returns true when a captured Qtd ROI frame looks like a bright white/light-gray window
 * (e.g. Diário Vivo header or OS dialog) covering a dark Profit Pro boleta, so it must NEVER
 * be saved as the ZERADO baseline.
 */
export function isLikelyWhiteOccludedFrame(buf: RgbaBuffer | null): boolean {
  if (!buf || !buf.data || buf.width <= 0 || buf.height <= 0) return true;
  const { width, height, data } = buf;
  const totalPx = Math.max(1, width * height);
  let brightNeutralPx = 0;
  let lumaSum = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    lumaSum += luma;
    const sat = Math.max(r, g, b) - Math.min(r, g, b);
    if (luma >= 180 && sat <= 35) brightNeutralPx++;
  }
  const meanLuma = lumaSum / totalPx;
  const brightRatio = brightNeutralPx / totalPx;
  return meanLuma >= 155 || brightRatio >= 0.45;
}

/**
 * Cross-ROI confirmation guard when transitioning from ZERADO -> OPEN.
 * Prevents phantom trades (e.g. when a browser window grazes the edge of Qtd while Profit Pro
 * is actually flat with Médio = R$ 0,00 and Res. Aberto = R$ 0,00, or when sibling ROIs are covered).
 */
export function shouldRejectUnconfirmedOcrOpen(params: {
  hasMedioRoi: boolean;
  hasResAbertoRoi: boolean;
  precoMedio: number | null;
  resAberto: number | null;
  hasExplicitQtdSide?: boolean;
  pillSide?: 'COMPRA' | 'VENDA' | null;
}): boolean {
  const { hasMedioRoi, hasResAbertoRoi, precoMedio, resAberto, hasExplicitQtdSide, pillSide } = params;
  const hasValidMedio = precoMedio != null && Number.isFinite(precoMedio) && precoMedio > 0;
  const hasNonZeroRa = resAberto != null && Number.isFinite(resAberto) && Math.abs(resAberto) >= 0.05;
  // In Replay/Simulator right on the entry tick, Res. Aberto can legitimately be R$ 0,00:
  // if Qtd explicitly read C/V AND colored pill is present AND Res. Aberto rendered a number (not occluded), confirm open!
  const hasExplicitPillWithRa = Boolean(hasExplicitQtdSide && pillSide != null && resAberto != null && Number.isFinite(resAberto));
  if (hasMedioRoi) {
    return !hasValidMedio && !hasNonZeroRa && !hasExplicitPillWithRa;
  }
  if (hasResAbertoRoi) {
    return resAberto == null;
  }
  return false;
}

/**
 * Classifies OCR text returned for the Qtd pill row.
 */
export function parseQtdText(
  rawText: string,
  options?: {
    meanLuma?: number;
    p75?: number;
    pillSide?: 'COMPRA' | 'VENDA' | null;
    allowColorDigit?: boolean;
    diffRatio?: number;
    hasBaseline?: boolean;
    isWide?: boolean;
  }
): { state: QtdReadState; qty: number | null; normalized: string } {
  const normalized = normPosRaw(rawText);
  const m = normalized.match(POS_RE);
  if (m) {
    const qty = Number(m[1]);
    const side: QtdReadState = m[2].toUpperCase() === 'C' ? 'COMPRA' : 'VENDA';
    return qty === 0 ? { state: 'ZERADO', qty: 0, normalized } : { state: side, qty, normalized };
  }

  const meanL = options?.meanLuma ?? 80;
  const p75 = options?.p75 ?? 60;
  const pillSide = options?.pillSide ?? null;
  const allowColorDigit = Boolean(options?.allowColorDigit);
  const ratio = options?.diffRatio ?? 1;
  const hasBaseline = Boolean(options?.hasBaseline);
  const isWide = Boolean(options?.isWide);

  // Color + digit fallback ONLY when explicitly allowed (flat -> opening; NEVER mid-trade!)
  // Wide boleta rows (e.g. "Qtd Conta    [2 V]") change only ~2.0-2.5% of total pixels when a pill appears.
  if (
    allowColorDigit &&
    /^\d+$/.test(normalized) &&
    Number(normalized) >= 1 &&
    Number(normalized) <= 99 &&
    (ratio >= 0.012 || !hasBaseline) &&
    pillSide
  ) {
    const q = Number(normalized);
    return { state: pillSide, qty: q, normalized: `${q}${pillSide[0]}*` };
  }

  if (['-', '–', '—', '--', '0'].includes(normalized) && pillSide === null && meanL < 220) {
    return { state: 'ZERADO', qty: 0, normalized };
  }

  if (pillSide === null && p75 < 68 && meanL < 78) {
    return { state: 'ZERADO', qty: 0, normalized: '-' };
  }

  if (ZERO_TOKENS.has(normalized)) {
    if (!isWide && hasBaseline && ratio > 0.78) {
      return { state: 'OCCLUDED', qty: null, normalized: 'OCCLUDED' };
    }
    if (pillSide === null && meanL < 200) {
      return { state: 'ZERADO', qty: 0, normalized: normalized || '-' };
    }
    return { state: 'UNKNOWN', qty: null, normalized: normalized || 'OCCLUDED' };
  }

  if (!isWide && hasBaseline && ratio > 0.78) {
    return { state: 'OCCLUDED', qty: null, normalized: 'OCCLUDED' };
  }

  return { state: 'UNKNOWN', qty: null, normalized };
}

/**
 * Parses PT-BR / US monetary values from OCR text of Res. Aberto / Res. do Dia.
 */
export function parseMoneyOcr(raw: string, isRed = false): number | null {
  const s = (raw || '').trim().replace(/O/g, '0').replace(/o/g, '0');
  if (!s || !/\d/.test(s)) return null;

  const sClean = s.replace(/(?:US|R)[$S58]\s*/gi, '');
  let matches = [...sClean.matchAll(MONEY_DEC_RE)];
  let targetStr = sClean;
  if (matches.length === 0) {
    matches = [...s.matchAll(MONEY_DEC_RE)];
    targetStr = s;
  }
  if (matches.length === 0) return null;

  const m = matches[matches.length - 1];
  const mIndex = m.index ?? 0;
  const negSign = m[1] && ['-', '–', '—'].includes(m[1]);
  const priorHasNeg = /[-–—(]/.test(targetStr.slice(0, mIndex + 1));
  const neg = Boolean(negSign || priorHasNeg);

  let num = m[2];
  if (num.includes(',') && num.includes('.')) {
    num = num.lastIndexOf(',') > num.lastIndexOf('.') ? num.replace(/\./g, '').replace(',', '.') : num.replace(/,/g, '');
  } else if (num.includes(',')) {
    num = num.replace(',', '.');
  }
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  const signed = v > 0 && (neg || isRed) ? -Math.abs(v) : v;
  return Number(signed.toFixed(2));
}

export function normPriceOcrText(raw: string): string {
  let s = (raw || '').trim().replace(/O/g, '0').replace(/o/g, '0');
  s = s.replace(/(?:US|R)\s*[$S]?\s*/gi, ' ');
  s = s.replace(/[$S](?=[.,]\d{3}\b)/g, '5');
  return s;
}

export function parsePriceToken(tok: string): number | null {
  const t = (tok || '').trim().replace(/[.,]{2,}/g, '.');
  if (!t) return null;
  const seps = t.match(/[.,]/g) ?? [];
  let v: number;
  if (seps.length >= 2) {
    const parts = t.split(/[.,]/);
    v = Number(`${parts.slice(0, -1).join('')}.${parts[parts.length - 1]}`);
  } else if (seps.length === 1) {
    const [pInt, pDec] = t.split(/[.,]/, 2);
    // PT-BR futures formatting: exactly 3 digits after '.' or ',' with <= 3 int digits is thousands separator (e.g. 168.345 WIN or 5,668 WDO)
    if (pDec.length === 3 && pInt.length <= 3) {
      v = Number(`${pInt}${pDec}`);
    } else {
      v = Number(`${pInt}.${pDec}`);
    }
  } else {
    v = Number(t);
  }
  if (!Number.isFinite(v) || v <= 0) return null;
  return Number(v.toFixed(4));
}

/**
 * Guards against truncated/noisy OCR prices (e.g. 5.75 or 68.33 never pass as WDO ~5668).
 */
export function isPlausiblePrice(val: number | null | undefined, ativoBase = 'WDO', refPx?: number | null): boolean {
  if (val == null || !Number.isFinite(val) || val <= 0) return false;
  const b = (ativoBase || '').toUpperCase().trim();
  if (b === 'WDO' || b === 'DOL') {
    if (val < 1500 || val > 20000) return false;
  } else if (b === 'WIN' || b === 'IND') {
    if (val < 30000 || val > 500000) return false;
  }
  if (refPx != null && Number.isFinite(refPx) && refPx > 0) {
    if ((b === 'WDO' || b === 'DOL') && (refPx < 1500 || refPx > 20000)) return true;
    if ((b === 'WIN' || b === 'IND') && (refPx < 30000 || refPx > 500000)) return true;
    if (Math.abs(val - refPx) > Math.max(120, refPx * 0.04)) return false;
  }
  return true;
}

/**
 * Resolves the effective asset ticker for an observed price when the user switches Profit Replay
 * between B3 instruments (e.g. WIN @ 129.000 while workspace default was WDO) without updating the selector.
 */
export function resolveMatchedAssetForPrice(
  val: number | null | undefined,
  preferredAsset: string,
  extraTickers: string[] = []
): string | null {
  if (val == null || !Number.isFinite(val) || val <= 0) return null;
  const pref = (preferredAsset || 'WDO').toUpperCase().trim();
  if (isPlausiblePrice(val, pref)) return pref;

  for (const cand of extraTickers) {
    const up = (cand || '').toUpperCase().trim();
    if (!up || up === pref) continue;
    if ((up === 'WDO' || up === 'DOL' || up === 'WIN' || up === 'IND') && isPlausiblePrice(val, up)) {
      return up;
    }
  }
  if (isPlausiblePrice(val, 'WIN')) return 'WIN';
  if (isPlausiblePrice(val, 'WDO')) return 'WDO';
  return null;
}

export function parsePriceOcr(raw: string): number | null {
  const s = normPriceOcrText(raw);
  const vals: number[] = [];
  for (const m of s.matchAll(SMART_PRICE_RE)) {
    const v = parsePriceToken(m[1]);
    if (v != null) vals.push(v);
  }
  if (vals.length === 0) return null;
  const big = vals.filter((v) => v >= 1000);
  return big.length > 0 ? big[big.length - 1] : vals[vals.length - 1];
}

export function parseAllPrices(raw: string, ativoBase = ''): number[] {
  const s = normPriceOcrText(raw);
  const vals: number[] = [];
  for (const m of s.matchAll(SMART_PRICE_RE)) {
    const v = parsePriceToken(m[1]);
    if (v != null && v > 0 && (!ativoBase || isPlausiblePrice(v, ativoBase))) {
      vals.push(v);
    }
  }
  return vals;
}

export function parseBidAskText(
  raw: string,
  ativoBase = ''
): { bid: number | null; ask: number | null } {
  const vals = parseAllPrices(raw, ativoBase);
  if (vals.length >= 2) {
    const p1 = vals[0];
    const p2 = vals[1];
    if (Math.abs(p2 - p1) <= Math.max(50, Math.min(p1, p2) * 0.02)) {
      return { bid: Number(Math.min(p1, p2).toFixed(4)), ask: Number(Math.max(p1, p2).toFixed(4)) };
    }
    return { bid: Number(p1.toFixed(4)), ask: Number(p1.toFixed(4)) };
  }
  if (vals.length === 1) {
    return { bid: Number(vals[0].toFixed(4)), ask: Number(vals[0].toFixed(4)) };
  }
  return { bid: null, ask: null };
}

/**
 * Auto-shifts all sibling boleta ROIs (medio, bid_ask, res_aberto, res_dia) by (dx, dy)
 * when the trader moves or recalibrates the Qtd anchor row.
 */
export function shiftBoletaRois(
  rois: SensorRoiRect[],
  dx: number,
  dy: number,
  excludeId?: string
): SensorRoiRect[] {
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  return rois.map((r) => {
    if (!BOLETA_GROUP_KINDS.has(r.kind) || (excludeId && r.id === excludeId)) {
      return r;
    }
    const nx = clamp(r.x + dx, 0, Math.max(0, 1 - r.w));
    const ny = clamp(r.y + dy, 0, Math.max(0, 1 - r.h));
    return {
      ...r,
      x: Number(nx.toFixed(4)),
      y: Number(ny.toFixed(4)),
    };
  });
}

// ---- Browser Canvas Helpers (only called in the browser) ----

export type OcrFrameSource = HTMLVideoElement | HTMLCanvasElement;

/**
 * Freezes a single synchronized frame from a live video stream into a reusable canvas (<2ms).
 * Ensures Qtd, Res. Aberto, Médio, Bid/Ask, and Res. do Dia are all cropped from the exact same millisecond.
 */
export function captureVideoFrameSnapshot(
  video: HTMLVideoElement,
  reuseCanvas?: HTMLCanvasElement | null
): HTMLCanvasElement | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const canvas = reuseCanvas ?? document.createElement('canvas');
  if (canvas.width !== vw || canvas.height !== vh) {
    canvas.width = vw;
    canvas.height = vh;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, vw, vh);
  return canvas;
}

export function extractVideoRoiImageData(
  source: OcrFrameSource,
  roi: SensorRoiRect,
  subCrop?: { xFrac: number; wFrac?: number }
): { canvas: HTMLCanvasElement; imageData: ImageData; width: number; height: number } | null {
  if (!source) return null;
  let vw = 0;
  let vh = 0;
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    if (source.readyState < 2 || source.videoWidth <= 0 || source.videoHeight <= 0) return null;
    vw = source.videoWidth;
    vh = source.videoHeight;
  } else {
    const c = source as HTMLCanvasElement;
    if (c.width <= 0 || c.height <= 0) return null;
    vw = c.width;
    vh = c.height;
  }
  const fullSx = Math.max(0, Math.floor(roi.x * vw));
  const fullSy = Math.max(0, Math.floor(roi.y * vh));
  const fullSw = Math.max(8, Math.min(vw - fullSx, Math.ceil(roi.w * vw)));
  const fullSh = Math.max(8, Math.min(vh - fullSy, Math.ceil(roi.h * vh)));

  const sx = subCrop ? fullSx + Math.round(fullSw * subCrop.xFrac) : fullSx;
  const sw = subCrop
    ? Math.max(8, Math.min(vw - sx, Math.round(fullSw * (subCrop.wFrac ?? 1 - subCrop.xFrac))))
    : fullSw;

  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = fullSh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, sx, fullSy, sw, fullSh, 0, 0, sw, fullSh);
  const imageData = ctx.getImageData(0, 0, sw, fullSh);
  return { canvas, imageData, width: sw, height: fullSh };
}

/**
 * Prepares a bright-text-on-dark/colored-pill ROI into crisp black-on-white PNG canvas
 * using 4x bicubic luminance upscale BEFORE adaptive thresholding (POC primary pass).
 */
export function buildGlyphOcrCanvas(srcCanvas: HTMLCanvasElement, imageData: ImageData): HTMLCanvasElement {
  const { width, height, data } = imageData;
  const stats = computeLumaStats(imageData);
  const thr = Math.max(135, stats.p75 + 0.45 * (stats.pmax - stats.p75));

  // Build grayscale source canvas
  const gray = document.createElement('canvas');
  gray.width = width;
  gray.height = height;
  const gCtx = gray.getContext('2d');
  if (!gCtx) return srcCanvas;
  const gImg = gCtx.createImageData(width, height);
  for (let i = 0; i < data.length; i += 4) {
    const l = Math.min(255, Math.max(0, Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2])));
    gImg.data[i] = l;
    gImg.data[i + 1] = l;
    gImg.data[i + 2] = l;
    gImg.data[i + 3] = 255;
  }
  gCtx.putImageData(gImg, 0, 0);

  const scale = height < 48 ? 4 : 2;
  const border = 16;
  const out = document.createElement('canvas');
  out.width = width * scale + border * 2;
  out.height = height * scale + border * 2;
  const oCtx = out.getContext('2d', { willReadFrequently: true });
  if (!oCtx) return srcCanvas;
  oCtx.fillStyle = '#FFFFFF';
  oCtx.fillRect(0, 0, out.width, out.height);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';
  oCtx.drawImage(gray, 0, 0, width, height, border, border, width * scale, height * scale);

  const up = oCtx.getImageData(border, border, width * scale, height * scale);
  for (let i = 0; i < up.data.length; i += 4) {
    const v = up.data[i] >= thr ? 0 : 255;
    up.data[i] = v;
    up.data[i + 1] = v;
    up.data[i + 2] = v;
    up.data[i + 3] = 255;
  }
  oCtx.putImageData(up, border, border);
  return out;
}

/**
 * Standard high-contrast dark-on-white preprocessing (for prices, money, and fallback Qtd pass).
 */
export function buildStandardOcrCanvas(imageData: ImageData): HTMLCanvasElement {
  const { width, height, data } = imageData;
  const stats = computeLumaStats(imageData);
  const invert = stats.mean < 128;
  const span = stats.pmax - stats.pmin;

  const prep = document.createElement('canvas');
  prep.width = width;
  prep.height = height;
  const pCtx = prep.getContext('2d');
  if (!pCtx) return prep;
  const pImg = pCtx.createImageData(width, height);

  for (let i = 0; i < data.length; i += 4) {
    let l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (invert) l = 255 - l;
    if (span > 15) {
      const lo = invert ? 255 - stats.pmax : stats.pmin;
      const hi = invert ? 255 - stats.pmin : stats.pmax;
      const s = Math.max(1, hi - lo);
      l = Math.max(0, Math.min(255, ((l - lo) * 255) / s));
    }
    const v = l > 180 ? 255 : Math.round(l);
    pImg.data[i] = v;
    pImg.data[i + 1] = v;
    pImg.data[i + 2] = v;
    pImg.data[i + 3] = 255;
  }
  pCtx.putImageData(pImg, 0, 0);

  const scale = height < 48 ? 4 : 2;
  const border = 16;
  const out = document.createElement('canvas');
  out.width = width * scale + border * 2;
  out.height = height * scale + border * 2;
  const oCtx = out.getContext('2d');
  if (!oCtx) return prep;
  oCtx.fillStyle = '#FFFFFF';
  oCtx.fillRect(0, 0, out.width, out.height);
  oCtx.imageSmoothingEnabled = true;
  oCtx.imageSmoothingQuality = 'high';
  oCtx.drawImage(prep, 0, 0, width, height, border, border, width * scale, height * scale);
  return out;
}

/**
 * Isolates bright glyphs inside a colored pill (p84 threshold, nearest-neighbor upscale).
 */
export function buildPillOcrCanvas(imageData: ImageData): HTMLCanvasElement {
  const { width, height, data } = imageData;
  const stats = computeLumaStats(imageData);
  const thr = Math.max(115, stats.p84);

  const prep = document.createElement('canvas');
  prep.width = width;
  prep.height = height;
  const pCtx = prep.getContext('2d');
  if (!pCtx) return prep;
  const pImg = pCtx.createImageData(width, height);
  for (let i = 0; i < data.length; i += 4) {
    const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const v = l >= thr ? 0 : 255;
    pImg.data[i] = v;
    pImg.data[i + 1] = v;
    pImg.data[i + 2] = v;
    pImg.data[i + 3] = 255;
  }
  pCtx.putImageData(pImg, 0, 0);

  const scale = height < 48 ? 4 : 2;
  const border = 16;
  const out = document.createElement('canvas');
  out.width = width * scale + border * 2;
  out.height = height * scale + border * 2;
  const oCtx = out.getContext('2d');
  if (!oCtx) return prep;
  oCtx.fillStyle = '#FFFFFF';
  oCtx.fillRect(0, 0, out.width, out.height);
  oCtx.imageSmoothingEnabled = false;
  oCtx.drawImage(prep, 0, 0, width, height, border, border, width * scale, height * scale);
  return out;
}

/**
 * Slices a horizontal sub-region out of an existing canvas (e.g. right 44% for Qtd, right 64% for money/price).
 */
export function sliceCanvasRight(
  src: HTMLCanvasElement,
  startXFrac: number
): { canvas: HTMLCanvasElement; imageData: ImageData } | null {
  const cutX = Math.round(src.width * startXFrac);
  const w = src.width - cutX;
  if (w < 8) return null;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = src.height;
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(src, cutX, 0, w, src.height, 0, 0, w, src.height);
  return { canvas: out, imageData: ctx.getImageData(0, 0, w, src.height) };
}
