import type { Operacional, SessionMode, TranscriptLine, Workspace } from '../types/diario.ts';
import {
  applyScreenSnapshot,
  emptyTrackedTrade,
  type NewOperationDraft,
  type ScreenSnapshot,
} from './liveSessionTracker.ts';
import {
  filterPlausibleHighFreqMoneyItems,
  filterPlausibleHighFreqPriceItems,
} from './highFreqCapture.ts';
import { isPlausiblePrice, resolveMatchedAssetForPrice } from './profitOcr.ts';
import { getTickSize, getValorPonto, resolveBaseTicker, roundHalfUp } from './tradingMath.ts';
import type { RtdBundleTick, RtdEntrySnapshot } from './rtdBridge.ts';

export interface DecodedNumericPoint {
  tsMs: number;
  value: number;
}

export interface DecodedQtdPoint {
  tsMs: number;
  qty: number;
  side?: 'COMPRA' | 'VENDA' | null;
}

export interface DecodedTradeBundleInput {
  bundleId: number;
  side: 'COMPRA' | 'VENDA';
  startedMs: number;
  closedMs: number;
  ativo: string;
  ativoBase?: string | null;
  rdBeforeValues: number[];
  rdAfterValues: number[];
  qtdSamples: DecodedQtdPoint[];
  medioSamples: DecodedNumericPoint[];
  resAbertoSamples: DecodedNumericPoint[];
  ultimoSamples: DecodedNumericPoint[];
  rtdTicksBySym?: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot>;
  preferReplay?: boolean;
  workspace: Partial<Workspace>;
  mode: SessionMode;
  activeOpKey: string | null;
  activeOperacional?: Partial<Operacional> | null;
  priorFeeCt?: number | null;
  extraTranscript?: TranscriptLine[];
}

export interface DecodedTradeLeg {
  type: 'ENTRY' | 'ADD' | 'PARTIAL';
  tsMs: number;
  qtyDelta: number;
  qtyAfter: number;
  price: number | null;
  source: 'BOLETA_MEDIO' | 'RTD_ULT' | 'RTD_BID_ASK' | 'OCR_ULT';
}

export interface BundleCrossCheckSummary {
  rtdSymbol: string | null;
  qtdCorrected: number;
  raOutliersDropped: number;
  entryPriceSource: 'BOLETA_MEDIO' | 'RTD_ULT' | 'RTD_BID_ASK' | 'OCR_ULT' | 'UNKNOWN';
  entryLegs: DecodedTradeLeg[];
}

export interface ReconstructedTradeResult {
  draft: NewOperationDraft | null;
  rdBefore: number | null;
  rdAfter: number | null;
  usedSamples: {
    qtd: number;
    medio: number;
    resAberto: number;
    ultimo: number;
    rtdTicks?: number;
  };
  crossCheck: BundleCrossCheckSummary;
}

/**
 * Computes a robust median from multiple OCR readings of the same static/settling field (e.g. Res. do Dia).
 * Rejects single-frame OCR spikes (e.g., dropped comma/decimal like 240 -> 24000) when 3+ samples exist.
 */
export function computeRobustMedian(values: number[]): number | null {
  const clean = values
    .filter((v) => Number.isFinite(v))
    .sort((a, b) => a - b);
  if (clean.length === 0) return null;
  if (clean.length === 1) return roundHalfUp(clean[0], 2);
  if (clean.length === 2) {
    // If 2 readings diverge massively (e.g. one dropped a decimal), prefer the smaller absolute magnitude
    // only when one is >= 10x the other; otherwise average them.
    const a = clean[0];
    const b = clean[1];
    if (Math.abs(a) > 0 && Math.abs(b) >= Math.abs(a) * 10) return roundHalfUp(a, 2);
    if (Math.abs(b) > 0 && Math.abs(a) >= Math.abs(b) * 10) return roundHalfUp(b, 2);
    return roundHalfUp((a + b) / 2, 2);
  }

  // For 3+ readings, compute raw median then trim outliers > max(150, |med| * 0.8) away from median
  const rawMid = clean[Math.floor(clean.length / 2)];
  const tolerance = Math.max(150, Math.abs(rawMid) * 0.8);
  const inliers = clean.filter((v) => Math.abs(v - rawMid) <= tolerance);
  const pool = inliers.length > 0 ? inliers : clean;
  const mid = Math.floor(pool.length / 2);
  const median = pool.length % 2 === 1 ? pool[mid] : (pool[mid - 1] + pool[mid]) / 2;
  return roundHalfUp(median, 2);
}

/**
 * Selects unique-hash frame indices capped at `maxCount` while ALWAYS preserving
 * the first 3 frames (entry), last 3 frames (exit), and evenly spaced interior points.
 * Prevents 400+ frame Replay bundles from stalling Tesseract WASM for minutes.
 */
export function selectBundleDecodeIndices<T extends { hash: string }>(
  frames: T[],
  maxCount: number
): number[] {
  if (!Array.isArray(frames) || frames.length === 0 || maxCount <= 0) return [];
  const uniqueIdx: number[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < frames.length; i++) {
    const h = frames[i]?.hash || String(i);
    if (seen.has(h)) continue;
    seen.add(h);
    uniqueIdx.push(i);
  }
  if (uniqueIdx.length <= maxCount) return uniqueIdx;

  const picked = new Set<number>();
  const n = uniqueIdx.length;
  for (let k = 0; k < Math.min(3, n); k++) picked.add(uniqueIdx[k]);
  for (let k = Math.max(0, n - 3); k < n; k++) picked.add(uniqueIdx[k]);

  const remainingSlots = maxCount - picked.size;
  if (remainingSlots > 0 && n > 6) {
    const interior = uniqueIdx.slice(3, n - 3);
    if (interior.length <= remainingSlots) {
      for (const idx of interior) picked.add(idx);
    } else {
      for (let s = 0; s < remainingSlots; s++) {
        const pos = Math.min(
          interior.length - 1,
          Math.floor(((s + 0.5) * interior.length) / remainingSlots)
        );
        picked.add(interior[pos]);
      }
    }
  }
  return Array.from(picked).sort((a, b) => a - b);
}

