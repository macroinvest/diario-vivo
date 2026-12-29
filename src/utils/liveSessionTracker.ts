import type { Operacional, Operation, SessionMode, TranscriptLine, Workspace } from '../types/diario.ts';
import {
  applyCostRule,
  enforceMepMenInvariant,
  getTickSize,
  getValorPonto,
  makeSafeId,
  resolveBaseTicker,
  roundHalfUp,
} from './tradingMath.ts';
import { evaluateExitHesitation, getTickMoney, resolveTradeFinancials } from './profitFinancials.ts';
import { normalizeShortPostTradePrompt, shortenLiveQuestion } from './postTradeWorkflow.ts';

export interface ScreenSnapshot {
  em_posicao: boolean;
  ativo: string | null;
  ativo_base?: string | null;
  lado: 'COMPRA' | 'VENDA' | null;
  /** True when lado came from explicit OCR text ("C"/"V") or AI Vision; false when inferred solely from P&L pill color. */
  lado_explicito?: boolean;
  contratos: number | null;
  preco_medio: number | null;
  preco_atual: number | null;
  /** True when preco_atual came from a directly OCR'd LAST trade price (not Bid/Ask spread). */
  preco_atual_direto?: boolean;
  /** True when preco_atual fell back to raw Bid/Ask book spread (Ask on VENDA / Bid on COMPRA) rather than an executed print. */
  preco_atual_book_fallback?: boolean;
  /** Optional tick-level min/max observed in the RTD / High-Freq window (captures fast 10-200ms wicks). */
  preco_min_janela?: number | null;
  preco_max_janela?: number | null;
  /** Optional high-frequency Res. Aberto (R$) min/max observed between main OCR cycles. */
  res_aberto_min_janela?: number | null;
  res_aberto_max_janela?: number | null;
  pontos_abertos: number | null;
  resultado_aberto: number | null;
  observacao_ia: string;
  confianca: 'ALTA' | 'MEDIA' | 'BAIXA';
  screens_read?: number;
  read_at?: string;
  /** Optional local OCR telemetry metadata */
  source?: 'IA_VISION' | 'OCR_LOCAL';
  open_fee_sample?: number | null;
  res_dia_depois?: number | null;
  res_dia_antes?: number | null;
  rd_antes_fonte?: string | null;
}

export interface TrackedTradeState {
  inPosition: boolean;
  startedAt: string | null;
  startedMs: number | null;
  ativo: string | null;
  ativoBase: string | null;
  lado: 'COMPRA' | 'VENDA' | null;
  initialContratos: number | null;
  maxContratos: number | null;
  currentContratos: number | null;
  qtdTotalGirada: number;
  hadPartial: boolean;
  precoEntrada: number | null;
  entryPriceRaw: number | null;
  totalEntryQty: number;
  totalEntryWeightedSum: number;
  boletaMedioHist: Array<{ ms: number; qty: number; medio: number }>;
  lastPrecoAtual: number | null;
  lastPontos: number | null;
  lastResultadoAberto: number | null;
  mep: number | null;
  men: number | null;
  minPriceSeen: number | null;
  maxPriceSeen: number | null;
  maxGainRs: number | null;
  minLossRs: number | null;
  elapsedSec: number;
  closeDebounceCount: number;
  timeExceededNotified: boolean;
  adicaoDetected: boolean;
  operacionalKey: string | null;
  transcript: TranscriptLine[];
  lastReadAt: string | null;
  lastConfianca: 'ALTA' | 'MEDIA' | 'BAIXA' | null;
  lastObservacao: string;
  readsCount: number;
  resDiaAntes: number | null;
  resDiaDepois: number | null;
  rdAntesFonte: string | null;
  openFeeSamples: number[];
  pendingHesitMs: number | null;
  pendingHesitText: string;
}

export type NewOperationDraft = Omit<Operation, 'ownerId' | 'createdAt' | 'updatedAt'>;

export interface LiveStepResult {
  nextState: TrackedTradeState;
  opened: boolean;
  closedDraft: NewOperationDraft | null;
  events: TranscriptLine[];
}

export const CLOSE_DEBOUNCE_READS = 2;

export function emptyTrackedTrade(): TrackedTradeState {
  return {
    inPosition: false,
    startedAt: null,
    startedMs: null,
    ativo: null,
    ativoBase: null,
    lado: null,
    initialContratos: null,
    maxContratos: null,
    currentContratos: null,
    qtdTotalGirada: 0,
    hadPartial: false,
    precoEntrada: null,
    entryPriceRaw: null,
    totalEntryQty: 0,
    totalEntryWeightedSum: 0,
    boletaMedioHist: [],
    lastPrecoAtual: null,
    lastPontos: null,
    lastResultadoAberto: null,
    mep: null,
    men: null,
    minPriceSeen: null,
    maxPriceSeen: null,
    maxGainRs: null,
    minLossRs: null,
    elapsedSec: 0,
    closeDebounceCount: 0,
    timeExceededNotified: false,
    adicaoDetected: false,
    operacionalKey: null,
    transcript: [],
    lastReadAt: null,
    lastConfianca: null,
    lastObservacao: '',
    readsCount: 0,
    resDiaAntes: null,
    resDiaDepois: null,
    rdAntesFonte: null,
    openFeeSamples: [],
    pendingHesitMs: null,
    pendingHesitText: '',
  };
}

