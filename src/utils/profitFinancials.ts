import type { Workspace } from '../types/diario.ts';
import {
  getCustoContrato,
  getModoCusto,
  getTickSize,
  getValorPonto,
  resolveBaseTicker,
  roundHalfUp,
} from './tradingMath.ts';

export function getTickMoney(ws: Partial<Workspace> | null | undefined, ativo: string): number | null {
  const tick = getTickSize(ws, ativo);
  const vpt = getValorPonto(ws, ativo);
  if (tick == null || vpt == null || tick <= 0 || vpt <= 0) return null;
  return roundHalfUp(tick * vpt, 4);
}

export function maxPlausibleFeeCt(ativoBase: string, tickMoney?: number | null): number {
  const b = (ativoBase || '').toUpperCase().trim();
  if (b === 'WDO') return 8.0;
  if (b === 'DOL') return 40.0;
  if (b === 'WIN') return 1.8;
  if (b === 'IND') return 10.0;
  return tickMoney && tickMoney > 0 ? roundHalfUp(tickMoney * 1.6, 2) : 10.0;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Recovers the exact B3 Last Trade price (P_Last) from Medio_Boleta and Res. Aberto,
 * eliminating Bid/Ask spread error both before and after partials/re-additions:
 *   Bruto_Boleta = snap_tick_money(Res. Aberto + q * 0.5 * taxa_profit_rt)
 *   P_Last = Medio_Boleta +/- Bruto_Boleta / (q * valor_ponto)
 *
 * When `feeCtHint` is not yet known (e.g., first trade of the session), automatically tests
 * live openFeeSamples and standard Profit Pro round-turn fees so larger lots (3..8+ ctrs)
 * still unwrap onto the exact B3 tick inside [Bid, Ask].
 */
export function inferLastPriceFromBoleta(params: {
  curMedio: number | null | undefined;
  resAberto: number | null | undefined;
  qty: number;
  side: 'COMPRA' | 'VENDA' | null | undefined;
  bid?: number | null;
  ask?: number | null;
  ativo?: string;
  ws?: Partial<Workspace> | null;
  feeCtHint?: number | null;
  openFeeSamples?: number[] | null;
}): number | null {
  const { curMedio, resAberto, qty, side, bid, ask, ativo = 'WDO', ws, feeCtHint, openFeeSamples } = params;
  if (curMedio == null || resAberto == null || (side !== 'COMPRA' && side !== 'VENDA')) {
    return null;
  }
  const q = Math.floor(Number(qty) || 0);
  if (q < 1) return null;

  const atBase = resolveBaseTicker(ws, ativo) || 'WDO';
  const tick = getTickSize(ws, atBase);
  const vpt = getValorPonto(ws, atBase);
  const tickM = getTickMoney(ws, atBase);
  if (!tick || !vpt || !tickM) return null;

  const hasValidBook = bid != null && ask != null && ask >= bid && ask - bid <= 6 * tick + 1e-6;
  const maxFee = maxPlausibleFeeCt(atBase, tickM);
  const cleanSamples = (openFeeSamples ?? []).filter((f) => Number.isFinite(f) && f >= 0 && f <= maxFee);
  const sampleMed = cleanSamples.length > 0 ? median(cleanSamples) : null;
  const explicitHint = feeCtHint ?? (Number(ws?.profit_taxa_sim_ct ?? 0) > 0 ? Number(ws?.profit_taxa_sim_ct) : null);

  const stdFees = atBase === 'WDO' || atBase === 'DOL' ? [50 / 11, 2.5, 25 / 11, 0] : [0.5, 0.54, 0.25, 0];
  const candidates: number[] = [];
  if (explicitHint != null && Number.isFinite(explicitHint) && explicitHint >= 0) {
    candidates.push(explicitHint);
  }
  if (sampleMed != null) {
    candidates.push(sampleMed);
  }
  if (candidates.length === 0) {
    candidates.push(...stdFees);
  } else if (!candidates.includes(0)) {
    candidates.push(0);
  }

  let bestSnap: number | null = null;
  let bestScore = Infinity;

  for (let idx = 0; idx < candidates.length; idx++) {
    const feeRt = candidates[idx];
    const gRaw = Number(resAberto) + q * 0.5 * feeRt;
    const brutoBol = Math.round(gRaw / tickM) * tickM;
    const resid = Math.abs(gRaw - brutoBol);
    const ptsBol = brutoBol / (q * vpt);
    const pEst = side === 'COMPRA' ? Number(curMedio) + ptsBol : Number(curMedio) - ptsBol;
    const pSnap = Math.round(pEst / tick) * tick;
    if (pSnap <= 0) continue;

    if (hasValidBook && bid != null && ask != null) {
      const tol = Math.max(2 * tick, ask - bid + tick);
      if (pSnap < bid - tol || pSnap > ask + tol) continue;
    }

    const inBook = hasValidBook && bid != null && ask != null && pSnap >= bid - 1e-6 && pSnap <= ask + 1e-6;
    const score = resid + (inBook ? 0 : 0.35) + idx * 0.02;
    if (score < bestScore) {
      bestScore = score;
      bestSnap = pSnap;
    }
  }

  if (bestSnap == null) return null;
  return Number(bestSnap.toFixed(4));
}

/**
 * Picks a valid tick-aligned fallback market price from Bid/Ask when P_Last cannot be
 * inferred from Res. Aberto (e.g. during close-debounce or auction frames).
 * Never invents an off-tick midpoint (like 5081.25 on 0.50-tick WDO).
 */
export function pickTickAlignedFallbackPrice(params: {
  bid?: number | null;
  ask?: number | null;
  side?: 'COMPRA' | 'VENDA' | null;
  ativo?: string;
  ws?: Partial<Workspace> | null;
}): number | null {
  const { bid, ask, side, ativo = 'WDO', ws } = params;
  const atBase = resolveBaseTicker(ws, ativo) || 'WDO';
  const tick = getTickSize(ws, atBase);
  if (!tick || tick <= 0) return bid ?? ask ?? null;

  if (bid != null && ask != null && Number.isFinite(bid) && Number.isFinite(ask)) {
    // Reject crossed or wildly spread auction books (e.g. Bid 5351 / Ask 4949 at B3 open uncross)
    if (ask < bid || ask - bid > Math.max(4 * tick, bid * 0.002)) {
      return null;
    }
    const chosen = side === 'VENDA' ? ask : bid;
    return Number((Math.round(chosen / tick) * tick).toFixed(4));
  }
  const single = bid ?? ask;
  if (single != null && Number.isFinite(single) && single > 0) {
    return Number((Math.round(single / tick) * tick).toFixed(4));
  }
  return null;
}

export type LiveLastPriceSource =
  | 'DIRECT_CONFIRMED'
  | 'DIRECT_LAST'
  | 'BOLETA_INFERRED'
  | 'BOOK_FALLBACK'
  | 'PREVIOUS'
  | 'NONE';

/**
 * Cross-validates the optional direct LAST ROI reading against the mathematically inferred
 * boleta Last price (Medio + Res. Aberto), the Bid/Ask book, and the asset's tick grid.
 * Guarantees zero Bid/Ask spread inflation when LAST is configured and guards against
 * off-tick or out-of-book OCR glitches on either ROI.
 */
export function resolveLiveLastPrice(params: {
  directLast?: number | null;
  /** True when directLast comes from a verified real-time feed (e.g. Profit Pro RTD) rather than OCR. */
  directTrusted?: boolean;
  boletaLast?: number | null;
  bid?: number | null;
  ask?: number | null;
  side?: 'COMPRA' | 'VENDA' | null;
  refPrice?: number | null;
  lastValidPrice?: number | null;
  ativo?: string;
  ws?: Partial<Workspace> | null;
}): { price: number | null; source: LiveLastPriceSource } {
  const {
    directLast,
    directTrusted = false,
    boletaLast,
    bid,
    ask,
    side,
    refPrice,
    lastValidPrice,
    ativo = 'WDO',
    ws,
  } = params;
  const atBase = resolveBaseTicker(ws, ativo) || 'WDO';
  const tick = getTickSize(ws, atBase);
  const hasValidBook =
    bid != null &&
    ask != null &&
    Number.isFinite(bid) &&
    Number.isFinite(ask) &&
    ask >= bid &&
    (tick == null || tick <= 0 || ask - bid <= 6 * tick + 1e-6);

  const distToBook = (px: number): number => {
    if (!hasValidBook || bid == null || ask == null) return 0;
    if (px < bid) return bid - px;
    if (px > ask) return px - ask;
    return 0;
  };

  // Validate and snap directLast to the asset's tick grid & plausible range
  let cleanDirect: number | null = null;
  if (directLast != null && Number.isFinite(directLast) && directLast > 0) {
    const anchor = refPrice ?? lastValidPrice ?? boletaLast ?? null;
    const rangeOk =
      anchor == null ||
      !Number.isFinite(anchor) ||
      anchor <= 0 ||
      Math.abs(directLast - anchor) <= Math.max(120, anchor * 0.04);

    if (rangeOk) {
      let snapped = directLast;
      let onTickGrid = true;
      if (tick != null && tick > 0) {
        snapped = Number((Math.round(directLast / tick) * tick).toFixed(4));
        const offTick = Math.abs(directLast - snapped);
        onTickGrid = offTick <= Math.max(0.06, tick * 0.18);
      }
      if (onTickGrid && snapped > 0) {
        let bookOk = true;
        if (!directTrusted && hasValidBook && bid != null && ask != null && tick != null && tick > 0) {
          const tol = Math.max(2 * tick, ask - bid + tick);
          bookOk = snapped >= bid - tol - 1e-6 && snapped <= ask + tol + 1e-6;
        }
        if (bookOk) {
          cleanDirect = snapped;
        }
      }
    }
  }

  const cleanBoleta =
    boletaLast != null && Number.isFinite(boletaLast) && boletaLast > 0 ? Number(boletaLast.toFixed(4)) : null;

  if (directTrusted && cleanDirect != null) {
    const t = tick != null && tick > 0 ? tick : 0.5;
    if (cleanBoleta != null && Math.abs(cleanDirect - cleanBoleta) <= t + 1e-6) {
      return { price: cleanDirect, source: 'DIRECT_CONFIRMED' };
    }
    return { price: cleanDirect, source: 'DIRECT_LAST' };
  }

  if (cleanDirect != null && cleanBoleta != null) {
    const diff = Math.abs(cleanDirect - cleanBoleta);
    const t = tick != null && tick > 0 ? tick : 0.5;
    if (diff <= t + 1e-6) {
      return { price: cleanDirect, source: 'DIRECT_CONFIRMED' };
    }
    if (diff <= 3 * t + 1e-6) {
      if (hasValidBook) {
        const dDirect = distToBook(cleanDirect);
        const dBoleta = distToBook(cleanBoleta);
        // Allow 1-tick fast prints outside lagging Bid/Ask; only demote if > 1 tick outside book
        if (dBoleta === 0 && dDirect > t + 1e-6) {
          return { price: cleanBoleta, source: 'BOLETA_INFERRED' };
        }
      }
      return { price: cleanDirect, source: 'DIRECT_LAST' };
    }
    // Larger divergence (> 3 ticks): arbitrate using book proximity, then continuity with lastValidPrice
    if (hasValidBook) {
      const dDirect = distToBook(cleanDirect);
      const dBoleta = distToBook(cleanBoleta);
      if (dBoleta + 1e-6 < dDirect) {
        return { price: cleanBoleta, source: 'BOLETA_INFERRED' };
      }
      if (dDirect + 1e-6 < dBoleta) {
        return { price: cleanDirect, source: 'DIRECT_LAST' };
      }
    }
    if (lastValidPrice != null && Number.isFinite(lastValidPrice) && lastValidPrice > 0) {
      const jDirect = Math.abs(cleanDirect - lastValidPrice);
      const jBoleta = Math.abs(cleanBoleta - lastValidPrice);
      if (jBoleta + 1e-6 < jDirect) {
        return { price: cleanBoleta, source: 'BOLETA_INFERRED' };
      }
    } else if (refPrice != null && Number.isFinite(refPrice) && refPrice > 0) {
      // Entry frame (no prior tick yet): reject stale cross-screen LAST OCR that sits farther
      // from the boleta's own Médio than the same-frame boleta-inferred price.
      const dDirectRef = Math.abs(cleanDirect - refPrice);
      const dBoletaRef = Math.abs(cleanBoleta - refPrice);
      if (dBoletaRef + 1e-6 < dDirectRef) {
        return { price: cleanBoleta, source: 'BOLETA_INFERRED' };
      }
    }
    return { price: cleanDirect, source: 'DIRECT_LAST' };
  }

  if (cleanDirect != null) {
    return { price: cleanDirect, source: 'DIRECT_LAST' };
  }
  if (cleanBoleta != null) {
    return { price: cleanBoleta, source: 'BOLETA_INFERRED' };
  }

  const bookFallback = pickTickAlignedFallbackPrice({ bid, ask, side, ativo, ws });
  if (bookFallback != null) {
    return { price: bookFallback, source: 'BOOK_FALLBACK' };
  }
  if (lastValidPrice != null && Number.isFinite(lastValidPrice) && lastValidPrice > 0) {
    return { price: Number(lastValidPrice.toFixed(4)), source: 'PREVIOUS' };
  }
  return { price: null, source: 'NONE' };
}

/**
 * Autodetects Profit Pro's embedded round-turn fee per contract while the trade is OPEN
 * and BEFORE any partial exit:
 *   Res. Aberto = Bruto_Aberto(Last) - q * taxa_um_lado => taxa_rt = 2 * taxa_um_lado
 */
export function estimateOpenProfitFeeCt(params: {
  resAberto: number | null | undefined;
  qty: number;
  medio?: number | null;
  directLast?: number | null;
  bid?: number | null;
  ask?: number | null;
  side?: 'COMPRA' | 'VENDA' | null;
  ativo?: string;
  ws?: Partial<Workspace> | null;
  priorFeeCt?: number | null;
}): number | null {
  const { resAberto, qty, medio, directLast, bid, ask, side, ativo = 'WDO', ws, priorFeeCt } = params;
  if (resAberto == null || !Number.isFinite(resAberto)) return null;
  const q = Math.floor(Number(qty) || 0);
  if (q < 1) return null;

  const atBase = resolveBaseTicker(ws, ativo) || 'WDO';
  const tick = getTickSize(ws, atBase);
  const vpt = getValorPonto(ws, atBase);
  const tickM = getTickMoney(ws, atBase);
  if (!tick || !vpt || !tickM) return null;

  const maxFee = maxPlausibleFeeCt(atBase, tickM);

  const minNonZeroFee = atBase === 'WDO' || atBase === 'DOL' ? 1.25 : 0.08;
  const isPlausibleSampleFee = (f: number): boolean => f < 0.04 || (f >= minNonZeroFee && f <= maxFee);

  // Path 0: Exact directLast + Medio available -> eliminates Bid/Ask spread ambiguity completely
  if (
    medio != null &&
    directLast != null &&
    Number.isFinite(directLast) &&
    directLast > 0 &&
    (side === 'COMPRA' || side === 'VENDA')
  ) {
    const snappedDirect = Math.round(directLast / tick) * tick;
    const onTick = Math.abs(directLast - snappedDirect) <= Math.max(0.06, tick * 0.18);
    const bookConsistent =
      bid == null ||
      ask == null ||
      ask < bid ||
      ask - bid > 4 * tick + 1e-6 ||
      (snappedDirect >= bid - tick - 1e-6 && snappedDirect <= ask + tick + 1e-6);
    if (onTick && bookConsistent) {
      const rawG = (side === 'COMPRA' ? snappedDirect - medio : medio - snappedDirect) * q * vpt;
      const gSnap = Math.round(rawG / tickM) * tickM;
      if (Math.abs(rawG - gSnap) <= Math.max(0.06, tickM * 0.05)) {
        const feeRt = 2 * ((gSnap - resAberto) / q);
        if (feeRt >= -0.05 && feeRt <= maxFee) {
          const norm = feeRt < 0.04 ? 0 : Number(feeRt.toFixed(4));
          if (isPlausibleSampleFee(norm)) {
            return norm;
          }
        }
      }
    }
  }

  // Path 1: Medio + Bid/Ask available -> works for any lot size
  if (
    medio != null &&
    bid != null &&
    ask != null &&
    (side === 'COMPRA' || side === 'VENDA') &&
    ask >= bid &&
    ask - bid <= 3 * tick + 1e-6
  ) {
    const bGrid = Math.round(bid / tick) * tick;
    const aGrid = Math.round(ask / tick) * tick;
    const primaryPx: number[] = [];
    for (let p = bGrid; p <= aGrid + 1e-6; p += tick) {
      primaryPx.push(Number(p.toFixed(4)));
    }
    const extraPx = [Number((bGrid - tick).toFixed(4)), Number((aGrid + tick).toFixed(4))];

    const candidatesFor = (pxList: number[]): number[] => {
      const set = new Set<number>();
      for (const px of pxList) {
        const rawG = (side === 'COMPRA' ? px - medio : medio - px) * q * vpt;
        const gSnap = Math.round(rawG / tickM) * tickM;
        const feeRt = 2 * ((gSnap - resAberto) / q);
        if (feeRt >= -0.05 && feeRt <= maxFee) {
          const norm = feeRt < 0.04 ? 0 : Number(feeRt.toFixed(4));
          if (isPlausibleSampleFee(norm)) {
            set.add(norm);
          }
        }
      }
      return [...set].sort((a, b) => a - b);
    };

    let valid = candidatesFor(primaryPx);
    if (valid.length === 0) valid = candidatesFor(extraPx);
    if (valid.length === 1) return valid[0];
    if (valid.length > 1) {
      const ref = priorFeeCt ?? (atBase === 'WDO' ? 50 / 11 : 0);
      return valid.reduce((best, cur) => (Math.abs(cur - ref) < Math.abs(best - ref) ? cur : best));
    }
  }

  // Path 2: q == 1 without Medio/Bid/Ask
  if (q === 1 && tickM >= 1) {
    const gCeil = Math.ceil((resAberto - 0.03) / tickM) * tickM;
    const feeRt = 2 * Math.max(0, gCeil - resAberto);
    if (feeRt <= maxFee) {
      const norm = feeRt < 0.04 ? 0 : Number(feeRt.toFixed(4));
      return isPlausibleSampleFee(norm) ? norm : null;
    }
  }
  return null;
}

export interface ResolvedTradeFinancials {
  qtd: number;
  resPontos: number;
  resBruto: number;
  custos: number;
  resLiquido: number;
  modoCustoUsado: 'auto' | 'workspace' | 'profit';
  custoFonte: string;
  feeDetectSource: string;
  feeTrusted: boolean;
  profitDeltaDia: number;
  profitCustoDetectado: number;
  profitTaxaCt: number;
  wsTaxaCt: number;
}

/**
 * 2-layer unified financial engine ported from POC profit_import.py:
 *  1. Universal technical layer: unwraps Profit Pro's embedded fee -> pure gross snapped to tick money & exact points.
 *  2. Workspace financial layer: applies `auto`, `workspace` fixed cost, or `profit` 1:1 mirror.
 */
export function resolveTradeFinancials(params: {
  deltaResDia: number;
  qtd: number;
  ativo?: string;
  ws?: Partial<Workspace> | null;
  sensorBruto?: number | null;
  openFeeSamples?: number[] | null;
  priorFeeCt?: number | null;
}): ResolvedTradeFinancials {
  const { deltaResDia, qtd, ativo = 'WDO', ws, sensorBruto, openFeeSamples, priorFeeCt } = params;
  const liqProfit = roundHalfUp(Number(deltaResDia), 2);
  let q = Math.max(1, Math.floor(Number(qtd) || 1));
  const atBase = resolveBaseTicker(ws, ativo) || 'WDO';
  const vpt = getValorPonto(ws, atBase) ?? 10;
  const tickM = getTickMoney(ws, atBase);
  const maxFee = maxPlausibleFeeCt(atBase, tickM);
  const overrideFee = Number(ws?.profit_taxa_sim_ct ?? 0) || 0;
  const minNonZeroFee = atBase === 'WDO' || atBase === 'DOL' ? 1.25 : 0.08;

  const cleanSamples = (openFeeSamples ?? [])
    .filter((s) => Number.isFinite(s) && s >= -0.02 && s <= maxFee)
    .map((s) => (s < 0.04 ? 0 : Number(s.toFixed(4))))
    .filter((s) => s === 0 || s >= minNonZeroFee);

  let feeEst: number | null = null;
  let feeSource = 'FALLBACK';

  if (overrideFee > 0) {
    feeEst = overrideFee;
    feeSource = 'MANUAL_OVERRIDE';
  } else if (cleanSamples.length >= 2) {
    feeEst = median(cleanSamples);
    feeSource = 'OPEN_RA_MEDIAN';
  } else if (cleanSamples.length === 1) {
    feeEst = cleanSamples[0];
    feeSource = 'OPEN_RA_SINGLE';
  }

  let resBruto: number | null = null;

  if (tickM && tickM > 0) {
    const stdFees = atBase === 'WDO' || atBase === 'DOL' ? [50 / 11, 2.5, 25 / 11, 0] : [0.5, 0.54, 0.25, 0];
    const knownRefFees = [
      ...(priorFeeCt != null && Number.isFinite(priorFeeCt) ? [priorFeeCt] : []),
      ...stdFees,
    ];

    // 0) Missed-contract recovery (e.g. rapid scale-in + partial inside 150ms where OCR saw 6V instead of 7V):
    // When Δ Res. do Dia clearly carries an embedded fractional fee (non-zero remainder vs tickM) AND the
    // observed contract count `q` breaks the tick-money grid against the known Profit fee (err > 0.14),
    // check if a UNIQUE qTry in [q+1 .. q+3] snaps cleanly to the exact tick grid (err <= 0.05).
    const snapZeroLiq = Math.round(liqProfit / tickM) * tickM;
    const liqHasEmbeddedFee = Math.abs(liqProfit - snapZeroLiq) > 0.05;
    if (liqHasEmbeddedFee) {
      const recoveryFee =
        overrideFee > 0
          ? overrideFee
          : feeEst != null && cleanSamples.length >= 2
            ? feeEst
            : priorFeeCt != null && Number.isFinite(priorFeeCt) && priorFeeCt >= 0.3
              ? priorFeeCt
              : atBase === 'WDO' || atBase === 'DOL'
                ? 50 / 11
                : null;
      if (recoveryFee != null && recoveryFee >= 0.3 && recoveryFee <= maxFee) {
        const gRawCur = liqProfit + q * recoveryFee;
        const gSnapCur = Math.round(gRawCur / tickM) * tickM;
        const curErr = Math.abs(gRawCur - gSnapCur);
        // Only try upward recovery when the current q is clearly inconsistent with the tick-money grid
        if (curErr > Math.max(0.14, 0.035 * q)) {
          const matches: Array<{ qTry: number; gSnap: number; err: number }> = [];
          for (let add = 1; add <= 3; add++) {
            const qTry = q + add;
            const gRawTry = liqProfit + qTry * recoveryFee;
            const gSnapTry = Math.round(gRawTry / tickM) * tickM;
            const errTry = Math.abs(gRawTry - gSnapTry);
            if (gSnapTry >= liqProfit - 0.05 && errTry <= Math.max(0.05, 0.012 * qTry)) {
              matches.push({ qTry, gSnap: gSnapTry, err: errTry });
            }
          }
          if (matches.length === 1) {
            q = matches[0].qTry;
            resBruto = roundHalfUp(matches[0].gSnap, 2);
            feeSource = 'FEE_RECOVERED_QTD';
          }
        }
      }
    }

    const exactRefTol = Math.max(0.03, 0.008 * q);
    let bestExactRefErr = Infinity;
    for (const refFee of knownRefFees) {
      const gRawRef = liqProfit + q * refFee;
      const gSnapRef = Math.round(gRawRef / tickM) * tickM;
      if (gSnapRef >= liqProfit - 0.05) {
        const refErr = Math.abs(gRawRef - gSnapRef);
        if (refErr <= exactRefTol && refErr < bestExactRefErr) {
          bestExactRefErr = refErr;
        }
      }
    }
    const hasExactRefFit = Number.isFinite(bestExactRefErr);

    const hasCleanRefFit = knownRefFees.some((refFee) => {
      const gRawRef = liqProfit + q * refFee;
      const gSnapRef = Math.round(gRawRef / tickM) * tickM;
      return gSnapRef >= liqProfit - 0.05 && Math.abs(gRawRef - gSnapRef) <= Math.max(0.12, 0.03 * q);
    });

    // 1) Measured fee or override -> snap gross to tick money (reject noisy OCR samples when a verified/standard fee fits cleanly)
    if (resBruto == null && feeEst != null) {
      const feeVal = feeEst;
      const gRaw = liqProfit + q * feeVal;
      let gSnap = Math.round(gRaw / tickM) * tickM;
      if (gSnap < liqProfit - 0.05) gSnap += tickM;

      const snapErr = Math.abs(gRaw - gSnap);
      let nearestRefFee = knownRefFees[0] ?? feeVal;
      let minRefDist = Infinity;
      for (const rf of knownRefFees) {
        const d = Math.abs(feeVal - rf);
        if (d < minRefDist) {
          minRefDist = d;
          nearestRefFee = rf;
        }
      }
      const gRawNearestRef = liqProfit + q * nearestRefFee;
      const gSnapNearestRef = Math.round(gRawNearestRef / tickM) * tickM;
      const nearestRefErr =
        gSnapNearestRef >= liqProfit - 0.05 ? Math.abs(gRawNearestRef - gSnapNearestRef) : Infinity;

      const failsExactGridVsRef =
        cleanSamples.length < 3 &&
        hasExactRefFit &&
        (snapErr > Math.max(0.06, bestExactRefErr * 3) ||
          (minRefDist <= 0.35 && nearestRefErr > exactRefTol));
      const isNoisySample =
        feeSource !== 'MANUAL_OVERRIDE' &&
        hasCleanRefFit &&
        (snapErr > Math.max(0.18, 0.05 * q) ||
          failsExactGridVsRef ||
          (feeSource === 'OPEN_RA_SINGLE' && minRefDist > 0.35) ||
          (cleanSamples.length < 3 && minRefDist > 0.5));

      if (isNoisySample) {
        feeEst = null;
        feeSource = 'FALLBACK';
      } else {
        if (sensorBruto != null && feeSource === 'OPEN_RA_SINGLE') {
          const gSens = Math.round(sensorBruto / tickM) * tickM;
          if (Math.abs(gSnap - gSens) > Math.max(2, q) * tickM) {
            for (const step of [0, -1, 1, -2, 2]) {
              const gTry = gSens + step * tickM;
              const fTry = (gTry - liqProfit) / q;
              if (fTry >= -0.03 && fTry <= maxFee && Math.abs(fTry - feeVal) <= 1.5) {
                gSnap = gTry;
                break;
              }
            }
          }
        }
        resBruto = roundHalfUp(gSnap, 2);
      }
    }

    // 2) Learned workspace fee
    if (resBruto == null && priorFeeCt != null && Number.isFinite(priorFeeCt)) {
      const gRaw = liqProfit + q * priorFeeCt;
      const gSnap = Math.round(gRaw / tickM) * tickM;
      if (gSnap >= liqProfit - 0.05 && Math.abs(gRaw - gSnap) <= Math.max(0.14, 0.035 * q)) {
        if (sensorBruto == null || Math.abs(gSnap - sensorBruto) <= Math.max(2 * tickM, q * tickM * 1.5)) {
          resBruto = roundHalfUp(gSnap, 2);
          feeSource = 'WS_LEARNED_FEE';
        }
      }
    }

    // 3) Sensor anchored (Medio x Bid/Ask) — only beat DEFAULT_FEE_SNAP when implied fee
    //    matches a known/standard fee cleanly (<= R$0.06/ct). Otherwise keep as fallback after Step 4
    //    so lagging Res. Aberto on fast closes never overrides exact Profit fee unwrapping.
    let looseSensorG: number | null = null;
    if (resBruto == null && sensorBruto != null) {
      const gSens = Math.round(sensorBruto / tickM) * tickM;
      const knownRefs = [priorFeeCt, ...stdFees].filter(
        (r): r is number => r != null && Number.isFinite(r)
      );
      let bestExactG: number | null = null;
      let bestExactScore = Infinity;
      let bestLooseG: number | null = null;
      let bestLooseScore = Infinity;
      for (const step of [0, -1, 1, -2, 2]) {
        const gTry = roundHalfUp(gSens + step * tickM, 2);
        const fTry = (gTry - liqProfit) / q;
        if (fTry >= -0.03 && fTry <= maxFee) {
          const fc = Math.max(0, fTry);
          const minRef = knownRefs.reduce((m, kr) => Math.min(m, Math.abs(fc - kr)), 1);
          const snapBonus = minRef <= 0.06 ? 0 : 0.4 + minRef * 0.15;
          const score = Math.abs(step) * 0.5 + snapBonus;
          if (minRef <= 0.06 && score < bestExactScore) {
            bestExactScore = score;
            bestExactG = gTry;
          }
          if (score < bestLooseScore) {
            bestLooseScore = score;
            bestLooseG = gTry;
          }
        }
      }
      if (bestExactG != null) {
        resBruto = bestExactG;
        feeSource = 'SENSOR_ANCHORED';
      } else if (bestLooseG != null) {
        looseSensorG = bestLooseG;
      }
    }

    // 4) Pure Δ Res. do Dia fallback without altering q
    if (resBruto == null) {
      const snap0 = Math.round(liqProfit / tickM) * tickM;
      if (Math.abs(liqProfit - snap0) <= 0.04) {
        resBruto = roundHalfUp(snap0, 2);
        feeSource = 'EXACT_TICK_ZERO_FEE';
      } else {
        const defaultFees = atBase === 'WDO' || atBase === 'DOL' ? [50 / 11, 2.5, 25 / 11] : [0.5, 0.54, 0.25];
        for (const fTry of defaultFees) {
          if (fTry > maxFee) continue;
          const gRaw = liqProfit + q * fTry;
          const gSnap = Math.round(gRaw / tickM) * tickM;
          if (gSnap >= liqProfit - 0.04 && Math.abs(gRaw - gSnap) <= Math.max(0.12, 0.03 * q)) {
            resBruto = roundHalfUp(gSnap, 2);
            feeSource = 'DEFAULT_FEE_SNAP';
            break;
          }
        }
      }
    }

    // 5) Loose sensor-anchored fallback if neither known fee nor default fee matched (custom broker fee)
    if (resBruto == null && looseSensorG != null) {
      resBruto = looseSensorG;
      feeSource = 'SENSOR_ANCHORED';
    }
  }

  if (resBruto == null) {
    resBruto = liqProfit;
    feeSource = 'RAW_LIQ_FALLBACK';
  }

  let profitCusto = roundHalfUp(Math.max(0, resBruto - liqProfit), 2);
  if (profitCusto < 0.04) {
    profitCusto = 0;
    if (tickM && Math.abs(resBruto - liqProfit) < 0.04) {
      resBruto = liqProfit;
    }
  }
  const profitTaxaCt = Number((profitCusto / q).toFixed(4));
  const resPontos = roundHalfUp(resBruto / (q * vpt), 2);

  const knownStdFees = atBase === 'WDO' || atBase === 'DOL' ? [0, 50 / 11, 2.5, 25 / 11] : [0, 0.5, 0.54, 0.25];
  if (feeEst != null) knownStdFees.unshift(feeEst);
  const minFeeDevTotal = knownStdFees.reduce((m, kf) => Math.min(m, Math.abs(profitCusto - q * kf)), Infinity);
  const feeTrusted =
    feeSource === 'EXACT_TICK_ZERO_FEE' ||
    feeSource === 'DEFAULT_FEE_SNAP' ||
    (feeSource === 'FEE_RECOVERED_QTD' && minFeeDevTotal <= Math.max(0.08, 0.02 * q)) ||
    (feeSource === 'OPEN_RA_MEDIAN' && cleanSamples.length >= 3 && minFeeDevTotal <= Math.max(0.08, 0.02 * q)) ||
    (['SENSOR_ANCHORED', 'OPEN_RA_SINGLE', 'WS_LEARNED_FEE'].includes(feeSource) && minFeeDevTotal <= 0.06);

  const wsTaxaCt = getCustoContrato(ws, atBase);
  const wsCusto = roundHalfUp(q * wsTaxaCt, 2);
  const wsLiquido = roundHalfUp(resBruto - wsCusto, 2);
  const modo = getModoCusto(ws);

  let custos: number;
  let resLiquido: number;
  let custoFonte: string;

  if (modo === 'workspace') {
    custos = wsCusto;
    resLiquido = wsLiquido;
    custoFonte = 'WORKSPACE_FORCADO';
  } else if (modo === 'profit') {
    custos = profitCusto;
    resLiquido = liqProfit;
    custoFonte = 'PROFIT_1TO1';
  } else if (profitCusto >= 0.05) {
    custos = profitCusto;
    resLiquido = liqProfit;
    custoFonte = 'AUTO_PROFIT';
  } else {
    custos = wsCusto;
    resLiquido = wsLiquido;
    custoFonte = 'AUTO_WORKSPACE';
  }

  return {
    qtd: q,
    resPontos,
    resBruto,
    custos,
    resLiquido,
    modoCustoUsado: modo,
    custoFonte,
    feeDetectSource: feeSource,
    feeTrusted,
    profitDeltaDia: liqProfit,
    profitCustoDetectado: profitCusto,
    profitTaxaCt,
    wsTaxaCt,
  };
}

/**
 * Picks Res. do Dia baseline prior to entry using rollback >= 1.5s inside confirmed flat history.
 */
export function pickPreEntryResDia(
  flatRdHistory: Array<{ ms: number; value: number }>,
  entryMs: number,
  minValidMs?: number | null
): { value: number | null; source: 'FLAT_PRE_1.5S' | 'FLAT_RECENT' | null } {
  const valid =
    minValidMs != null && Number.isFinite(minValidMs)
      ? flatRdHistory.filter((item) => item.ms >= minValidMs)
      : flatRdHistory;
  if (valid.length === 0) return { value: null, source: null };
  const pre = valid.filter((item) => item.ms <= entryMs - 1500);
  if (pre.length > 0) {
    return { value: pre[pre.length - 1].value, source: 'FLAT_PRE_1.5S' };
  }
  return { value: valid[valid.length - 1].value, source: 'FLAT_RECENT' };
}

/**
 * POC rule: verbal exit announcements ("vou zerar", "zerando") only count as HESITACAO_SAIDA
 * if the position stays open longer than 6 seconds afterwards.
 */
export function evaluateExitHesitation(
  announcedMs: number | null | undefined,
  closedMs: number
): 'HESITACAO_SAIDA' | 'SAIDA_DECIDIDA_VOZ' | null {
  if (announcedMs == null || !Number.isFinite(announcedMs)) return null;
  return closedMs - announcedMs > 6000 ? 'HESITACAO_SAIDA' : 'SAIDA_DECIDIDA_VOZ';
}