/**
 * Selects Médio frame indices aligned to detected Qtd transitions (+100..200ms after change
 * to handle Profit Pro repaint lag), plus entry/exit anchors and evenly spaced fill.
 */
export function selectMedioIndicesForQtdTransitions<T extends { tsMs: number; hash: string }>(
  medioFrames: T[],
  qtdSamples: DecodedQtdPoint[],
  maxCount = 12
): number[] {
  if (!Array.isArray(medioFrames) || medioFrames.length === 0 || maxCount <= 0) return [];
  const baseIndices = selectBundleDecodeIndices(medioFrames, Math.min(maxCount, 8));
  const picked = new Set<number>(baseIndices);

  if (Array.isArray(qtdSamples) && qtdSamples.length > 1) {
    const sortedQtd = [...qtdSamples].sort((a, b) => a.tsMs - b.tsMs);
    for (let i = 1; i < sortedQtd.length && picked.size < maxCount; i++) {
      if (sortedQtd[i].qty === sortedQtd[i - 1].qty) continue;
      const targetTs = sortedQtd[i].tsMs + 140; // ~100-200ms repaint lag window
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let m = 0; m < medioFrames.length; m++) {
        const dt = Math.abs(medioFrames[m].tsMs - targetTs);
        if (dt < bestDist) {
          bestDist = dt;
          bestIdx = m;
        }
      }
      if (bestIdx >= 0) picked.add(bestIdx);
    }
  }
  return Array.from(picked).sort((a, b) => a - b).slice(0, maxCount);
}

/**
 * Matches in-process fused RTD ticks strictly to the traded base asset and Replay vs Live mode.
 * Returns null if no exact symbol ticks are available (Profit One / disconnected RTD falls back to OCR).
 */
export function extractMatchedRtdUltimoSamples(params: {
  rtdTicksBySym?: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot>;
  ativoBase: string;
  preferReplay: boolean;
  startedMs: number;
  closedMs: number;
  refPrice?: number | null;
}): { symbol: string; samples: DecodedNumericPoint[] } | null {
  const { rtdTicksBySym, rtdEntrySnapshot, ativoBase, preferReplay, startedMs, closedMs, refPrice } = params;
  if (!rtdTicksBySym || typeof rtdTicksBySym !== 'object') return null;

  const base = (ativoBase || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!base) return null;

  const matchesSym = (sym: string): boolean => {
    const up = sym.toUpperCase();
    return up.startsWith(`${base}FUT_`) || up.startsWith(`${base}_`) || up === base;
  };

  const candidates = Object.keys(rtdTicksBySym)
    .filter((sym) => matchesSym(sym) && Array.isArray(rtdTicksBySym[sym]) && rtdTicksBySym[sym].length > 0);
  if (candidates.length === 0) return null;

  const minTs = startedMs - 400;
  const maxTs = closedMs + 250;

  const collectWindow = (sym: string): DecodedNumericPoint[] => {
    const out: DecodedNumericPoint[] = [];
    for (const t of rtdTicksBySym[sym] || []) {
      if (
        t &&
        typeof t.ult === 'number' &&
        Number.isFinite(t.ult) &&
        t.ult > 0 &&
        t.tsMs >= minTs &&
        t.tsMs <= maxTs
      ) {
        out.push({ tsMs: t.tsMs, value: t.ult });
      }
    }
    return out;
  };

  const hasValidRef = refPrice != null && Number.isFinite(refPrice) && refPrice > 0;
  const refTol = hasValidRef ? refPrice! * 0.02 : 0;

  const scored = candidates
    .map((sym) => {
      const samples = collectWindow(sym);
      const isRep = sym.toUpperCase().endsWith('_G_0') || Boolean(rtdEntrySnapshot?.[sym]?.isReplay);
      const modePenalty = isRep === preferReplay ? 0 : 1;
      let priceMatched = true;
      let priceDist = 0;
      if (hasValidRef) {
        const prices =
          samples.length > 0
            ? samples.map((s) => s.value)
            : rtdEntrySnapshot?.[sym]?.ult && rtdEntrySnapshot[sym].ult! > 0
              ? [rtdEntrySnapshot[sym].ult!]
              : [];
        const med = computeRobustMedian(prices);
        if (med != null) {
          priceDist = Math.abs(med - refPrice!);
          priceMatched = priceDist <= refTol;
        }
      }
      return { sym, samples, modePenalty, priceMatched, priceDist };
    })
    .filter((c) => c.samples.length > 0);

  if (scored.length === 0) return null;

  scored.sort((a, b) => {
    // Disambiguate _G_0 vs _F_0 by traded price proximity when one matches medio and the other is far off
    if (hasValidRef && a.priceMatched !== b.priceMatched) {
      return a.priceMatched ? -1 : 1;
    }
    if (a.modePenalty !== b.modePenalty) return a.modePenalty - b.modePenalty;
    if (hasValidRef && Math.abs(a.priceDist - b.priceDist) > refTol * 0.25) {
      return a.priceDist - b.priceDist;
    }
    return b.samples.length - a.samples.length;
  });

  const best = scored[0];
  best.samples.sort((a, b) => a.tsMs - b.tsMs);
  return { symbol: best.sym, samples: best.samples };
}