function formatClock(nowMs: number): string {
  const d = new Date(nowMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function appendTranscript(list: TranscriptLine[], line: TranscriptLine): TranscriptLine[] {
  const next = [...list, line];
  return next.length > 100 ? next.slice(next.length - 100) : next;
}

function updateMep(prev: number | null, pts: number | null): number | null {
  if (pts == null || !Number.isFinite(pts)) return prev;
  const candidate = Math.max(0, pts);
  if (prev == null) return roundHalfUp(candidate, 2);
  return roundHalfUp(Math.max(prev, candidate), 2);
}

function updateMen(prev: number | null, pts: number | null): number | null {
  if (pts == null || !Number.isFinite(pts)) return prev;
  const candidate = Math.min(0, pts);
  if (prev == null) return roundHalfUp(candidate, 2);
  return roundHalfUp(Math.min(prev, candidate), 2);
}

function medianNum(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Unwraps Profit Pro's embedded 1-side open fee from Res. Aberto (e.g. 47.73 -> 50.00 on WDO
 * when 1 contract remains open with R$ 50/11 round-turn fee), snapped strictly to tick money.
 * Values already on the tick-money grid are returned untouched.
 */
function unwrapOpenResultGross(
  rawRs: number | null,
  openCtrs: number | null,
  ativoBase: string | null,
  workspace: Partial<Workspace>,
  openFeeSamples: number[],
  priorFeeCt?: number | null,
  allowDefaultFees = false,
  allowHalfTick = false
): number | null {
  if (rawRs == null || !Number.isFinite(rawRs)) return null;
  const rounded = roundHalfUp(rawRs, 2);
  if (!ativoBase) return rounded;
  const tickM = getTickMoney(workspace, ativoBase);
  if (!tickM || tickM <= 0) return rounded;
  const grid = allowHalfTick ? tickM / 2 : tickM;

  const snap0 = Math.round(rounded / grid) * grid;
  if (Math.abs(rounded - snap0) <= 0.04) {
    return roundHalfUp(snap0, 2);
  }

  const ctrs = Math.max(1, Math.floor(Number(openCtrs) || 1));
  const candidates: number[] = [];
  const manualFee = Number(workspace.profit_taxa_sim_ct ?? 0) || 0;
  if (manualFee > 0) candidates.push(manualFee);
  if (openFeeSamples.length > 0) candidates.push(medianNum(openFeeSamples));
  if (priorFeeCt != null && Number.isFinite(priorFeeCt) && priorFeeCt > 0) {
    candidates.push(priorFeeCt);
  }
  if (allowDefaultFees) {
    const base = ativoBase.toUpperCase();
    const defaults = base === 'WDO' || base === 'DOL' ? [50 / 11, 2.5, 25 / 11] : [0.5, 0.54, 0.25];
    candidates.push(...defaults);
  }

  for (const feeRt of candidates) {
    if (!Number.isFinite(feeRt) || feeRt <= 0) continue;
    const gRaw = rounded + ctrs * 0.5 * feeRt;
    const gSnap = Math.round(gRaw / grid) * grid;
    if (gSnap >= rounded - 0.04 && Math.abs(gRaw - gSnap) <= Math.max(0.14, 0.04 * ctrs)) {
      return roundHalfUp(gSnap, 2);
    }
  }
  return rounded;
}

/**
 * Profit Pro exact MEP / MEN formula:
 *   MEP = Ganho Max (R$) / (max_contratos_simultaneos * valor_ponto)
 *   MEN = Perda Max (R$) / (max_contratos_simultaneos * valor_ponto)
 */
function computeProfitMepMen(
  maxGainRs: number | null,
  minLossRs: number | null,
  maxContratos: number | null,
  valorPonto: number | null
): { mep: number | null; men: number | null } | null {
  if (valorPonto == null || valorPonto <= 0 || maxContratos == null || maxContratos <= 0) {
    return null;
  }
  if (maxGainRs == null && minLossRs == null) return null;
  const denom = maxContratos * valorPonto;
  return {
    mep: roundHalfUp(Math.max(0, maxGainRs ?? 0) / denom, 2),
    men: roundHalfUp(Math.min(0, minLossRs ?? 0) / denom, 2),
  };
}

/**
 * Estimates instantaneous total gross P&L (R$) from a directly OCR'd LAST trade price
 * using Profit Pro's Break-Even boleta Médio identity:
 *   Gross_Rs(P) = sideSign * (P - boletaMedio) * openCtrs * vp
 * Bounded tightly against the frame's Res. Aberto (<= 2.5 ticks) so fast LAST wicks
 * between Res. Aberto repaints update financial MEP/MEN without FIFO/stale-Médio drift.
 */
function computeDirectLastGrossRs(params: {
  directLastFlag?: boolean;
  precoAtual: number | null;
  boletaMedio: number | null;
  openCtrs: number | null;
  lado: 'COMPRA' | 'VENDA' | null;
  ativoBase: string | null;
  workspace: Partial<Workspace>;
  refGrossRs: number | null;
}): number | null {
  const { directLastFlag, precoAtual, boletaMedio, openCtrs, lado, ativoBase, workspace, refGrossRs } = params;
  if (!directLastFlag || !lado || !ativoBase) return null;
  if (precoAtual == null || !Number.isFinite(precoAtual) || precoAtual <= 0) return null;
  if (boletaMedio == null || !Number.isFinite(boletaMedio) || boletaMedio <= 0) return null;
  if (openCtrs == null || openCtrs <= 0) return null;
  const vp = getValorPonto(workspace, ativoBase);
  const tickM = getTickMoney(workspace, ativoBase);
  if (!vp || vp <= 0 || !tickM || tickM <= 0) return null;
  const sideSign = lado === 'COMPRA' ? 1 : -1;
  const raw = sideSign * (precoAtual - boletaMedio) * openCtrs * vp;
  if (!Number.isFinite(raw)) return null;
  const grid = tickM / 2;
  const snapped = roundHalfUp(Math.round(raw / grid) * grid, 2);
  if (refGrossRs != null && Number.isFinite(refGrossRs)) {
    const maxDelta = Math.max(tickM * 3, tickM * openCtrs * 2.5);
    if (Math.abs(snapped - refGrossRs) > maxDelta) return null;
  }
  return snapped;
}

/**
 * Tracks sanity-guarded min/max market price observed during the trade so
 * MEP/MEN can always be computed against the true blended average entry price
 * (entryPriceRaw), matching Profit Pro exactly across both scale-ins and partials.
 */
function updatePriceBounds(
  prevMin: number | null,
  prevMax: number | null,
  refEntryPrice: number | null | undefined,
  candidatePrice: number | null | undefined,
  options?: {
    prevLastPrice?: number | null;
    maxStepJump?: number | null;
    isDirect?: boolean;
  }
): { minPriceSeen: number | null; maxPriceSeen: number | null } {
  if (candidatePrice == null || !Number.isFinite(candidatePrice) || candidatePrice <= 0) {
    return { minPriceSeen: prevMin, maxPriceSeen: prevMax };
  }
  if (refEntryPrice != null && Number.isFinite(refEntryPrice) && refEntryPrice > 0) {
    const maxReasonable = Math.max(25, Math.abs(refEntryPrice) * 0.025);
    if (Math.abs(candidatePrice - refEntryPrice) > maxReasonable) {
      return { minPriceSeen: prevMin, maxPriceSeen: prevMax };
    }
  }
  // Reject isolated non-direct single-frame OCR/boleta-desync spikes (e.g. post-partial break-even Médio shift)
  if (
    !options?.isDirect &&
    options?.prevLastPrice != null &&
    Number.isFinite(options.prevLastPrice) &&
    options.prevLastPrice > 0 &&
    options?.maxStepJump != null &&
    options.maxStepJump > 0
  ) {
    if (Math.abs(candidatePrice - options.prevLastPrice) > options.maxStepJump) {
      return { minPriceSeen: prevMin, maxPriceSeen: prevMax };
    }
  }
  return {
    minPriceSeen: prevMin == null ? candidatePrice : Math.min(prevMin, candidatePrice),
    maxPriceSeen: prevMax == null ? candidatePrice : Math.max(prevMax, candidatePrice),
  };
}

function computeExcursionsFromPriceBounds(
  lado: 'COMPRA' | 'VENDA' | null | undefined,
  entryPriceRaw: number | null | undefined,
  minPriceSeen: number | null,
  maxPriceSeen: number | null
): { mep: number | null; men: number | null } {
  if (!lado || entryPriceRaw == null || !Number.isFinite(entryPriceRaw) || entryPriceRaw <= 0) {
    return { mep: null, men: null };
  }
  if (minPriceSeen == null && maxPriceSeen == null) {
    return { mep: null, men: null };
  }
  const hi = maxPriceSeen ?? entryPriceRaw;
  const lo = minPriceSeen ?? entryPriceRaw;
  if (lado === 'COMPRA') {
    return {
      mep: roundHalfUp(Math.max(0, hi - entryPriceRaw), 2),
      men: roundHalfUp(Math.min(0, lo - entryPriceRaw), 2),
    };
  }
  return {
    mep: roundHalfUp(Math.max(0, entryPriceRaw - lo), 2),
    men: roundHalfUp(Math.min(0, entryPriceRaw - hi), 2),
  };
}

function mergeMep(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return roundHalfUp(Math.max(a, b), 2);
}

function mergeMen(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return roundHalfUp(Math.min(a, b), 2);
}

function deriveOpenPoints(
  snap: ScreenSnapshot,
  workspace: Partial<Workspace>,
  ativoBase: string | null,
  qtd: number | null
): number | null {
  if (snap.pontos_abertos != null && Number.isFinite(snap.pontos_abertos)) {
    return roundHalfUp(snap.pontos_abertos, 2);
  }
  if (
    snap.lado &&
    snap.preco_medio != null &&
    snap.preco_atual != null &&
    Number.isFinite(snap.preco_medio) &&
    Number.isFinite(snap.preco_atual)
  ) {
    const raw = snap.lado === 'COMPRA' ? snap.preco_atual - snap.preco_medio : snap.preco_medio - snap.preco_atual;
    return roundHalfUp(raw, 2);
  }
  if (snap.resultado_aberto != null && Number.isFinite(snap.resultado_aberto) && ativoBase) {
    const vp = getValorPonto(workspace, ativoBase);
    const ctrs = qtd && qtd > 0 ? qtd : 1;
    if (vp != null && vp > 0) {
      return roundHalfUp(snap.resultado_aberto / (vp * ctrs), 2);
    }
  }
  return null;
}

function deriveOpenResultRs(
  snap: ScreenSnapshot,
  pts: number | null,
  workspace: Partial<Workspace>,
  ativoBase: string | null,
  qtd: number | null
): number | null {
  if (snap.resultado_aberto != null && Number.isFinite(snap.resultado_aberto)) {
    return roundHalfUp(snap.resultado_aberto, 2);
  }
  if (pts != null && Number.isFinite(pts) && ativoBase) {
    const vp = getValorPonto(workspace, ativoBase);
    const ctrs = qtd && qtd > 0 ? qtd : 1;
    if (vp != null && vp > 0) {
      return roundHalfUp(pts * vp * ctrs, 2);
    }
  }
  return null;
}

function freezePrePartialEntryPrice(
  hist: Array<{ ms: number; qty: number; medio: number }>,
  prevQty: number,
  nowMs: number,
  fallback: number | null
): number | null {
  const sameQtyPre = hist.filter((h) => h.qty === prevQty && h.ms <= nowMs - 400);
  if (sameQtyPre.length > 0) return sameQtyPre[sameQtyPre.length - 1].medio;
  // Fast scale-in -> partial within <1.8s (e.g. 4V -> 5V -> partial 4V in 1s):
  // never roll back to a smaller qty's stale Médio once prevQty's true Médio was captured.
  const sameQtyAny = hist.filter((h) => h.qty === prevQty);
  if (sameQtyAny.length > 0) return sameQtyAny[0].medio;
  const preAny = hist.filter((h) => h.ms <= nowMs - 1500);
  if (preAny.length > 0) return preAny[preAny.length - 1].medio;
  if (hist.length > 0) return hist[hist.length - 1].medio;
  return fallback;
}

/**
 * Recovers the exact execution price of a post-partial re-addition from Profit Pro's
 * boleta break-even Médio identity:
 *   M_new * q_new = M_prev * q_prev + added * P_add
 *   => P_add = (M_new * q_new - M_prev * q_prev) / added
 * Snapped to (tick / added) to cancel Profit's 2-decimal boleta rounding (e.g. 5160.67 * 3).
 * Falls back cleanly to observed market price when boleta Médio is unavailable or lagging.
 */
function inferPostPartialAddPrice(params: {
  prevMedio: number | null;
  newMedio: number | null;
  prevQty: number;
  newQty: number;
  observedPrice: number | null;
  refEntryPrice: number | null;
  tickSize: number | null;
}): number | null {
  const { prevMedio, newMedio, prevQty, newQty, observedPrice, refEntryPrice, tickSize } = params;
  const added = newQty - prevQty;
  if (added <= 0) return null;
  const tick = tickSize != null && tickSize > 0 ? tickSize : null;
  const sanePrice = (p: number | null | undefined): number | null => {
    if (p == null || !Number.isFinite(p) || p <= 0) return null;
    const ref = refEntryPrice ?? prevMedio ?? newMedio;
    if (ref != null && ref > 0) {
      const maxDev = Math.max(25, Math.abs(ref) * 0.025);
      if (Math.abs(p - ref) > maxDev) return null;
    }
    return p;
  };
  const cleanObserved = sanePrice(observedPrice);

  if (
    prevMedio != null &&
    newMedio != null &&
    Number.isFinite(prevMedio) &&
    Number.isFinite(newMedio) &&
    prevQty > 0
  ) {
    // If boleta Médio did not update at all on this OCR frame while live price is clearly elsewhere,
    // prefer the live observed fill price instead of reusing stale prevMedio.
    const medioUnchanged = Math.abs(newMedio - prevMedio) < 1e-4;
    if (medioUnchanged && cleanObserved != null && Math.abs(cleanObserved - prevMedio) >= (tick ?? 0.25)) {
      return cleanObserved;
    }
    const rawAdd = (newMedio * newQty - prevMedio * prevQty) / added;
    const grid = tick != null ? tick / added : null;
    const snapped = grid != null && grid > 0 ? Math.round(rawAdd / grid) * grid : roundHalfUp(rawAdd, 4);
    const cleanInferred = sanePrice(snapped);
    if (cleanInferred != null) {
      if (cleanObserved != null) {
        const tol = Math.max(tick != null ? tick * 8 : 4, Math.abs(cleanObserved) * 0.002);
        if (Math.abs(cleanInferred - cleanObserved) <= tol) {
          return Number(cleanInferred.toFixed(4));
        }
        return cleanObserved;
      }
      return Number(cleanInferred.toFixed(4));
    }
  }

  return cleanObserved;
}

function buildClosedDraft(
  state: TrackedTradeState,
  nowMs: number,
  nowIso: string,
  workspace: Partial<Workspace>,
  mode: SessionMode,
  activeOpKey: string | null,
  transcript: TranscriptLine[],
  origem = 'COCKPIT_IA',
  options?: { resDiaDepois?: number | null; priorFeeCt?: number | null }
): NewOperationDraft {
  const ativo = state.ativo || state.ativoBase || '';
  const ativoBase = state.ativoBase || (ativo ? resolveBaseTicker(workspace, ativo) : '');
  const qtd = Math.max(
    1,
    state.qtdTotalGirada > 0
      ? state.qtdTotalGirada
      : state.maxContratos ?? state.currentContratos ?? state.initialContratos ?? 1
  );

  const rdDepois = options?.resDiaDepois ?? state.resDiaDepois;
  const hasDeltaResDia = state.resDiaAntes != null && rdDepois != null;

  let resPontosFinal: number | null = state.lastPontos != null ? roundHalfUp(state.lastPontos, 2) : null;
  let grossFinal: number | null = state.lastResultadoAberto;
  let costsFinal = 0;
  let netFinal: number | null = null;
  let deltaResDia: number | null = null;
  let profitCustoDetectado: number | null = null;
  let feeDetectSource: string | null = null;

  const vp = ativoBase ? getValorPonto(workspace, ativoBase) : null;
  const allowDefaultFees = origem === 'OCR_LOCAL' || state.openFeeSamples.length > 0;
  const unwrappedLastRa = unwrapOpenResultGross(
    state.lastResultadoAberto,
    state.currentContratos ?? 1,
    ativoBase || null,
    workspace,
    state.openFeeSamples,
    options?.priorFeeCt ?? null,
    allowDefaultFees
  );

  let finalQtd = qtd;
  if (hasDeltaResDia) {
    deltaResDia = roundHalfUp(Number(rdDepois) - Number(state.resDiaAntes), 2);
    const fin = resolveTradeFinancials({
      deltaResDia,
      qtd,
      ativo: ativo || ativoBase || 'WDO',
      ws: workspace,
      sensorBruto: unwrappedLastRa,
      openFeeSamples: state.openFeeSamples,
      priorFeeCt: options?.priorFeeCt ?? null,
    });
    finalQtd = fin.qtd;
    resPontosFinal = fin.resPontos;
    grossFinal = fin.resBruto;
    costsFinal = fin.custos;
    netFinal = fin.resLiquido;
    profitCustoDetectado = fin.profitCustoDetectado;
    feeDetectSource = fin.feeDetectSource;
  } else {
    grossFinal = unwrappedLastRa;
    if (grossFinal == null && resPontosFinal != null && vp != null) {
      grossFinal = roundHalfUp(resPontosFinal * vp * qtd, 2);
    }
    if (grossFinal != null && vp != null && vp > 0) {
      // Profit Pro formula: Res. Pontos = Res. Operação (Bruto) / (qtd_total * valor_ponto)
      resPontosFinal = roundHalfUp(grossFinal / (qtd * vp), 2);
    }
    const costCalc = applyCostRule(ativo || ativoBase, qtd, grossFinal, 0, null, workspace, {
      assumeGrossIfEqual: true,
      respectWsMode: true,
    });
    grossFinal = costCalc.gross;
    costsFinal = costCalc.costs;
    netFinal = costCalc.net;
  }

  const finalMaxGainRs =
    grossFinal != null && Number.isFinite(grossFinal)
      ? roundHalfUp(Math.max(state.maxGainRs ?? 0, grossFinal), 2)
      : state.maxGainRs;
  const finalMinLossRs =
    grossFinal != null && Number.isFinite(grossFinal)
      ? roundHalfUp(Math.min(state.minLossRs ?? 0, grossFinal), 2)
      : state.minLossRs;
  const effMaxCtrs =
    !state.hadPartial && finalQtd > qtd
      ? Math.max(state.maxContratos ?? 1, finalQtd)
      : state.maxContratos ?? finalQtd;
  const profitExcursions =
    origem === 'OCR_LOCAL'
      ? computeProfitMepMen(finalMaxGainRs, finalMinLossRs, effMaxCtrs, vp)
      : null;
  const weightedEntry =
    state.totalEntryQty > 0 && state.totalEntryWeightedSum > 0
      ? state.totalEntryWeightedSum / state.totalEntryQty
      : state.entryPriceRaw ?? state.precoEntrada;

  // Recover exact final exit fill price:
  // Prefer Profit Pro's Break-Even boleta Médio identity directly when consistent with the last
  // open frame (eliminating 1-tick lag between LAST/Bid and Res. Aberto), falling back to the
  // differential P&L identity when boleta Médio is unavailable or in FIFO mode.
  let inferredFinalExitPrice: number | null = null;
  const lastOpenQty = state.currentContratos ?? 0;
  const tickClose = ativoBase ? getTickSize(workspace, ativoBase) : null;
  const sideSign = state.lado === 'COMPRA' ? 1 : state.lado === 'VENDA' ? -1 : 0;
  if (
    hasDeltaResDia &&
    grossFinal != null &&
    vp != null &&
    vp > 0 &&
    lastOpenQty > 0 &&
    sideSign !== 0
  ) {
    const lastBoletaMedio =
      state.boletaMedioHist.length > 0
        ? state.boletaMedioHist[state.boletaMedioHist.length - 1].medio
        : state.precoEntrada;
    const hasBoletaMedio = lastBoletaMedio != null && Number.isFinite(lastBoletaMedio);
    const hasLastPriceAndRa =
      state.lastPrecoAtual != null &&
      Number.isFinite(state.lastPrecoAtual) &&
      unwrappedLastRa != null &&
      Number.isFinite(unwrappedLastRa);
    let rawExit: number | null = null;
    if (hasBoletaMedio) {
      let boletaConsistent = true;
      if (hasLastPriceAndRa) {
        const boletaImpliedPrevPrice =
          (lastBoletaMedio as number) + sideSign * ((unwrappedLastRa as number) / (lastOpenQty * vp));
        const maxDiff = Math.max(tickClose != null && tickClose > 0 ? tickClose * 2 : 1, 1);
        boletaConsistent = Math.abs(boletaImpliedPrevPrice - (state.lastPrecoAtual as number)) <= maxDiff;
      }
      if (boletaConsistent) {
        rawExit = (lastBoletaMedio as number) + sideSign * (grossFinal / (lastOpenQty * vp));
      }
    }
    if (rawExit == null && hasLastPriceAndRa) {
      rawExit =
        (state.lastPrecoAtual as number) +
        sideSign * ((grossFinal - (unwrappedLastRa as number)) / (lastOpenQty * vp));
    }
    if (rawExit != null && Number.isFinite(rawExit) && rawExit > 0) {
      const snappedExit =
        tickClose != null && tickClose > 0 ? Math.round(rawExit / tickClose) * tickClose : roundHalfUp(rawExit, 4);
      if (Number.isFinite(snappedExit) && snappedExit > 0) {
        inferredFinalExitPrice = Number(snappedExit.toFixed(4));
      }
    }
  }

  let finalBounds = { minPriceSeen: state.minPriceSeen, maxPriceSeen: state.maxPriceSeen };
  if (inferredFinalExitPrice != null) {
    finalBounds = updatePriceBounds(
      finalBounds.minPriceSeen,
      finalBounds.maxPriceSeen,
      weightedEntry,
      inferredFinalExitPrice
    );
  }
  const priceExcursions = computeExcursionsFromPriceBounds(
    state.lado,
    weightedEntry,
    finalBounds.minPriceSeen,
    finalBounds.maxPriceSeen
  );
  // Profit Pro computes MEP/MEN from extreme prices seen during the trade against AvgEntry_All
  // (proven by Video_Project_21 Trade 1: 8V with partials -> 1V, Ganho Max = MEP * 8 * 10 = R$845).
  // Before any partial exit, Res. Aberto excursions and price-bound excursions measure the exact same
  // position — merge both so a fast wick seen by Res. Aberto is never discarded by a lagging LAST read.
  // After a partial exit, keep price-bound excursions authoritative since Res. Aberto shrinks on partials.
  const excAgreeTol = Math.max(4, Math.abs(resPontosFinal ?? 0) * 0.5 + 4);
  const finalMep =
    priceExcursions.mep != null && priceExcursions.men != null
      ? !state.hadPartial && profitExcursions?.mep != null
        ? Math.abs(priceExcursions.mep - profitExcursions.mep) <= excAgreeTol
          ? mergeMep(priceExcursions.mep, profitExcursions.mep)
          : profitExcursions.mep
        : priceExcursions.mep
      : profitExcursions?.mep != null
        ? profitExcursions.mep
        : mergeMep(state.mep, priceExcursions.mep);
  const finalMen =
    priceExcursions.mep != null && priceExcursions.men != null
      ? !state.hadPartial && profitExcursions?.men != null
        ? Math.abs(priceExcursions.men - profitExcursions.men) <= excAgreeTol
          ? mergeMen(priceExcursions.men, profitExcursions.men)
          : profitExcursions.men
        : priceExcursions.men
      : profitExcursions?.men != null
        ? profitExcursions.men
        : mergeMen(state.men, priceExcursions.men);
  const enforced = enforceMepMenInvariant(
    {
      mep: finalMep,
      men: finalMen,
      mep_men_origem: 'OCR_TEMPO_REAL',
    },
    resPontosFinal,
    ativoBase
  );

  const hesit = evaluateExitHesitation(state.pendingHesitMs, nowMs);
  const hesitTag =
    hesit === 'HESITACAO_SAIDA'
      ? ' | Hesitação de saída (>6s após anunciar)'
      : hesit === 'SAIDA_DECIDIDA_VOZ'
        ? ' | Saída decidida (≤6s)'
        : '';

  const startedAt = state.startedAt || nowIso;
  const durSec = state.startedMs != null ? Math.max(0, Math.round((nowMs - state.startedMs) / 1000)) : state.elapsedSec;
  const adicaoTxt =
    state.adicaoDetected || finalQtd > qtd
      ? ` | Giro total: ${finalQtd} ctrs (máx ${state.maxContratos} simultâneos)`
      : '';
  const rdTxt = deltaResDia != null ? ` | Δ Res.Dia: ${deltaResDia >= 0 ? '+' : ''}${deltaResDia.toFixed(2)}` : '';
  const obsNota = `${state.lastObservacao || ''}${adicaoTxt}${rdTxt}${hesitTag}`.replace(/^ \| /, '').trim();
  const labelOrigem = origem === 'OCR_LOCAL' ? 'OCR Local (0 tokens)' : 'Telemetria IA';

  return {
    id: makeSafeId('op'),
    workspaceId: workspace.id || 'ws_default',
    kind: 'EXECUTADA',
    mode,
    operacional: state.operacionalKey ?? activeOpKey ?? null,
    started_at: startedAt,
    ended_at: nowIso,
    side_visual: state.lado ?? undefined,
    protocolo_verbal: transcript.some((t) => t.role === 'trader'),
    lado_bateu: true,
    origem,
    nota: obsNota ? `${labelOrigem} (${durSec}s): ${obsNota}`.slice(0, 4000) : '',
    corretora: {
      ativo: ativo || null,
      ativo_base: ativoBase || null,
      lado: state.lado ?? null,
      qtd: finalQtd,
      qtd_total_girada: finalQtd,
      opened_at: startedAt,
      closed_at: nowIso,
      preco_entrada: weightedEntry != null ? roundHalfUp(weightedEntry, 2) : null,
      preco_saida: inferredFinalExitPrice ?? state.lastPrecoAtual ?? null,
      res_pontos: resPontosFinal,
      res_bruto: grossFinal,
      custos: costsFinal,
      res_liquido: netFinal,
      delta_res_dia: deltaResDia,
      profit_custo_detectado: profitCustoDetectado,
      fee_detect_source: feeDetectSource,
    },
    ficha: {
      mep: enforced.mep ?? null,
      men: enforced.men ?? null,
      mep_men_origem: enforced.mep_men_origem ?? 'OCR_TEMPO_REAL',
      parcial: state.hadPartial,
    },
    live_transcript: transcript.slice(-100),
  };
}

export function applyScreenSnapshot(
  prev: TrackedTradeState,
  snap: ScreenSnapshot,
  params: {
    nowMs: number;
    nowIso: string;
    workspace: Partial<Workspace>;
    mode: SessionMode;
    activeOpKey: string | null;
    activeOperacional?: Partial<Operacional> | null;
    closeDebounceNeeded?: number;
    priorFeeCt?: number | null;
  }
): LiveStepResult {
  const { nowMs, nowIso, workspace, mode, activeOpKey, activeOperacional } = params;
  const closeNeeded = Math.max(1, params.closeDebounceNeeded ?? CLOSE_DEBOUNCE_READS);
  const origemTag = snap.source === 'OCR_LOCAL' ? 'OCR_LOCAL' : 'COCKPIT_IA';
  const clock = formatClock(nowMs);
  const events: TranscriptLine[] = [];
  const readAt = snap.read_at || nowIso;

  const pushEvt = (role: TranscriptLine['role'], text: string) => {
    const line: TranscriptLine = { time: clock, role, text };
    events.push(line);
    return line;
  };

  // CASE 1: Currently flat, snapshot says flat
  if (!prev.inPosition && !snap.em_posicao) {
    return {
      nextState: {
        ...prev,
        lastReadAt: readAt,
        lastConfianca: snap.confianca,
        lastObservacao: snap.observacao_ia || prev.lastObservacao,
        readsCount: prev.readsCount + 1,
      },
      opened: false,
      closedDraft: null,
      events,
    };
  }

  // CASE 2: Flat -> In Position (OPEN detected by OCR Local or AI Vision)
  if (!prev.inPosition && snap.em_posicao) {
    const ativo = snap.ativo || null;
    const ativoBase = snap.ativo_base || (ativo ? resolveBaseTicker(workspace, ativo) : null);
    const qtd = snap.contratos && snap.contratos > 0 ? snap.contratos : 1;
    const pts = deriveOpenPoints(snap, workspace, ativoBase, qtd);
    const sideTxt = snap.lado === 'COMPRA' ? 'Compra' : snap.lado === 'VENDA' ? 'Venda' : 'Posição';
    const openEvt = pushEvt(
      'ia',
      `${sideTxt} ${qtd} ${ativoBase || ativo || ''} ${snap.preco_medio != null ? `@ ${snap.preco_medio}` : ''}`.trim()
    );
    let transcript = appendTranscript(prev.transcript, openEvt);
    if (activeOperacional?.perguntas?.entrada_tecnica) {
      const shortQ = shortenLiveQuestion(activeOperacional.perguntas.entrada_tecnica, 6);
      if (shortQ) {
        const qLine = pushEvt('ia', shortQ);
        transcript = appendTranscript(transcript, qLine);
      }
    }

    const boletaHist =
      snap.preco_medio != null && Number.isFinite(snap.preco_medio)
        ? [{ ms: nowMs, qty: qtd, medio: snap.preco_medio }]
        : [];
    const feeSamples =
      snap.open_fee_sample != null && Number.isFinite(snap.open_fee_sample)
        ? [snap.open_fee_sample]
        : [];

    const rawRs = deriveOpenResultRs(snap, pts, workspace, ativoBase, qtd);
    const rs =
      snap.source === 'OCR_LOCAL'
        ? unwrapOpenResultGross(rawRs, qtd, ativoBase, workspace, feeSamples, params.priorFeeCt ?? null, true, true)
        : rawRs;
    const directLastRs =
      snap.source === 'OCR_LOCAL'
        ? computeDirectLastGrossRs({
            directLastFlag: snap.preco_atual_direto,
            precoAtual: snap.preco_atual,
            boletaMedio: snap.preco_medio,
            openCtrs: qtd,
            lado: snap.lado,
            ativoBase,
            workspace,
            refGrossRs: rs,
          })
        : null;
    const vpOpen = ativoBase ? getValorPonto(workspace, ativoBase) : null;
    const hfRsMaxOpen =
      snap.res_aberto_max_janela != null && Number.isFinite(snap.res_aberto_max_janela)
        ? snap.source === 'OCR_LOCAL'
          ? unwrapOpenResultGross(
              snap.res_aberto_max_janela,
              qtd,
              ativoBase,
              workspace,
              feeSamples,
              params.priorFeeCt ?? null,
              true,
              true
            )
          : snap.res_aberto_max_janela
        : null;
    const hfRsMinOpen =
      snap.res_aberto_min_janela != null && Number.isFinite(snap.res_aberto_min_janela)
        ? snap.source === 'OCR_LOCAL'
          ? unwrapOpenResultGross(
              snap.res_aberto_min_janela,
              qtd,
              ativoBase,
              workspace,
              feeSamples,
              params.priorFeeCt ?? null,
              true,
              true
            )
          : snap.res_aberto_min_janela
        : null;
    const openRsPeak =
      rs != null || directLastRs != null || hfRsMaxOpen != null
        ? Math.max(0, rs ?? 0, directLastRs ?? 0, hfRsMaxOpen ?? 0)
        : null;
    const openRsTrough =
      rs != null || directLastRs != null || hfRsMinOpen != null
        ? Math.min(0, rs ?? 0, directLastRs ?? 0, hfRsMinOpen ?? 0)
        : null;
    const maxGainRs = openRsPeak != null ? roundHalfUp(openRsPeak, 2) : null;
    const minLossRs = openRsTrough != null ? roundHalfUp(openRsTrough, 2) : null;
    const useRsExcursions = snap.source === 'OCR_LOCAL' || snap.pontos_abertos == null;
    const openExcursions = useRsExcursions ? computeProfitMepMen(maxGainRs, minLossRs, qtd, vpOpen) : null;
    const openPts =
      snap.source === 'OCR_LOCAL' && rs != null && vpOpen != null && vpOpen > 0
        ? roundHalfUp(rs / (qtd * vpOpen), 2)
        : pts;

    const openPriceForBounds = snap.preco_atual_book_fallback
      ? snap.preco_medio
      : snap.preco_atual ?? snap.preco_medio;
    let openBounds = updatePriceBounds(
      null,
      null,
      snap.preco_medio,
      openPriceForBounds
    );
    if (snap.preco_min_janela != null && Number.isFinite(snap.preco_min_janela)) {
      openBounds = updatePriceBounds(
        openBounds.minPriceSeen,
        openBounds.maxPriceSeen,
        snap.preco_medio,
        snap.preco_min_janela
      );
    }
    if (snap.preco_max_janela != null && Number.isFinite(snap.preco_max_janela)) {
      openBounds = updatePriceBounds(
        openBounds.minPriceSeen,
        openBounds.maxPriceSeen,
        snap.preco_medio,
        snap.preco_max_janela
      );
    }
    const openPriceExc = computeExcursionsFromPriceBounds(
      snap.lado,
      snap.preco_medio,
      openBounds.minPriceSeen,
      openBounds.maxPriceSeen
    );
    const hasOpenPriceExc = openPriceExc.mep != null && openPriceExc.men != null;

    return {
      nextState: {
        inPosition: true,
        startedAt: nowIso,
        startedMs: nowMs,
        ativo,
        ativoBase,
        lado: snap.lado,
        initialContratos: qtd,
        maxContratos: qtd,
        currentContratos: qtd,
        qtdTotalGirada: qtd,
        hadPartial: false,
        precoEntrada: snap.preco_medio,
        entryPriceRaw: snap.preco_medio,
        totalEntryQty: snap.preco_medio != null && Number.isFinite(snap.preco_medio) ? qtd : 0,
        totalEntryWeightedSum:
          snap.preco_medio != null && Number.isFinite(snap.preco_medio) ? qtd * snap.preco_medio : 0,
        boletaMedioHist: boletaHist,
        lastPrecoAtual: snap.preco_atual ?? snap.preco_medio,
        lastPontos: openPts,
        lastResultadoAberto: rs,
        mep: hasOpenPriceExc
          ? mergeMep(openPriceExc.mep, openExcursions?.mep ?? null)
          : mergeMep(openExcursions?.mep ?? updateMep(null, pts), openPriceExc.mep),
        men: hasOpenPriceExc
          ? mergeMen(openPriceExc.men, openExcursions?.men ?? null)
          : mergeMen(openExcursions?.men ?? updateMen(null, pts), openPriceExc.men),
        minPriceSeen: openBounds.minPriceSeen,
        maxPriceSeen: openBounds.maxPriceSeen,
        maxGainRs,
        minLossRs,
        elapsedSec: 0,
        closeDebounceCount: 0,
        timeExceededNotified: false,
        adicaoDetected: false,
        operacionalKey: activeOpKey,
        transcript,
        lastReadAt: readAt,
        lastConfianca: snap.confianca,
        lastObservacao: snap.observacao_ia,
        readsCount: prev.readsCount + 1,
        resDiaAntes: snap.res_dia_antes ?? null,
        resDiaDepois: null,
        rdAntesFonte: snap.rd_antes_fonte ?? null,
        openFeeSamples: feeSamples,
        pendingHesitMs: null,
        pendingHesitText: '',
      },
      opened: true,
      closedDraft: null,
      events,
    };
  }

  // CASE 3: In Position -> Snapshot still in Position
  if (prev.inPosition && snap.em_posicao) {
    // CRITICAL: Direction flip (VENDA <-> COMPRA with explicit side, e.g. rapid scalp re-entry or direct reversal)
    // ALWAYS closes the previous trade and opens a brand-new operation — matching Profit Pro's "Operações" report!
    if (prev.lado && snap.lado && prev.lado !== snap.lado && snap.lado_explicito !== false) {
      const prevElapsed =
        prev.startedMs != null ? Math.max(0, Math.floor((nowMs - prev.startedMs) / 1000)) : prev.elapsedSec;
      const closeLine = pushEvt(
        'sistema',
        `Posição zerada (${prevElapsed}s | Giro ${prev.qtdTotalGirada || prev.maxContratos || 1} cts | MEP ${prev.mep != null ? `+${prev.mep}` : '—'} | MEN ${prev.men ?? '—'}).`
      );
      const flipEvt = pushEvt('ia', `Virada de mão: ${prev.lado} → ${snap.lado}.`);
      let closeTranscript = appendTranscript(prev.transcript, closeLine);
      closeTranscript = appendTranscript(closeTranscript, flipEvt);

      const closedDraft = buildClosedDraft(
        prev,
        nowMs,
        nowIso,
        workspace,
        mode,
        activeOpKey,
        closeTranscript,
        origemTag,
        {
          resDiaDepois: snap.res_dia_depois ?? prev.resDiaDepois,
          priorFeeCt: params.priorFeeCt ?? null,
        }
      );

      // Immediately initialize the newly opened reverse operation on the same frame
      const newSnap: ScreenSnapshot = {
        ...snap,
        res_dia_antes: snap.res_dia_depois ?? snap.res_dia_antes ?? null,
        rd_antes_fonte: snap.res_dia_depois != null ? 'FLIP_CLOSE_RD' : snap.rd_antes_fonte,
      };
      const openStep = applyScreenSnapshot(
        {
          ...emptyTrackedTrade(),
          readsCount: prev.readsCount,
        },
        newSnap,
        params
      );
      const nextTranscript = [...openStep.nextState.transcript];
      if (activeOperacional?.perguntas?.mudanca_lado) {
        const shortSideQ = shortenLiveQuestion(activeOperacional.perguntas.mudanca_lado, 7);
        if (shortSideQ) {
          const q = pushEvt('ia', shortSideQ);
          nextTranscript.push(q);
        }
      }
      return {
        nextState: {
          ...openStep.nextState,
          transcript: nextTranscript.slice(-100),
        },
        opened: true,
        closedDraft,
        events: [...events, ...openStep.events],
      };
    }

    let transcript = prev.transcript;
    const nextElapsed = prev.startedMs != null ? Math.max(0, Math.floor((nowMs - prev.startedMs) / 1000)) : prev.elapsedSec;
    const nextCtrs = snap.contratos != null && snap.contratos > 0 ? snap.contratos : prev.currentContratos;
    const nextMaxCtrs =
      nextCtrs != null ? Math.max(prev.maxContratos ?? 0, nextCtrs) : prev.maxContratos;
    let adicaoDetected = prev.adicaoDetected;
    let qtdTotalGirada = prev.qtdTotalGirada > 0 ? prev.qtdTotalGirada : prev.maxContratos ?? nextCtrs ?? 1;
    let hadPartial = prev.hadPartial;
    let entryPriceRaw = prev.entryPriceRaw;
    let totalEntryQty = prev.totalEntryQty;
    let totalEntryWeightedSum = prev.totalEntryWeightedSum;
    let inferredAddPrice: number | null = null;

    const activeBaseEarly = snap.ativo_base || prev.ativoBase;
    const tickSizeEarly = activeBaseEarly ? getTickSize(workspace, activeBaseEarly) : null;

    if (prev.currentContratos != null && nextCtrs != null) {
      if (nextCtrs > prev.currentContratos) {
        const added = nextCtrs - prev.currentContratos;
        qtdTotalGirada += added;
        adicaoDetected = true;
        if (hadPartial) {
          const prevBoletaMedio =
            prev.boletaMedioHist.length > 0
              ? prev.boletaMedioHist[prev.boletaMedioHist.length - 1].medio
              : prev.precoEntrada;
          inferredAddPrice = inferPostPartialAddPrice({
            prevMedio: prevBoletaMedio,
            newMedio: snap.preco_medio,
            prevQty: prev.currentContratos,
            newQty: nextCtrs,
            observedPrice: snap.preco_atual ?? prev.lastPrecoAtual,
            refEntryPrice: entryPriceRaw ?? prev.precoEntrada,
            tickSize: tickSizeEarly,
          });
          if (inferredAddPrice != null) {
            const baseQty = totalEntryQty > 0 ? totalEntryQty : Math.max(1, qtdTotalGirada - added);
            const baseSum =
              totalEntryQty > 0
                ? totalEntryWeightedSum
                : baseQty * (entryPriceRaw ?? prev.precoEntrada ?? inferredAddPrice);
            totalEntryQty = baseQty + added;
            totalEntryWeightedSum = baseSum + added * inferredAddPrice;
            entryPriceRaw = totalEntryWeightedSum / totalEntryQty;
          }
        }
        const e = pushEvt('ia', `Total ${qtdTotalGirada} ${qtdTotalGirada === 1 ? 'contrato' : 'contratos'}.`);
        transcript = appendTranscript(transcript, e);
      } else if (nextCtrs < prev.currentContratos) {
        // Freeze pure pre-partial entry average ~1.8s before Profit Pro shifts Médio to break-even
        if (!hadPartial) {
          entryPriceRaw = freezePrePartialEntryPrice(
            prev.boletaMedioHist,
            prev.currentContratos,
            nowMs,
            prev.entryPriceRaw ?? prev.precoEntrada
          );
          if (entryPriceRaw != null && Number.isFinite(entryPriceRaw)) {
            totalEntryQty = Math.max(1, prev.qtdTotalGirada || prev.currentContratos);
            totalEntryWeightedSum = totalEntryQty * entryPriceRaw;
          }
        }
        hadPartial = true;
        const e = pushEvt('sistema', `Parcial: ${prev.currentContratos} → ${nextCtrs} cts.`);
        transcript = appendTranscript(transcript, e);
      }
    }

    // Direction flip with explicit side is already split into separate closed + opened operations above.

    let timeExceededNotified = prev.timeExceededNotified;
    const expectedSec = Number(activeOperacional?.duracao_esperada_seg ?? 0);
    if (expectedSec > 0 && nextElapsed > expectedSec && !timeExceededNotified) {
      timeExceededNotified = true;
      const msg =
        shortenLiveQuestion(activeOperacional?.perguntas?.tempo_estourado, 7) ||
        'Tempo estourou. Ainda faz sentido?';
      const q = pushEvt('ia', msg);
      transcript = appendTranscript(transcript, q);
    }

    // Track Médio history (trimmed to last 60 entries) for pre-partial rollback & post-partial re-add math
    let boletaMedioHist = prev.boletaMedioHist;
    if (snap.preco_medio != null && Number.isFinite(snap.preco_medio) && nextCtrs != null) {
      const last = boletaMedioHist[boletaMedioHist.length - 1];
      if (!last || last.qty !== nextCtrs || Math.abs(last.medio - snap.preco_medio) > 0.0001 || nowMs - last.ms >= 400) {
        boletaMedioHist = [...boletaMedioHist.slice(-59), { ms: nowMs, qty: nextCtrs, medio: snap.preco_medio }];
      }
    }

    // Collect embedded Profit fee samples ONLY before any partial exit
    let openFeeSamples = prev.openFeeSamples;
    if (!hadPartial && snap.open_fee_sample != null && Number.isFinite(snap.open_fee_sample)) {
      openFeeSamples = [...openFeeSamples.slice(-24), snap.open_fee_sample];
    }

    const activeBase = activeBaseEarly;
    const vpCur = activeBase ? getValorPonto(workspace, activeBase) : null;
    // After a partial exit in Profit Pro, Res. Aberto already includes realized partial P&L.
    // Never substitute entryPriceRaw against current market price when Res. Aberto is available.
    const preferResAberto =
      snap.resultado_aberto != null &&
      Number.isFinite(snap.resultado_aberto) &&
      (snap.source === 'OCR_LOCAL' || hadPartial);
    const derivedPts = preferResAberto
      ? null
      : deriveOpenPoints(
          {
            ...snap,
            lado: snap.lado || prev.lado,
            preco_medio: snap.preco_medio ?? prev.precoEntrada,
            preco_atual: snap.preco_atual ?? prev.lastPrecoAtual,
          },
          workspace,
          activeBase,
          nextCtrs
        );
    const rawDerivedRs = deriveOpenResultRs(snap, derivedPts, workspace, activeBase, nextCtrs);
    const derivedRs =
      snap.source === 'OCR_LOCAL'
        ? unwrapOpenResultGross(
            rawDerivedRs,
            nextCtrs,
            activeBase,
            workspace,
            openFeeSamples,
            params.priorFeeCt ?? null,
            true,
            true
          )
        : rawDerivedRs;
    const rs = derivedRs ?? prev.lastResultadoAberto;
    const directLastRs =
      snap.source === 'OCR_LOCAL'
        ? computeDirectLastGrossRs({
            directLastFlag: snap.preco_atual_direto,
            precoAtual: snap.preco_atual,
            boletaMedio: snap.preco_medio ?? prev.precoEntrada,
            openCtrs: nextCtrs,
            lado: snap.lado || prev.lado,
            ativoBase: activeBase,
            workspace,
            refGrossRs: derivedRs,
          })
        : null;
    const hfRsMaxCur =
      !hadPartial && snap.res_aberto_max_janela != null && Number.isFinite(snap.res_aberto_max_janela)
        ? snap.source === 'OCR_LOCAL'
          ? unwrapOpenResultGross(
              snap.res_aberto_max_janela,
              nextCtrs,
              activeBase,
              workspace,
              openFeeSamples,
              params.priorFeeCt ?? null,
              true,
              true
            )
          : snap.res_aberto_max_janela
        : null;
    const hfRsMinCur =
      !hadPartial && snap.res_aberto_min_janela != null && Number.isFinite(snap.res_aberto_min_janela)
        ? snap.source === 'OCR_LOCAL'
          ? unwrapOpenResultGross(
              snap.res_aberto_min_janela,
              nextCtrs,
              activeBase,
              workspace,
              openFeeSamples,
              params.priorFeeCt ?? null,
              true,
              true
            )
          : snap.res_aberto_min_janela
        : null;
    // Guard against isolated OCR money spikes (e.g. sign-flip or dropped comma) poisoning maxGainRs / minLossRs
    const tickMCur = activeBase ? getTickMoney(workspace, activeBase) ?? 5 : 5;
    const refPrevRs = prev.lastResultadoAberto ?? 0;
    const maxSingleStepRs = Math.max(
      tickMCur * Math.max(1, nextCtrs ?? 1) * 12,
      Math.abs(refPrevRs) * 3,
      250
    );
    const guardRsSpike = (cand: number | null): number | null => {
      if (cand == null || !Number.isFinite(cand)) return null;
      if (Math.abs(cand - refPrevRs) <= maxSingleStepRs) return cand;
      if (directLastRs != null && Math.abs(cand - directLastRs) <= tickMCur * Math.max(1, nextCtrs ?? 1) * 3) {
        return cand;
      }
      return null;
    };
    const safeDerivedRs = guardRsSpike(derivedRs);
    const safeHfRsMaxCur = guardRsSpike(hfRsMaxCur);
    const safeHfRsMinCur = guardRsSpike(hfRsMinCur);
    const nextMaxGainRs =
      safeDerivedRs != null || directLastRs != null || safeHfRsMaxCur != null
        ? roundHalfUp(Math.max(prev.maxGainRs ?? 0, safeDerivedRs ?? 0, directLastRs ?? 0, safeHfRsMaxCur ?? 0), 2)
        : prev.maxGainRs;
    const nextMinLossRs =
      safeDerivedRs != null || directLastRs != null || safeHfRsMinCur != null
        ? roundHalfUp(Math.min(prev.minLossRs ?? 0, safeDerivedRs ?? 0, directLastRs ?? 0, safeHfRsMinCur ?? 0), 2)
        : prev.minLossRs;
    const useRsExcursions = snap.source === 'OCR_LOCAL' || snap.pontos_abertos == null;
    // Before any partial exit, Profit Pro's Médio IS the live blended entry price
    // (updates cleanly as trader scales in). After a partial, entryPriceRaw reflects the
    // exact weighted average across all entry legs (initial + post-partial re-additions).
    if (!hadPartial && snap.preco_medio != null && Number.isFinite(snap.preco_medio) && nextCtrs != null && nextCtrs > 0) {
      totalEntryQty = nextCtrs;
      totalEntryWeightedSum = nextCtrs * snap.preco_medio;
      entryPriceRaw = snap.preco_medio;
    }
    const nextEntryPriceRaw =
      totalEntryQty > 0 && totalEntryWeightedSum > 0
        ? totalEntryWeightedSum / totalEntryQty
        : entryPriceRaw ?? prev.entryPriceRaw ?? prev.precoEntrada ?? snap.preco_medio;
    const nextExcursions = useRsExcursions
      ? computeProfitMepMen(nextMaxGainRs, nextMinLossRs, nextMaxCtrs, vpCur)
      : null;
    // Avoid letting synthetic Bid/Ask book spread (Ask on VENDA / Bid on COMPRA) inflate MEN/MEP
    // by +0.50 pt when no real trade print was observed on this frame.
    // Also reject isolated non-direct single-frame price spikes (e.g. post-partial break-even Médio shift
    // misread as market price) before updating either min/max bounds OR lastPrecoAtual.
    const maxSingleFrameJump = tickSizeEarly && tickSizeEarly > 0 ? Math.max(tickSizeEarly * 24, 12) : 12;
    const isSuspiciousNonDirectJump =
      !snap.preco_atual_direto &&
      snap.preco_atual != null &&
      Number.isFinite(snap.preco_atual) &&
      prev.lastPrecoAtual != null &&
      Number.isFinite(prev.lastPrecoAtual) &&
      Math.abs(snap.preco_atual - prev.lastPrecoAtual) > maxSingleFrameJump;
    const safeSnapPrecoAtual = isSuspiciousNonDirectJump ? null : snap.preco_atual;
    const updatePriceForBounds =
      snap.preco_atual_book_fallback && (prev.minPriceSeen != null || prev.maxPriceSeen != null)
        ? null
        : safeSnapPrecoAtual;
    let nextBounds = updatePriceBounds(
      prev.minPriceSeen,
      prev.maxPriceSeen,
      nextEntryPriceRaw,
      updatePriceForBounds,
      {
        prevLastPrice: prev.lastPrecoAtual,
        maxStepJump: maxSingleFrameJump,
        isDirect: Boolean(snap.preco_atual_direto),
      }
    );
    if (snap.preco_min_janela != null && Number.isFinite(snap.preco_min_janela)) {
      nextBounds = updatePriceBounds(
        nextBounds.minPriceSeen,
        nextBounds.maxPriceSeen,
        nextEntryPriceRaw,
        snap.preco_min_janela,
        {
          prevLastPrice: prev.lastPrecoAtual,
          maxStepJump: maxSingleFrameJump * 2,
          isDirect: true,
        }
      );
    }
    if (snap.preco_max_janela != null && Number.isFinite(snap.preco_max_janela)) {
      nextBounds = updatePriceBounds(
        nextBounds.minPriceSeen,
        nextBounds.maxPriceSeen,
        nextEntryPriceRaw,
        snap.preco_max_janela,
        {
          prevLastPrice: prev.lastPrecoAtual,
          maxStepJump: maxSingleFrameJump * 2,
          isDirect: true,
        }
      );
    }
    if (inferredAddPrice != null) {
      nextBounds = updatePriceBounds(
        nextBounds.minPriceSeen,
        nextBounds.maxPriceSeen,
        nextEntryPriceRaw,
        inferredAddPrice
      );
    }
    const priceExc = computeExcursionsFromPriceBounds(
      snap.lado || prev.lado,
      nextEntryPriceRaw,
      nextBounds.minPriceSeen,
      nextBounds.maxPriceSeen
    );
    const ptsFromRs =
      rs != null && vpCur != null && vpCur > 0
        ? roundHalfUp(rs / (Math.max(1, qtdTotalGirada) * vpCur), 2)
        : null;
    const pts = preferResAberto ? ptsFromRs ?? prev.lastPontos : derivedPts ?? ptsFromRs ?? prev.lastPontos;
    // Compute MEP/MEN from observed price extremes vs weighted average entry price (AvgEntry_All),
    // matching Profit Pro's report exactly across both scale-ins and partials.
    const hasPriceExc = priceExc.mep != null && priceExc.men != null;
    const baseMep = nextExcursions?.mep ?? updateMep(prev.mep, derivedPts);
    const baseMen = nextExcursions?.men ?? updateMen(prev.men, derivedPts);
    const liveExcTol = Math.max(4, Math.abs(pts ?? 0) * 0.5 + 4);
    const nextMep =
      priceExc.mep != null && priceExc.men != null
        ? !hadPartial && nextExcursions?.mep != null
          ? Math.abs(priceExc.mep - nextExcursions.mep) <= liveExcTol
            ? mergeMep(priceExc.mep, nextExcursions.mep)
            : nextExcursions.mep
          : priceExc.mep
        : mergeMep(baseMep, priceExc.mep);
    const nextMen =
      priceExc.mep != null && priceExc.men != null
        ? !hadPartial && nextExcursions?.men != null
          ? Math.abs(priceExc.men - nextExcursions.men) <= liveExcTol
            ? mergeMen(priceExc.men, nextExcursions.men)
            : nextExcursions.men
          : priceExc.men
        : mergeMen(baseMen, priceExc.men);

    return {
      nextState: {
        ...prev,
        ativo: snap.ativo || prev.ativo,
        ativoBase: activeBase,
        lado: snap.lado || prev.lado,
        currentContratos: nextCtrs,
        maxContratos: nextMaxCtrs,
        qtdTotalGirada,
        hadPartial,
        precoEntrada: snap.preco_medio ?? prev.precoEntrada,
        entryPriceRaw: nextEntryPriceRaw,
        totalEntryQty,
        totalEntryWeightedSum,
        boletaMedioHist,
        lastPrecoAtual: safeSnapPrecoAtual ?? prev.lastPrecoAtual,
        lastPontos: pts,
        lastResultadoAberto: rs,
        mep: nextMep,
        men: nextMen,
        minPriceSeen: nextBounds.minPriceSeen,
        maxPriceSeen: nextBounds.maxPriceSeen,
        maxGainRs: nextMaxGainRs,
        minLossRs: nextMinLossRs,
        elapsedSec: nextElapsed,
        closeDebounceCount: 0,
        timeExceededNotified,
        adicaoDetected,
        transcript,
        lastReadAt: readAt,
        lastConfianca: snap.confianca,
        lastObservacao: snap.observacao_ia || prev.lastObservacao,
        readsCount: prev.readsCount + 1,
        resDiaAntes: prev.resDiaAntes ?? snap.res_dia_antes ?? null,
        rdAntesFonte: prev.rdAntesFonte ?? snap.rd_antes_fonte ?? null,
        openFeeSamples,
      },
      opened: false,
      closedDraft: null,
      events,
    };
  }

  // CASE 4: In Position -> Snapshot says Flat (cross-debounced before closing!)
  // NOTE: Do NOT fold snap.preco_atual from the flat close-debounce frame into min/max bounds!
  // On the flat frame, Res. Aberto is already "--" so any fallback price comes from the Bid/Ask
  // book spread (+0.50 pt Ask on VENDA or -0.50 pt Bid on COMPRA), which falsely inflates MEN
  // even when no real trade printed at that price. Instead, buildClosedDraft reconstructs the
  // exact executed exit price mathematically from Δ Res. do Dia (inferredFinalExitPrice).
  const nextDebounce = prev.closeDebounceCount + 1;
  const nextElapsed = prev.startedMs != null ? Math.max(0, Math.floor((nowMs - prev.startedMs) / 1000)) : prev.elapsedSec;
  const prevWithCloseTick: TrackedTradeState = prev;

  if (nextDebounce < closeNeeded) {
    return {
      nextState: {
        ...prevWithCloseTick,
        elapsedSec: nextElapsed,
        closeDebounceCount: nextDebounce,
        resDiaDepois: snap.res_dia_depois ?? prev.resDiaDepois,
        lastReadAt: readAt,
        lastConfianca: snap.confianca,
        lastObservacao: snap.observacao_ia || `Confirmando zeragem (${nextDebounce}/${closeNeeded})...`,
        readsCount: prev.readsCount + 1,
      },
      opened: false,
      closedDraft: null,
      events,
    };
  }

  // Confirmed FLAT -> finalize operation draft!
  const closeLine = pushEvt(
    'sistema',
    `Posição zerada (${nextElapsed}s | Giro ${prevWithCloseTick.qtdTotalGirada || prevWithCloseTick.maxContratos || 1} cts | MEP ${prevWithCloseTick.mep != null ? `+${prevWithCloseTick.mep}` : '—'} | MEN ${prevWithCloseTick.men ?? '—'}).`
  );
  let transcript = appendTranscript(prevWithCloseTick.transcript, closeLine);
  const postPrompt = normalizeShortPostTradePrompt(activeOperacional?.perguntas?.pos_trade_sentimento);
  const q = pushEvt('ia', postPrompt);
  transcript = appendTranscript(transcript, q);

  const closedDraft = buildClosedDraft(
    prevWithCloseTick,
    nowMs,
    nowIso,
    workspace,
    mode,
    activeOpKey,
    transcript,
    origemTag,
    {
      resDiaDepois: snap.res_dia_depois ?? prevWithCloseTick.resDiaDepois,
      priorFeeCt: params.priorFeeCt ?? null,
    }
  );
  const reset = emptyTrackedTrade();
  return {
    nextState: {
      ...reset,
      lastReadAt: readAt,
      lastConfianca: snap.confianca,
      lastObservacao: snap.observacao_ia || 'Posição zerada — operação salva no diário.',
      readsCount: prev.readsCount + 1,
    },
    opened: false,
    closedDraft,
    events,
  };
}

export function forceCloseTrackedTrade(
  prev: TrackedTradeState,
  params: {
    nowMs: number;
    nowIso: string;
    workspace: Partial<Workspace>;
    mode: SessionMode;
    activeOpKey: string | null;
    extraTranscript?: TranscriptLine[];
    origem?: string;
    resDiaDepois?: number | null;
    priorFeeCt?: number | null;
  }
): NewOperationDraft | null {
  if (!prev.inPosition) return null;
  const merged = [...prev.transcript, ...(params.extraTranscript ?? [])].slice(-100);
  return buildClosedDraft(
    prev,
    params.nowMs,
    params.nowIso,
    params.workspace,
    params.mode,
    params.activeOpKey,
    merged,
    params.origem || 'COCKPIT_IA',
    { resDiaDepois: params.resDiaDepois, priorFeeCt: params.priorFeeCt }
  );
}

export const INITIAL_OPEN_CONFIRM_READS = 2;

export interface InitialFlatGate {
  awaitingInitialFlat: boolean;
  openStreak: number;
  openSide: 'COMPRA' | 'VENDA' | null;
}

export function createInitialFlatGate(awaitingInitialFlat = false): InitialFlatGate {
  return {
    awaitingInitialFlat,
    openStreak: 0,
    openSide: null,
  };
}

/**
 * Ensures every newly started session begins assuming the trader is flat (zerado).
 * A noisy or stale open read right after clicking "Iniciar Sessão" will NOT open a
 * phantom trade until either a flat frame is seen first or the same open side is
 * confirmed across INITIAL_OPEN_CONFIRM_READS consecutive reads.
 */
export function evaluateInitialFlatGate(
  gate: InitialFlatGate,
  emPosicao: boolean,
  lado: 'COMPRA' | 'VENDA' | null
): { allowOpen: boolean; nextGate: InitialFlatGate } {
  if (!gate.awaitingInitialFlat) {
    return { allowOpen: true, nextGate: gate };
  }
  if (!emPosicao) {
    return { allowOpen: false, nextGate: createInitialFlatGate(false) };
  }
  const normalizedSide = lado === 'COMPRA' || lado === 'VENDA' ? lado : null;
  const nextStreak =
    normalizedSide && gate.openSide === normalizedSide ? gate.openStreak + 1 : 1;
  if (nextStreak >= INITIAL_OPEN_CONFIRM_READS) {
    return { allowOpen: true, nextGate: createInitialFlatGate(false) };
  }
  return {
    allowOpen: false,
    nextGate: {
      awaitingInitialFlat: true,
      openStreak: nextStreak,
      openSide: normalizedSide,
    },
  };
}

export function buildSessionStartDisciplineMessage(
  workspaceName: string,
  mode: SessionMode,
  _activeOpName?: string | null,
  _entradaTecnica?: string | null
): { feedText: string; focusText: string; voiceText: string } {
  const modeLabel = mode === 'TREINO' ? 'Treino' : mode === 'GESTAO' ? 'Gestão' : 'Registro';
  const greeting = 'Foco no trading system, trabalhe com disciplina e tenha um bom dia de operações.';
  const feedText = `Sessão iniciada em ${workspaceName} · modo ${modeLabel}.`;
  return { feedText, focusText: greeting, voiceText: greeting };
}