/**
 * Rejects single-frame OCR spikes in the Qtd timeline (e.g. [6, 6, 86, 6] -> removes 86).
 */
export function filterPlausibleQtdSamples(
  samples: DecodedQtdPoint[],
  bundleSide: 'COMPRA' | 'VENDA'
): DecodedQtdPoint[] {
  const sorted = [...samples]
    .filter((s) => Number.isFinite(s.qty) && s.qty >= 1 && s.qty <= 500)
    .filter((s) => !s.side || s.side === bundleSide)
    .sort((a, b) => a.tsMs - b.tsMs);

  if (sorted.length <= 2) return sorted;

  const result: DecodedQtdPoint[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = i > 0 ? sorted[i - 1].qty : null;
    const next = i < sorted.length - 1 ? sorted[i + 1].qty : null;
    // Reject isolated 1-frame spike that jumps >= 4x away from BOTH immediate neighbors
    if (
      prev != null &&
      next != null &&
      cur.qty !== prev &&
      cur.qty !== next &&
      (cur.qty >= Math.max(prev, next) * 4 || (cur.qty * 4 <= Math.min(prev, next) && prev === next))
    ) {
      continue;
    }
    result.push(cur);
  }
  return result.length > 0 ? result : sorted;
}

/**
 * Filters Médio OCR samples to reject isolated OCR glitches while preserving real add-on / partial shifts.
 */
function filterPlausibleMedioSamples(
  samples: DecodedNumericPoint[],
  ativoBase: string,
  workspace: Partial<Workspace>
): DecodedNumericPoint[] {
  const sorted = [...samples]
    .filter((s) => Number.isFinite(s.value) && s.value > 0 && isPlausiblePrice(s.value, ativoBase, null))
    .sort((a, b) => a.tsMs - b.tsMs);
  if (sorted.length === 0) return [];

  const medianPrice = computeRobustMedian(sorted.map((s) => s.value));
  const maxAnchorDist = ativoBase === 'WIN' || ativoBase === 'IND' ? 1500 : 120;
  const anchored =
    medianPrice != null
      ? sorted.filter((s) => Math.abs(s.value - medianPrice) <= maxAnchorDist)
      : sorted;

  return anchored.length > 0 ? anchored : sorted;
}

/**
 * Resolves the true trade direction (COMPRA vs VENDA) for a sealed bundle.
 * CRITICAL: In Profit Pro, the Qtd pill background color frequently reflects P&L (green = in profit,
 * red = in drawdown) even on SHORT ("2 V") positions! Therefore:
 *  1. Majority vote of explicit Qtd OCR letter ("C" vs "V") ALWAYS wins.
 *  2. If Qtd OCR missed the letter, deduce direction mathematically from (ultimo - medio) * resAberto
 *     (positive product => COMPRA, negative product => VENDA).
 *  3. Only if neither is available, fall back to the pill color hint.
 */
export function resolveTrueBundleSide(params: {
  fallbackSide: 'COMPRA' | 'VENDA';
  qtdSamples: DecodedQtdPoint[];
  medioSamples: DecodedNumericPoint[];
  ultimoSamples: DecodedNumericPoint[];
  resAbertoSamples: DecodedNumericPoint[];
}): 'COMPRA' | 'VENDA' {
  const { fallbackSide, qtdSamples, medioSamples, ultimoSamples, resAbertoSamples } = params;
  let buyVotes = 0;
  let sellVotes = 0;
  for (const s of qtdSamples) {
    if (s.side === 'COMPRA') buyVotes += 1;
    else if (s.side === 'VENDA') sellVotes += 1;
  }
  if (buyVotes > sellVotes) return 'COMPRA';
  if (sellVotes > buyVotes) return 'VENDA';

  // Mathematical correlation fallback: compare (ultimo - medio) sign against resAberto sign
  if (medioSamples.length > 0 && ultimoSamples.length > 0 && resAbertoSamples.length > 0) {
    const med = computeRobustMedian(medioSamples.map((m) => m.value));
    if (med != null && med > 0) {
      let mathBuy = 0;
      let mathSell = 0;
      for (const ra of resAbertoSamples) {
        if (!Number.isFinite(ra.value) || Math.abs(ra.value) < 5) continue;
        // Find nearest ultimo sample within 600ms
        let bestU: DecodedNumericPoint | null = null;
        let bestDt = 601;
        for (const u of ultimoSamples) {
          const dt = Math.abs(u.tsMs - ra.tsMs);
          if (dt < bestDt) {
            bestDt = dt;
            bestU = u;
          }
        }
        if (bestU && Math.abs(bestU.value - med) >= 0.5) {
          const prod = (bestU.value - med) * ra.value;
          if (prod > 0) mathBuy += 1;
          else if (prod < 0) mathSell += 1;
        }
      }
      if (mathBuy > mathSell) return 'COMPRA';
      if (mathSell > mathBuy) return 'VENDA';
    }
  }

  return fallbackSide;
}

/**
 * Distinguishes B3 full contracts (DOL R$50/pt, IND R$1/pt — always traded in multiples of 5 contracts)
 * from mini contracts (WDO R$10/pt, WIN R$0.20/pt) that share identical price levels (~5.040 / ~128.000).
 * Uses mathematical consistency between financial P&L (Res. Aberto / ΔRes. do Dia) and price points
 * so a 25-contract DOLFUT trade (+R$ 4.750 / +3,80 pts) is never misread as WDO (+19,00 pts).
 */
export function inferMiniVsFullAsset(params: {
  ativoBase: string;
  maxQtd: number;
  qtdSamples: DecodedQtdPoint[];
  medioSamples: DecodedNumericPoint[];
  ultimoSamples: DecodedNumericPoint[];
  resAbertoSamples: DecodedNumericPoint[];
  deltaRd: number | null;
  rtdTicksBySym?: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot>;
  preferReplay: boolean;
  startedMs: number;
  closedMs: number;
  workspace: Partial<Workspace>;
}): string {
  const base = (params.ativoBase || '').toUpperCase().trim();
  const family =
    base === 'WDO' || base === 'DOL'
      ? { mini: 'WDO', full: 'DOL', vpMini: 10, vpFull: 50, tick: 0.5 }
      : base === 'WIN' || base === 'IND'
        ? { mini: 'WIN', full: 'IND', vpMini: 0.2, vpFull: 1.0, tick: 5 }
        : null;
  if (!family) return base;

  // B3 full contracts (DOL, IND) strictly trade in multiples of 5 contracts.
  if (params.maxQtd < 5 || params.maxQtd % 5 !== 0) {
    return family.mini;
  }

  const refPrice = params.medioSamples[0]?.value ?? null;
  const rtdMini = extractMatchedRtdUltimoSamples({
    rtdTicksBySym: params.rtdTicksBySym,
    rtdEntrySnapshot: params.rtdEntrySnapshot,
    ativoBase: family.mini,
    preferReplay: params.preferReplay,
    startedMs: params.startedMs,
    closedMs: params.closedMs,
    refPrice,
  });
  const rtdFull = extractMatchedRtdUltimoSamples({
    rtdTicksBySym: params.rtdTicksBySym,
    rtdEntrySnapshot: params.rtdEntrySnapshot,
    ativoBase: family.full,
    preferReplay: params.preferReplay,
    startedMs: params.startedMs,
    closedMs: params.closedMs,
    refPrice,
  });

  // Collect best price timeline available for the family (both mini & full quote the same price scale)
  const priceTimeline =
    (rtdFull?.samples.length ?? 0) >= (rtdMini?.samples.length ?? 0) && (rtdFull?.samples.length ?? 0) > 0
      ? rtdFull!.samples
      : (rtdMini?.samples.length ?? 0) > 0
        ? rtdMini!.samples
        : params.ultimoSamples;

  // Signal 1: Direct implied valor_ponto = |Res. Aberto| / (|ultimo - medio| * qtd)
  if (params.resAbertoSamples.length > 0 && priceTimeline.length > 0 && refPrice != null && refPrice > 0) {
    let fullVotes = 0;
    let miniVotes = 0;
    for (const ra of params.resAbertoSamples) {
      if (!Number.isFinite(ra.value) || Math.abs(ra.value) < family.vpMini * params.maxQtd * 0.4) continue;
      // Find nearest medio, ultimo, and qtd around ra.tsMs
      let nearestU: DecodedNumericPoint | null = null;
      let bestDt = 1200;
      for (const u of priceTimeline) {
        const dt = Math.abs(u.tsMs - ra.tsMs);
        if (dt < bestDt) {
          bestDt = dt;
          nearestU = u;
        }
      }
      if (!nearestU) continue;
      let curMed = refPrice;
      for (const m of params.medioSamples) {
        if (m.tsMs <= ra.tsMs + 150) curMed = m.value;
      }
      let curQty = params.maxQtd;
      for (const q of params.qtdSamples) {
        if (q.tsMs <= ra.tsMs + 150) curQty = q.qty;
      }
      const dPts = Math.abs(nearestU.value - curMed);
      if (dPts < family.tick || curQty < 5) continue;
      const vpImplied = Math.abs(ra.value) / (dPts * curQty);
      if (vpImplied >= family.vpFull * 0.65 && vpImplied <= family.vpFull * 1.45) {
        fullVotes += 1;
      } else if (vpImplied >= family.vpMini * 0.6 && vpImplied <= family.vpMini * 1.55) {
        miniVotes += 1;
      }
    }
    if (fullVotes >= 1 && fullVotes > miniVotes) return family.full;
    if (miniVotes >= 1 && miniVotes > fullVotes) return family.mini;
  }

  // Signal 2: ΔRes. do Dia vs observed price excursion (catches 5x mismatch even with zero mid-trade Res. Aberto)
  if (
    params.deltaRd != null &&
    Number.isFinite(params.deltaRd) &&
    Math.abs(params.deltaRd) >= family.vpFull * params.maxQtd * family.tick * 0.8 &&
    refPrice != null &&
    refPrice > 0 &&
    priceTimeline.length > 0
  ) {
    const absRd = Math.abs(params.deltaRd);
    const ptsIfMini = absRd / (params.maxQtd * family.vpMini);
    const ptsIfFull = absRd / (params.maxQtd * family.vpFull);

    let maxMove = 0;
    for (const u of priceTimeline) {
      const mv = Math.abs(u.value - refPrice);
      if (mv > maxMove) maxMove = mv;
    }
    const lastMove = Math.abs(priceTimeline[priceTimeline.length - 1].value - refPrice);

    // If mini implies far more points than the market EVER moved during the trade, while full fits inside real price range
    if (maxMove >= family.tick && ptsIfMini > maxMove * 1.45 && ptsIfFull <= maxMove * 1.25) {
      return family.full;
    }
    if (
      lastMove >= family.tick &&
      Math.abs(ptsIfFull - lastMove) <= Math.max(family.tick * 3, lastMove * 0.3) &&
      Math.abs(ptsIfMini - lastMove) > Math.max(family.tick * 6, lastMove * 0.8)
    ) {
      return family.full;
    }
    if (
      lastMove >= family.tick &&
      Math.abs(ptsIfMini - lastMove) <= Math.max(family.tick * 3, lastMove * 0.3) &&
      Math.abs(ptsIfFull - lastMove) > Math.max(family.tick * 4, lastMove * 0.5)
    ) {
      return family.mini;
    }
  }

  // Signal 3: Only the full-contract RTD stream has live ticks for this window (e.g. DOLFUT_G_0 Replay)
  if ((rtdFull?.samples.length ?? 0) >= 2 && (rtdMini?.samples.length ?? 0) === 0) {
    return family.full;
  }

  return base;
}

/**
 * Deterministically reconstructs an exact Operation draft offline from a sealed 90 Hz lossless trade bundle.
 * Runs when the trader is flat so 0% OCR CPU touches live Profit Pro execution, while preserving every tick.
 */
export function reconstructTradeFromBundle(input: DecodedTradeBundleInput): ReconstructedTradeResult {
  const {
    startedMs,
    closedMs,
    ativo,
    workspace,
    mode,
    activeOpKey,
    activeOperacional,
    priorFeeCt,
    extraTranscript,
  } = input;

  const safeClosedMs = Math.max(startedMs + 100, closedMs);
  let resolvedAtivo = ativo;
  let ativoBase = (input.ativoBase || resolveBaseTicker(workspace, ativo) || ativo || 'WDO').toUpperCase();
  const wsTickers = (workspace.ativos ?? []).map((a) => a.ticker);
  const priceProbe =
    input.medioSamples.find((s) => Number.isFinite(s.value) && s.value > 0) ??
    input.ultimoSamples.find((s) => Number.isFinite(s.value) && s.value > 0);
  if (priceProbe && !isPlausiblePrice(priceProbe.value, ativoBase)) {
    const matched = resolveMatchedAssetForPrice(priceProbe.value, ativoBase, wsTickers);
    if (matched && matched !== ativoBase) {
      ativoBase = matched;
      resolvedAtivo = `${matched}FUT`;
    }
  }

  const rdBefore = computeRobustMedian(input.rdBeforeValues);
  const rdAfter = computeRobustMedian(input.rdAfterValues);

  const medioClean = filterPlausibleMedioSamples(input.medioSamples, ativoBase, workspace);
  const side = resolveTrueBundleSide({
    fallbackSide: input.side,
    qtdSamples: input.qtdSamples,
    medioSamples: medioClean,
    ultimoSamples: input.ultimoSamples,
    resAbertoSamples: input.resAbertoSamples,
  });
  const qtdClean = filterPlausibleQtdSamples(input.qtdSamples, side);

  const refPrice = medioClean[0]?.value ?? null;
  const maxQtd = qtdClean.reduce((acc, s) => Math.max(acc, s.qty), 1);
  const deltaRd = rdBefore != null && rdAfter != null ? rdAfter - rdBefore : null;
  const preferReplay = input.preferReplay ?? mode === 'TREINO';

  // Auto-disambiguate Mini vs Full contract (WDO vs DOL, WIN vs IND) BEFORE matching RTD & filtering money!
  const inferredBase = inferMiniVsFullAsset({
    ativoBase,
    maxQtd,
    qtdSamples: qtdClean,
    medioSamples: medioClean,
    ultimoSamples: input.ultimoSamples,
    resAbertoSamples: input.resAbertoSamples,
    deltaRd,
    rtdTicksBySym: input.rtdTicksBySym,
    rtdEntrySnapshot: input.rtdEntrySnapshot,
    preferReplay,
    startedMs,
    closedMs: safeClosedMs,
    workspace,
  });
  if (inferredBase && inferredBase !== ativoBase) {
    ativoBase = inferredBase;
    resolvedAtivo = `${inferredBase}FUT`;
  }

  const matchedRtd = extractMatchedRtdUltimoSamples({
    rtdTicksBySym: input.rtdTicksBySym,
    rtdEntrySnapshot: input.rtdEntrySnapshot,
    ativoBase,
    preferReplay,
    startedMs,
    closedMs: safeClosedMs,
    refPrice,
  });

  // Prefer exact in-process RTD ticks for ultimo (zero OCR error, <0.5ms latency); fall back to OCR stream
  const sortedUltimo = (matchedRtd ? matchedRtd.samples : [...input.ultimoSamples])
    .filter((s) => Number.isFinite(s.value) && s.value > 0)
    .sort((a, b) => a.tsMs - b.tsMs);
  const ultimoClean = filterPlausibleHighFreqPriceItems({
    samples: sortedUltimo,
    ativoBase,
    refPrice,
    workspace,
  });

  const sortedRa = [...input.resAbertoSamples]
    .filter((s) => Number.isFinite(s.value))
    .sort((a, b) => a.tsMs - b.tsMs);
  const raBaseClean = filterPlausibleHighFreqMoneyItems({
    samples: sortedRa,
    maxContratos: maxQtd,
    ativoBase,
    workspace,
    refMoney: deltaRd,
  });

  const vp = getValorPonto(workspace, ativoBase);
  const tickSize = getTickSize(workspace, ativoBase) ?? 0.5;
  const sideSign = side === 'COMPRA' ? 1 : -1;
  const rtdSnap = matchedRtd ? input.rtdEntrySnapshot?.[matchedRtd.symbol] ?? null : null;
  const rtdBidAskMid =
    rtdSnap &&
    typeof rtdSnap.ocp === 'number' &&
    typeof rtdSnap.ovd === 'number' &&
    Number.isFinite(rtdSnap.ocp) &&
    Number.isFinite(rtdSnap.ovd) &&
    rtdSnap.ocp > 0 &&
    rtdSnap.ovd > 0 &&
    rtdSnap.ovd >= rtdSnap.ocp
      ? roundHalfUp((rtdSnap.ocp + rtdSnap.ovd) / 2, 4)
      : null;

  const findNearest = <T extends { tsMs: number }>(arr: T[], ts: number, maxDt: number): T | null => {
    let best: T | null = null;
    let bestDt = maxDt + 1;
    for (let k = 0; k < arr.length; k++) {
      const dt = Math.abs(arr[k].tsMs - ts);
      if (dt < bestDt) {
        bestDt = dt;
        best = arr[k];
      }
    }
    return best;
  };
  const findLastAtOrBefore = <T extends { tsMs: number }>(arr: T[], ts: number): T | null => {
    let out: T | null = null;
    for (let k = 0; k < arr.length; k++) {
      if (arr[k].tsMs <= ts + 150) out = arr[k];
      else break;
    }
    return out;
  };

  // Cross-validate Res. Aberto against RTD ULT / Ultimo + Medio + Qtd (before any partial shifts Break-Even Médio)
  let raOutliersDropped = Math.max(0, sortedRa.length - raBaseClean.length);
  let firstPartialTs = Infinity;
  for (let i = 1; i < qtdClean.length; i++) {
    if (qtdClean[i].qty < qtdClean[i - 1].qty) {
      firstPartialTs = qtdClean[i].tsMs;
      break;
    }
  }
  const raClean =
    vp != null && vp > 0 && ultimoClean.length > 0 && medioClean.length > 0
      ? raBaseClean.filter((ra) => {
          if (ra.tsMs >= firstPartialTs) return true;
          const u = findNearest(ultimoClean, ra.tsMs, 900);
          const m = findLastAtOrBefore(medioClean, ra.tsMs) ?? medioClean[0];
          const q = findLastAtOrBefore(qtdClean, ra.tsMs)?.qty ?? maxQtd;
          if (!u || !m || q <= 0) return true;
          const expectedGross = sideSign * (u.value - m.value) * q * vp;
          const tol = Math.max(Math.abs(expectedGross) * 0.45, q * vp * tickSize * 6, 60);
          if (Math.abs(ra.value - expectedGross) > tol) {
            raOutliersDropped += 1;
            return false;
          }
          return true;
        })
      : raBaseClean;

  // Cross-validate OCR Qtd against implied contracts = |Res. Aberto| / (|Ultimo - Medio| * vp)
  // Also catches fake partial drops (e.g. 2 -> 1 -> 2 when Médio did not shift and RA matches 2 ctrs!)
  let qtdCorrected = 0;
  const qtdValidated: DecodedQtdPoint[] = qtdClean.map((q) => ({ ...q }));
  if (vp != null && vp > 0 && ultimoClean.length > 0 && medioClean.length > 0 && raClean.length > 0) {
    for (let i = 0; i < qtdValidated.length; i++) {
      const q = qtdValidated[i];
      const ra = findNearest(raClean, q.tsMs, 750);
      const u = findNearest(ultimoClean, q.tsMs, 750);
      const m = findLastAtOrBefore(medioClean, q.tsMs) ?? medioClean[0];
      if (!ra || !u || !m) continue;
      if (q.tsMs >= firstPartialTs && i > 0 && q.qty < qtdValidated[i - 1].qty) {
        const prevM = findLastAtOrBefore(medioClean, qtdValidated[i - 1].tsMs)?.value ?? m.value;
        if (Math.abs(m.value - prevM) > tickSize * 0.5) break;
      } else if (q.tsMs >= firstPartialTs) {
        break;
      }
      const signedPts = sideSign * (u.value - m.value);
      if (Math.abs(signedPts) < Math.max(tickSize * 2, 1)) continue;
      const impliedGross = signedPts * vp;
      if (Math.abs(impliedGross) < 1) continue;
      const impliedQty = Math.round(ra.value / impliedGross);
      if (impliedQty < 1 || impliedQty > 500 || impliedQty === q.qty) continue;
      const residual = Math.abs(ra.value - impliedQty * impliedGross);
      const curErr = Math.abs(ra.value - q.qty * impliedGross);
      const okFit = residual <= Math.max(impliedQty * vp * tickSize * 2, impliedQty * 12);
      if (okFit && curErr >= Math.max(vp * tickSize * 4, Math.abs(ra.value) * 0.35)) {
        qtdValidated[i] = { ...q, qty: impliedQty };
        qtdCorrected += 1;
      }
    }
  }

  // Anchor entry price across ALL masks + RTD (Médio -> timely RTD ULT -> RTD OCP/OVD mid -> any RTD/OCR ULT)
  let entryPriceSource: BundleCrossCheckSummary['entryPriceSource'] = 'UNKNOWN';
  let anchoredEntryPrice: number | null = null;
  const firstUltimoTimely = ultimoClean.length > 0 && ultimoClean[0].tsMs <= startedMs + 1000;
  if (medioClean.length > 0) {
    anchoredEntryPrice = medioClean[0].value;
    entryPriceSource = 'BOLETA_MEDIO';
  } else if (matchedRtd && firstUltimoTimely) {
    anchoredEntryPrice = ultimoClean[0].value;
    entryPriceSource = 'RTD_ULT';
  } else if (rtdBidAskMid != null) {
    anchoredEntryPrice = rtdBidAskMid;
    entryPriceSource = 'RTD_BID_ASK';
  } else if (ultimoClean.length > 0) {
    anchoredEntryPrice = ultimoClean[0].value;
    entryPriceSource = matchedRtd ? 'RTD_ULT' : 'OCR_ULT';
  }

  // Reconstruct explicit entry, scale-in (ADD), and PARTIAL legs by crossing Qtd + Médio + RTD ULT
  const entryLegs: DecodedTradeLeg[] = [];
  const initQty = qtdValidated[0]?.qty ?? 1;
  entryLegs.push({
    type: 'ENTRY',
    tsMs: qtdValidated[0]?.tsMs ?? startedMs,
    qtyDelta: initQty,
    qtyAfter: initQty,
    price: anchoredEntryPrice,
    source:
      entryPriceSource === 'UNKNOWN' ? (matchedRtd ? 'RTD_ULT' : 'OCR_ULT') : entryPriceSource,
  });

  let legPrevQty = initQty;
  let legPrevMedio = medioClean[0]?.value ?? anchoredEntryPrice;
  for (let i = 1; i < qtdValidated.length; i++) {
    const cur = qtdValidated[i];
    if (cur.qty === legPrevQty) continue;
    const delta = cur.qty - legPrevQty;
    const nearestU = findNearest(ultimoClean, cur.tsMs, 900)?.value ?? null;
    const nextMedioObj = medioClean.find((m) => m.tsMs >= cur.tsMs - 50 && m.tsMs <= cur.tsMs + 500) ?? null;
    if (delta > 0) {
      let addPrice: number | null = null;
      let legSrc: DecodedTradeLeg['source'] = matchedRtd ? 'RTD_ULT' : 'OCR_ULT';
      if (legPrevMedio != null && nextMedioObj != null && Math.abs(nextMedioObj.value - legPrevMedio) > 1e-4) {
        const rawAdd = (nextMedioObj.value * cur.qty - legPrevMedio * legPrevQty) / delta;
        const grid = tickSize / delta;
        const snapped = grid > 0 ? Math.round(rawAdd / grid) * grid : roundHalfUp(rawAdd, 4);
        const tol = Math.max(tickSize * 6, 4);
        if (snapped > 0 && (nearestU == null || Math.abs(snapped - nearestU) <= tol)) {
          addPrice = Number(snapped.toFixed(4));
          legSrc = 'BOLETA_MEDIO';
        }
      }
      if (addPrice == null) {
        addPrice = nearestU ?? nextMedioObj?.value ?? legPrevMedio;
        legSrc = nearestU != null ? (matchedRtd ? 'RTD_ULT' : 'OCR_ULT') : 'BOLETA_MEDIO';
      }
      entryLegs.push({
        type: 'ADD',
        tsMs: cur.tsMs,
        qtyDelta: delta,
        qtyAfter: cur.qty,
        price: addPrice != null ? roundHalfUp(addPrice, 2) : null,
        source: legSrc,
      });
    } else {
      entryLegs.push({
        type: 'PARTIAL',
        tsMs: cur.tsMs,
        qtyDelta: delta,
        qtyAfter: cur.qty,
        price: nearestU != null ? roundHalfUp(nearestU, 2) : null,
        source: matchedRtd ? 'RTD_ULT' : 'OCR_ULT',
      });
    }
    legPrevQty = cur.qty;
    if (nextMedioObj) legPrevMedio = nextMedioObj.value;
  }

  // Build ordered timeline of distinct event timestamps within [startedMs .. safeClosedMs]
  const tsSet = new Set<number>([startedMs]);
  for (const s of qtdValidated) tsSet.add(Math.max(startedMs, Math.min(safeClosedMs - 1, s.tsMs)));
  for (const s of medioClean) tsSet.add(Math.max(startedMs, Math.min(safeClosedMs - 1, s.tsMs)));
  for (const s of ultimoClean) tsSet.add(Math.max(startedMs, Math.min(safeClosedMs - 1, s.tsMs)));
  for (const s of raClean) tsSet.add(Math.max(startedMs, Math.min(safeClosedMs - 1, s.tsMs)));
  const timeline = Array.from(tsSet).sort((a, b) => a - b);

  // Advance cursors monotonically through each cleaned stream
  let qIdx = 0;
  let mIdx = 0;
  let uIdx = 0;
  let rIdx = 0;

  let curQtd: number | null = qtdValidated[0]?.qty ?? 1;
  let curMedio: number | null = medioClean[0]?.value ?? anchoredEntryPrice;
  let curUltimo: number | null = ultimoClean[0]?.value ?? anchoredEntryPrice;
  let curRa: number | null = raClean[0]?.value ?? null;

  const hasExplicitSide = qtdValidated.some((s) => s.side === side);
  let state = emptyTrackedTrade();

  for (let i = 0; i < timeline.length; i++) {
    const ts = timeline[i];
    const nextTs = i + 1 < timeline.length ? timeline[i + 1] : safeClosedMs;

    while (qIdx < qtdValidated.length && qtdValidated[qIdx].tsMs <= ts) {
      curQtd = qtdValidated[qIdx].qty;
      qIdx += 1;
    }
    while (mIdx < medioClean.length && medioClean[mIdx].tsMs <= ts) {
      curMedio = medioClean[mIdx].value;
      mIdx += 1;
    }
    let winMinP: number | null = null;
    let winMaxP: number | null = null;
    while (uIdx < ultimoClean.length && ultimoClean[uIdx].tsMs <= ts) {
      curUltimo = ultimoClean[uIdx].value;
      if (winMinP == null || curUltimo < winMinP) winMinP = curUltimo;
      if (winMaxP == null || curUltimo > winMaxP) winMaxP = curUltimo;
      uIdx += 1;
    }
    // Peek RTD ULT ticks occurring before next timeline step so sub-second wicks always feed MEP/MEN
    if (matchedRtd) {
      for (let pk = uIdx; pk < ultimoClean.length && ultimoClean[pk].tsMs < nextTs; pk++) {
        const pv = ultimoClean[pk].value;
        if (winMinP == null || pv < winMinP) winMinP = pv;
        if (winMaxP == null || pv > winMaxP) winMaxP = pv;
      }
    }
    while (rIdx < raClean.length && raClean[rIdx].tsMs <= ts) {
      curRa = raClean[rIdx].value;
      rIdx += 1;
    }

    // Estimate per-contract fee when direct LAST + Médio + Res. Aberto are all present on same tick
    let openFeeSample: number | null = null;
    if (
      curUltimo != null &&
      curMedio != null &&
      curRa != null &&
      curQtd != null &&
      curQtd > 0 &&
      vp != null &&
      vp > 0
    ) {
      const signedPts = side === 'COMPRA' ? curUltimo - curMedio : curMedio - curUltimo;
      const expectedGross = signedPts * curQtd * vp;
      const diff = expectedGross - curRa;
      if (diff >= 0 && diff <= curQtd * 25) {
        openFeeSample = roundHalfUp(diff / curQtd, 2);
      }
    }

    const snap: ScreenSnapshot = {
      em_posicao: true,
      ativo: resolvedAtivo,
      ativo_base: ativoBase,
      lado: side,
      lado_explicito: hasExplicitSide,
      contratos: curQtd,
      preco_medio: curMedio,
      preco_atual: curUltimo ?? curMedio,
      preco_atual_direto: curUltimo != null,
      preco_min_janela: winMinP,
      preco_max_janela: winMaxP,
      pontos_abertos:
        curUltimo != null && curMedio != null
          ? roundHalfUp(side === 'COMPRA' ? curUltimo - curMedio : curMedio - curUltimo, 2)
          : null,
      resultado_aberto: curRa,
      observacao_ia: matchedRtd
        ? `Máscaras + RTD (${matchedRtd.symbol})`
        : 'Captura Lossless 90 Hz (offline)',
      confianca: 'ALTA',
      source: 'OCR_LOCAL',
      open_fee_sample: openFeeSample,
      res_dia_antes: i === 0 ? rdBefore : undefined,
      rd_antes_fonte: i === 0 && rdBefore != null ? 'PRE_BUNDLE_GDI' : undefined,
      read_at: new Date(ts).toISOString(),
    };

    const step = applyScreenSnapshot(state, snap, {
      nowMs: ts,
      nowIso: new Date(ts).toISOString(),
      workspace,
      mode,
      activeOpKey,
      activeOperacional,
      closeDebounceNeeded: 1,
      priorFeeCt,
    });
    state = step.nextState;
  }

  // Finalize trade at exact closedMs with isolated post-close Res. do Dia
  const closeSnap: ScreenSnapshot = {
    em_posicao: false,
    ativo: resolvedAtivo,
    ativo_base: ativoBase,
    lado: null,
    contratos: 0,
    preco_medio: null,
    preco_atual: curUltimo ?? curMedio,
    preco_atual_direto: curUltimo != null,
    pontos_abertos: 0,
    resultado_aberto: 0,
    observacao_ia: 'Encerramento confirmado via Captura Lossless',
    confianca: 'ALTA',
    source: 'OCR_LOCAL',
    res_dia_depois: rdAfter,
    read_at: new Date(safeClosedMs).toISOString(),
  };

  const finalStep = applyScreenSnapshot(state, closeSnap, {
    nowMs: safeClosedMs,
    nowIso: new Date(safeClosedMs).toISOString(),
    workspace,
    mode,
    activeOpKey,
    activeOperacional,
    closeDebounceNeeded: 1,
    priorFeeCt,
  });

  let draft = finalStep.closedDraft;
  if (draft) {
    // Append compact audit summary of scale-in / partial legs (crossed between Médio + RTD ULT)
    if (entryLegs.length > 1) {
      const legSummary = entryLegs
        .map((l) => {
          const px = l.price != null ? `@ ${l.price}` : '@ —';
          if (l.type === 'ENTRY') return `E:${l.qtyDelta}${px}`;
          if (l.type === 'ADD') return `+${l.qtyDelta}${px}`;
          return `P:${l.qtyDelta}${px}`;
        })
        .join(' → ');
      const mergedNota = `${draft.nota ? `${draft.nota} | ` : ''}Pernas: ${legSummary}`.slice(0, 4000);
      draft = { ...draft, nota: mergedNota };
    }
    if (extraTranscript && extraTranscript.length > 0) {
      draft = {
        ...draft,
        live_transcript: [...(draft.live_transcript ?? []), ...extraTranscript].slice(-120),
      };
    }
  }

  return {
    draft,
    rdBefore,
    rdAfter,
    usedSamples: {
      qtd: qtdValidated.length,
      medio: medioClean.length,
      resAberto: raClean.length,
      ultimo: ultimoClean.length,
      rtdTicks: matchedRtd ? matchedRtd.samples.length : 0,
    },
    crossCheck: {
      rtdSymbol: matchedRtd?.symbol ?? null,
      qtdCorrected,
      raOutliersDropped,
      entryPriceSource,
      entryLegs,
    },
  };
}
