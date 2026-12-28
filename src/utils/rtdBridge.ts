import type { FichaTecnica, Workspace } from '../types/diario.ts';
import { DEFAULT_ATIVO_FATOR_B3 } from '../types/diario.ts';
import { resolveBaseTicker } from './tradingMath.ts';

export const DEFAULT_RTD_BRIDGE_URL = 'http://127.0.0.1:8765/rtd';
export const DEFAULT_PROFIT_EXPORTS_URL = 'http://127.0.0.1:8765/profit-exports';
export const DEFAULT_PROFIT_AUDIT_URL = 'http://127.0.0.1:8765/profit-audit';
export const DEFAULT_PROFIT_UIA_URL = 'http://127.0.0.1:8765/profit-uia';
export const DEFAULT_HF_MONITORS_URL = 'http://127.0.0.1:8765/hf-monitors';
export const DEFAULT_HF_CONFIG_URL = 'http://127.0.0.1:8765/hf-config';
export const DEFAULT_HF_FRAMES_URL = 'http://127.0.0.1:8765/hf-frames';
export const DEFAULT_BUNDLE_CONFIG_URL = 'http://127.0.0.1:8765/bundle-config';
export const DEFAULT_BUNDLE_STATUS_URL = 'http://127.0.0.1:8765/bundle-status';
export const DEFAULT_BUNDLE_POP_URL = 'http://127.0.0.1:8765/bundle-pop';
export const DEFAULT_BUNDLE_PROBE_URL = 'http://127.0.0.1:8765/bundle-probe';
export const TURBO_IDLE_HZ = 30;
export const TURBO_IN_POSITION_HZ = 90;
export const CONNECTOR_VERSION = '1.0.11';

export function computeTurboTargetHz(inPosition: boolean): number {
  return inPosition ? TURBO_IN_POSITION_HZ : TURBO_IDLE_HZ;
}

/**
 * Requires multiple consecutive localhost poll failures before marking the local Windows connector
 * unreachable, preventing a single GC/GIL pause from tearing down live 30/90 Hz capture.
 */
export function shouldMarkBridgeUnreachable(consecutiveFailures: number, threshold = 3): boolean {
  return consecutiveFailures >= Math.max(1, threshold);
}

export interface RtdTickSample {
  tsMs: number;
  ult: number;
}

export interface RtdQuote {
  symbol: string;
  ult: number | null;
  high2s?: number | null;
  low2s?: number | null;
  recentTicks?: RtdTickSample[];
  ocp: number | null;
  ovd: number | null;
  max: number | null;
  min: number | null;
  aju: number | null;
  aja: number | null;
  fec: number | null;
  varPct: number | null;
  varPts: number | null;
  agrSaldo: number | null;
  ptax: number | null;
  hora: string | null;
  isReplay: boolean;
}

export interface RtdBridgePayload {
  ok: boolean;
  source: string;
  tsMs: number;
  quotes: Record<string, RtdQuote>;
  exportWatchDir?: string | null;
}

export interface ProfitExportWatcherPayload {
  ok: boolean;
  watchDir?: string | null;
  latestFile?: {
    name: string;
    mtimeMs: number;
    content: string;
  } | null;
}

export interface ProfitClipboardSnapshot {
  seq: number;
  tsMs: number;
  rowsCount: number;
  content: string;
}

export interface ProfitUiaStatus {
  tested: boolean;
  supported: boolean | null;
  reason?: string;
  windowTitle?: string | null;
  rowsCount?: number;
  lastCheckedMs?: number;
}

export interface ProfitAuditBridgePayload extends ProfitExportWatcherPayload {
  latestClipboard?: ProfitClipboardSnapshot | null;
  uiaStatus?: ProfitUiaStatus | null;
}

export interface ProfitUiaProbePayload {
  ok: boolean;
  supported: boolean;
  reason?: string;
  windowTitle?: string | null;
  rowsCount?: number;
  rowsText?: string | null;
  tsMs?: number;
}

export interface WindowsHfMonitor {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface WindowsHfMonitorsPayload {
  ok: boolean;
  monitors: WindowsHfMonitor[];
  enabled: boolean;
  targetHz: number;
  actualHz: number;
  changesCaptured: number;
  rois: Record<string, { left: number; top: number; width: number; height: number }>;
}

export interface WindowsHfFrameItem {
  seq: number;
  tsMs: number;
  kind: 'ultimo' | 'res_aberto';
  hash: string;
  width: number;
  height: number;
  rgbaB64: string;
}

export interface WindowsHfFramesPayload {
  ok: boolean;
  enabled: boolean;
  targetHz: number;
  actualHz: number;
  latestSeq: number;
  changesCaptured: number;
  frames: WindowsHfFrameItem[];
}

export type WindowsBundleRoiKind = 'qtd' | 'medio' | 'res_aberto' | 'res_dia' | 'ultimo';

export interface WindowsBundleRawFrame {
  tsMs: number;
  hash: string;
  width: number;
  height: number;
  rgbaB64: string;
}

export interface WindowsBundleStatusPayload {
  ok: boolean;
  enabled: boolean;
  phase: 'IDLE' | 'IN_POSITION' | 'SETTLING';
  inPosition: boolean;
  side: 'COMPRA' | 'VENDA' | null;
  activeBundleId: number | null;
  startedMs: number | null;
  lastClosedMs: number | null;
  sealedCount: number;
  actualHz: number;
  targetHz: number;
  capturedFrames: number;
  roisCount: number;
  connectorVersion?: string;
  lastError?: string | null;
  lastDetectedSide?: 'COMPRA' | 'VENDA' | null;
  lastBuyPx?: number;
  lastRedPx?: number;
  lastBrightPx?: number;
  idleBrightBaseline?: number | null;
  lastQtdRect?: { left: number; top: number; width: number; height: number } | null;
}

export interface WindowsSealedBundlePayload {
  bundleId: number;
  side: 'COMPRA' | 'VENDA';
  startedMs: number;
  closedMs: number;
  rdBefore: WindowsBundleRawFrame[];
  rdAfter: WindowsBundleRawFrame[];
  frames: {
    qtd: WindowsBundleRawFrame[];
    medio: WindowsBundleRawFrame[];
    res_aberto: WindowsBundleRawFrame[];
    ultimo: WindowsBundleRawFrame[];
  };
}

export interface WindowsBundlePopResponse {
  ok: boolean;
  bundle: WindowsSealedBundlePayload | null;
  remaining: number;
}

export interface WindowsBundleProbeItem {
  monitorIndex: number;
  left: number;
  top: number;
  width: number;
  height: number;
  rgbaB64: string;
}

export interface WindowsBundleProbeResponse {
  ok: boolean;
  probes: WindowsBundleProbeItem[];
}

/**
 * Appends a tick to a rolling in-memory buffer (pruning samples older than maxAgeMs).
 */
export function pushRtdTick(
  history: RtdTickSample[],
  ult: number | null | undefined,
  tsMs: number,
  maxAgeMs = 4000
): RtdTickSample[] {
  if (ult == null || !Number.isFinite(ult) || ult <= 0) return history;
  const cutoff = tsMs - Math.max(500, maxAgeMs);
  const pruned = history.filter((item) => item.tsMs >= cutoff);
  const last = pruned[pruned.length - 1];
  if (last && last.ult === ult && tsMs - last.tsMs < 40) {
    return pruned;
  }
  return [...pruned.slice(-119), { tsMs, ult }];
}

/**
 * Returns the observed min/max LAST tick prices within [sinceMs, nowMs],
 * merging optional bridge-side ticks/bounds for sub-100ms wick capture.
 */
export function getRtdPriceBoundsInWindow(params: {
  history: RtdTickSample[];
  sinceMs: number;
  quote?: RtdQuote | null;
  refPrice?: number | null;
  maxDelta?: number;
}): { min: number; max: number; count: number } | null {
  const { history, sinceMs, quote, refPrice, maxDelta = 60 } = params;
  const values: number[] = [];
  const accept = (p: number | null | undefined) => {
    if (p == null || !Number.isFinite(p) || p <= 0) return;
    if (refPrice != null && Number.isFinite(refPrice) && refPrice > 0 && Math.abs(p - refPrice) > maxDelta) {
      return;
    }
    values.push(p);
  };

  for (const item of history) {
    if (item.tsMs >= sinceMs) accept(item.ult);
  }
  if (quote?.recentTicks && Array.isArray(quote.recentTicks)) {
    for (const t of quote.recentTicks) {
      if (t.tsMs >= sinceMs) accept(t.ult);
    }
  }
  if (quote?.ult != null) accept(quote.ult);
  if (quote?.low2s != null) accept(quote.low2s);
  if (quote?.high2s != null) accept(quote.high2s);

  if (values.length === 0) return null;
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i++) {
    if (values[i] < min) min = values[i];
    if (values[i] > max) max = values[i];
  }
  return { min, max, count: values.length };
}

/**
 * Parses a Profit Pro RTD value that may arrive as a number or a Brazilian-formatted string
 * (e.g. "5.040,50", "-1.250", "+0,42%", "#N/D").
 */
export function parseRtdNumber(raw: unknown): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || /^#?(?:n\/?[da]|erro|value|ref|div)/i.test(trimmed) || trimmed === '-' || trimmed === '--') {
    return null;
  }
  let cleaned = trimmed.replace(/[R$%\s]/g, '');
  if (!cleaned) return null;
  // Brazilian format "5.040,50" -> "5040.50"; thousand-only "1.250" -> "1250"
  if (cleaned.includes(',') && cleaned.includes('.')) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function normalizeRecentTicks(raw: unknown): RtdTickSample[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: RtdTickSample[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const ts = parseRtdNumber(rec.tsMs ?? rec.ts_ms ?? rec.t);
    const ult = parseRtdNumber(rec.ult ?? rec.p);
    if (ts != null && ts > 0 && ult != null && ult > 0) {
      out.push({ tsMs: ts, ult });
    }
  }
  return out.length > 0 ? out : undefined;
}

function normalizeQuote(symbolKey: string, raw: Record<string, unknown>): RtdQuote {
  const upperKey = symbolKey.toUpperCase().trim();
  const isReplay =
    Boolean(raw.isReplay ?? raw.is_replay) ||
    /_G_0$/i.test(upperKey) ||
    upperKey.startsWith('[R]');
  return {
    symbol: upperKey,
    ult: parseRtdNumber(raw.ult ?? raw.ULT),
    high2s: parseRtdNumber(raw.high2s ?? raw.high_2s),
    low2s: parseRtdNumber(raw.low2s ?? raw.low_2s),
    recentTicks: normalizeRecentTicks(raw.recentTicks ?? raw.recent_ticks),
    ocp: parseRtdNumber(raw.ocp ?? raw.OCP),
    ovd: parseRtdNumber(raw.ovd ?? raw.OVD),
    max: parseRtdNumber(raw.max ?? raw.MAX),
    min: parseRtdNumber(raw.min ?? raw.MIN),
    aju: parseRtdNumber(raw.aju ?? raw.AJU),
    aja: parseRtdNumber(raw.aja ?? raw.AJA),
    fec: parseRtdNumber(raw.fec ?? raw.FEC),
    varPct: parseRtdNumber(raw.varPct ?? raw.var_pct ?? raw.VAR),
    varPts: parseRtdNumber(raw.varPts ?? raw.var_pts ?? raw.VARPTS),
    agrSaldo: parseRtdNumber(raw.agrSaldo ?? raw.agr_saldo ?? raw.AGRSALDO),
    ptax: parseRtdNumber(raw.ptax ?? raw.PTAX ?? raw.PTAXFUT),
    hora: typeof (raw.hora ?? raw.HOR) === 'string' ? String(raw.hora ?? raw.HOR).trim() || null : null,
    isReplay,
  };
}

export function parseRtdBridgePayload(raw: unknown): RtdBridgePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawQuotes = obj.quotes;
  if (!rawQuotes || typeof rawQuotes !== 'object') return null;

  const quotes: Record<string, RtdQuote> = {};
  for (const [k, v] of Object.entries(rawQuotes as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const upper = k.toUpperCase().trim();
    if (!upper) continue;
    quotes[upper] = normalizeQuote(upper, v as Record<string, unknown>);
  }

  const tsRaw = parseRtdNumber(obj.tsMs ?? obj.ts_ms ?? obj.timestamp);
  return {
    ok: obj.ok !== false,
    source: typeof obj.source === 'string' && obj.source.trim() ? obj.source.trim() : 'PROFIT_RTD',
    tsMs: tsRaw != null && tsRaw > 0 ? tsRaw : Date.now(),
    quotes,
    exportWatchDir:
      typeof obj.exportWatchDir === 'string' && obj.exportWatchDir.trim()
        ? obj.exportWatchDir.trim()
        : null,
  };
}

function quoteHasPrice(q: RtdQuote | undefined): q is RtdQuote {
  return Boolean(q && q.ult != null && Number.isFinite(q.ult) && q.ult > 0);
}

/**
 * Selects the best RTD quote for the workspace's active asset.
 * Supports Profit Pro's Replay (`*_G_0` / `[R] WDOFUT`) and Live (`*_F_0` / `WDOFUT`) tickers.
 */
export function selectRtdQuoteForAsset(
  payload: RtdBridgePayload | null | undefined,
  ativoBase: string,
  preferReplay = false
): { key: string; quote: RtdQuote } | null {
  if (!payload || !payload.quotes) return null;
  const base = (ativoBase || 'WDO').toUpperCase().trim();
  const qMap = payload.quotes;

  const buildCandidates = (ticker: string): string[] => {
    const replayKeys = [`${ticker}FUT_G_0`, `[R] ${ticker}FUT`, `${ticker}_G_0`];
    const liveKeys = [`${ticker}FUT_F_0`, `${ticker}FUT`, `${ticker}_F_0`, ticker];
    return preferReplay ? [...replayKeys, ...liveKeys] : [...liveKeys, ...replayKeys];
  };

  const ordered: string[] = [];
  if (base === 'WDO') {
    ordered.push(...buildCandidates('WDO'), ...buildCandidates('DOL'));
  } else if (base === 'DOL') {
    ordered.push(...buildCandidates('DOL'), ...buildCandidates('WDO'));
  } else if (base === 'WIN') {
    ordered.push(...buildCandidates('WIN'), ...buildCandidates('IND'));
  } else if (base === 'IND') {
    ordered.push(...buildCandidates('IND'), ...buildCandidates('WIN'));
  } else {
    ordered.push(...buildCandidates(base));
  }

  for (const key of ordered) {
    const q = qMap[key];
    if (quoteHasPrice(q)) {
      return { key, quote: q };
    }
  }

  // Prefix fallback (e.g. specific contract like WDOF27_F_0 or WDOG27_G_0)
  for (const [key, q] of Object.entries(qMap)) {
    if (key.includes(base) && quoteHasPrice(q)) {
      return { key, quote: q };
    }
  }
  return null;
}

function isFactorAligned(
  lado: 'COMPRA' | 'VENDA',
  correlation: string | undefined,
  factorSign: number
): boolean {
  if (factorSign === 0) return false;
  const sideSign = lado === 'COMPRA' ? 1 : -1;
  const corrSign = (correlation || 'DIRETO').toUpperCase() === 'INVERSO' ? -1 : 1;
  return sideSign * corrSign * factorSign > 0;
}

/**
 * Derives zero-token technical context fields for `Operation['ficha']` directly from
 * Profit Pro's live/replay RTD quotes at trade entry:
 *  - `saldo_agressao`: 'Positivo' | 'Negativo' | 'Neutro' from `AGRSALDO`
 *  - `alinhamento_interno`: ['DI1FUT', 'WINFUT', 'Saldo Agressão'] matching trade direction
 *  - `ponto_interesse`: ['AJUSTE', 'EXTREMIDADE', 'PTEC'] when entry is near AJU/AJA, MAX/MIN, FEC/PTAX
 */
export function deriveFichaFromRtd(params: {
  payload: RtdBridgePayload | null | undefined;
  ativoBase: string;
  lado: 'COMPRA' | 'VENDA' | null | undefined;
  entryPrice: number | null | undefined;
  preferReplay?: boolean;
  workspace?: Partial<Workspace> | null;
}): Partial<FichaTecnica> {
  const { payload, ativoBase, lado, entryPrice, preferReplay = false, workspace } = params;
  if (!payload || !payload.quotes) return {};

  const base = resolveBaseTicker(workspace, ativoBase) || (ativoBase || 'WDO').toUpperCase().trim();
  const activeSel = selectRtdQuoteForAsset(payload, base, preferReplay);
  if (!activeSel) return {};

  const activeQ = activeSel.quote;
  const patch: Partial<FichaTecnica> = {};

  // 1. Saldo de Agressão (AGRSALDO)
  if (activeQ.agrSaldo != null && Number.isFinite(activeQ.agrSaldo)) {
    if (activeQ.agrSaldo > 0) patch.saldo_agressao = 'Positivo';
    else if (activeQ.agrSaldo < 0) patch.saldo_agressao = 'Negativo';
    else patch.saldo_agressao = 'Neutro';
  }

  // 2. Alinhamento Interno (DI1FUT, WINFUT, Saldo Agressão)
  if (lado === 'COMPRA' || lado === 'VENDA') {
    const corrMap = workspace?.matriz_ativo_fator?.[base] ?? DEFAULT_ATIVO_FATOR_B3[base] ?? {};
    const aligned: string[] = [];

    const diSel = selectRtdQuoteForAsset(payload, 'DI1', preferReplay);
    const diMove = diSel?.quote.varPct ?? diSel?.quote.varPts ?? null;
    if (diMove != null && Math.abs(diMove) > 1e-6) {
      if (isFactorAligned(lado, corrMap.DI1FUT ?? (base === 'WIN' || base === 'IND' ? 'INVERSO' : 'DIRETO'), Math.sign(diMove))) {
        aligned.push('DI1FUT');
      }
    }

    if (base !== 'WIN' && base !== 'IND') {
      const winSel = selectRtdQuoteForAsset(payload, 'WIN', preferReplay);
      const winMove = winSel?.quote.varPct ?? winSel?.quote.varPts ?? null;
      if (winMove != null && Math.abs(winMove) > 1e-6) {
        if (isFactorAligned(lado, corrMap.WINFUT ?? 'INVERSO', Math.sign(winMove))) {
          aligned.push('WINFUT');
        }
      }
    }

    if (activeQ.agrSaldo != null && Math.abs(activeQ.agrSaldo) > 1e-6) {
      if (isFactorAligned(lado, 'DIRETO', Math.sign(activeQ.agrSaldo))) {
        aligned.push('Saldo Agressão');
      }
    }

    if (aligned.length > 0) {
      patch.alinhamento_interno = aligned;
    }
  }

  // 3. Ponto de Interesse (Ajuste / Extremidade Máx-Mín / PTEC Fechamento-PTAX)
  if (entryPrice != null && Number.isFinite(entryPrice) && entryPrice > 0) {
    const proximity = base === 'WIN' || base === 'IND' ? 100 : 2.5;
    const pois: string[] = [];
    const near = (ref: number | null) => ref != null && Number.isFinite(ref) && ref > 0 && Math.abs(entryPrice - ref) <= proximity;

    if (near(activeQ.aju) || near(activeQ.aja)) {
      pois.push('AJUSTE');
    }
    if (near(activeQ.max) || near(activeQ.min)) {
      pois.push('EXTREMIDADE');
    }
    if (near(activeQ.fec) || near(activeQ.ptax)) {
      pois.push('PTEC');
    }
    if (pois.length > 0) {
      patch.ponto_interesse = pois;
    }
  }

  return patch;
}

/**
 * Generates a self-contained Windows Python 3 local HTTP bridge (`diario_vivo_rtd_bridge.py`)
 * that reads Profit Pro's COM RTD server (`RTDTrading.RTDServer`) at 50ms with a rolling
 * 3-second tick high/low buffer (`high2s`, `low2s`, `recentTicks`), watches
 * `Documents/DiarioVivo/ProfitExports` for exported Profit CSV reports (`/profit-exports`),
 * and exposes `http://127.0.0.1:8765/rtd` with CORS + Private Network Access headers.
 */
export function buildWindowsRtdBridgeScript(port = 8765): string {
  return `#!/usr/bin/env python3
r"""
Diário Vivo — Conector Local RTD + Exportações Profit Pro (Windows)
===================================================================
NÃO precisa abrir Excel nem copiar fórmulas do Profit!
Basta deixar o Profit Pro aberto (Ferramentas -> Exportar em Tempo Real / RTD).

Recursos:
  1. Lê cotações tick-a-tick direto do servidor COM do Profit Pro (RTDTrading.RTDServer)
     via interface nativa IRtdServer / IRTDUpdateEvent (comtypes) em 50ms com janela
     rolante de máxima/mínima (captura pavios rápidos de 100-200ms).
  2. Assina automaticamente futuros padrão (WDO, DOL, WIN, IND, DI1, BIT) e qualquer
     ativo extra solicitado pelo Diário Vivo (?asset=PETR4, etc.) sem configuração manual.
  3. Monitora automaticamente a pasta Documentos\\DiarioVivo\\ProfitExports
     para conciliar relatórios CSV/TXT do Profit Pro em 1 clique no Diário Vivo.
  4. Camada 3 (Auto-Sync Clipboard): monitora silenciosamente a área de transferência
     do Windows e detecta cópias (Ctrl+A + Ctrl+C) da aba Operações do Profit.
  5. Camada 1 (Windows UI Automation): sonda a janela Relatório de Performance
     direto via UIA COM para tentar extrair linhas em texto puro sem OCR.
  6. Turbo Alta Frequência (120–200 Hz nativo via GDI BitBlt): captura direto do
     Windows apenas os micro-retângulos de LAST e Res. Aberto a cada 5–8 ms
     (imune ao throttling do Chrome em segundo plano), enviando apenas frames que
     mudaram para decodificação instantânea de MEP/MEN sem descartar pavios.
"""

import base64
import collections
import ctypes
from ctypes import POINTER, Structure, byref, c_int, c_long, c_uint, c_void_p, wintypes
import hashlib
import json
import sys
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

try:
    import comtypes
    import comtypes.client
    from comtypes import COMMETHOD, GUID, dispid
    from comtypes.automation import IDispatch, VARIANT, VARIANT_BOOL, _midlSAFEARRAY
except ImportError:
    print("Erro: biblioteca comtypes não instalada. Execute: pip install comtypes")
    sys.exit(1)

PORT = ${port}
CONNECTOR_VERSION = "${CONNECTOR_VERSION}"
POLL_INTERVAL_SEC = 0.20
TICK_WINDOW_MS = 3000

EXPORT_WATCH_DIR = Path.home() / "Documents" / "DiarioVivo" / "ProfitExports"
try:
    EXPORT_WATCH_DIR.mkdir(parents=True, exist_ok=True)
except Exception:
    pass

DEFAULT_SYMBOLS = [
    ("WDOFUT_G_0", True),   # [R] WDOFUT (Replay)
    ("WDOFUT_F_0", False),  # WDOFUT (Tempo Real)
    ("DOLFUT_F_0", False),  # DOLFUT
    ("DOLFUT_G_0", True),   # [R] DOLFUT (Replay)
    ("DI1FUT_F_0", False),  # DI1FUT (Juros)
    ("WINFUT_F_0", False),  # WINFUT (Mini Índice)
    ("WINFUT_G_0", True),   # [R] WINFUT (Replay)
    ("INDFUT_F_0", False),  # INDFUT
    ("BITFUT_F_0", False),  # BITFUT (Futuro Bitcoin)
]

FUTURES_BASES = {"WDO", "DOL", "WIN", "IND", "DI1", "BIT", "CCM", "BGI", "ICF", "SFI", "ISP", "WSP"}

FIELDS = [
    ("ULT", "ult"),
    ("OCP", "ocp"),
    ("OVD", "ovd"),
    ("MAX", "max"),
    ("MIN", "min"),
    ("AJU", "aju"),
    ("AJA", "aja"),
    ("FEC", "fec"),
    ("VAR", "varPct"),
    ("VARPTS", "varPts"),
    ("AGRSALDO", "agrSaldo"),
    ("PTAX", "ptax"),
    ("HOR", "hora"),
]

# Official Microsoft Excel RTD COM dual-interface definitions (no Excel installation required!)
IID_IRTDUpdateEvent = GUID("{A43788C1-D91B-11D3-8F39-00C04F3651B8}")
IID_IRtdServer = GUID("{EC0E6191-DB51-11D3-8F3E-00C04F3651B8}")
VARIANT_SAFEARRAY = _midlSAFEARRAY(VARIANT)


class IRTDUpdateEvent(IDispatch):
    _iid_ = IID_IRTDUpdateEvent
    _methods_ = [
        COMMETHOD([dispid(10)], ctypes.HRESULT, "UpdateNotify"),
        COMMETHOD(
            [dispid(11), "propget"],
            ctypes.HRESULT,
            "HeartbeatInterval",
            (["out", "retval"], POINTER(c_long), "plBounce"),
        ),
        COMMETHOD(
            [dispid(11), "propput"],
            ctypes.HRESULT,
            "HeartbeatInterval",
            (["in"], c_long, "plBounce"),
        ),
        COMMETHOD([dispid(12)], ctypes.HRESULT, "Disconnect"),
    ]


class IRtdServer(IDispatch):
    _iid_ = IID_IRtdServer
    _methods_ = [
        COMMETHOD(
            [dispid(10)],
            ctypes.HRESULT,
            "ServerStart",
            (["in"], POINTER(IRTDUpdateEvent), "CallbackObject"),
            (["out", "retval"], POINTER(c_long), "pfRes"),
        ),
        COMMETHOD(
            [dispid(11)],
            ctypes.HRESULT,
            "ConnectData",
            (["in"], c_long, "TopicID"),
            (["in"], POINTER(VARIANT_SAFEARRAY), "Strings"),
            (["in", "out"], POINTER(VARIANT_BOOL), "GetNewValues"),
            (["out", "retval"], POINTER(VARIANT), "pvarOut"),
        ),
        COMMETHOD(
            [dispid(12)],
            ctypes.HRESULT,
            "RefreshData",
            (["in", "out"], POINTER(c_long), "TopicCount"),
            (["out", "retval"], POINTER(VARIANT_SAFEARRAY), "parrayOut"),
        ),
        COMMETHOD(
            [dispid(13)],
            ctypes.HRESULT,
            "DisconnectData",
            (["in"], c_long, "TopicID"),
        ),
        COMMETHOD(
            [dispid(14)],
            ctypes.HRESULT,
            "Heartbeat",
            (["out", "retval"], POINTER(c_long), "pfRes"),
        ),
        COMMETHOD([dispid(15)], ctypes.HRESULT, "ServerTerminate"),
    ]


class RtdCallback(comtypes.COMObject):
    _com_interfaces_ = [IRTDUpdateEvent]

    def __init__(self):
        super().__init__()
        self._heartbeat_interval = 1000
        self.dirty = True

    def IRTDUpdateEvent_UpdateNotify(self):
        self.dirty = True
        return 0

    def IRTDUpdateEvent_get_HeartbeatInterval(self):
        return self._heartbeat_interval

    def IRTDUpdateEvent_put_HeartbeatInterval(self, val):
        self._heartbeat_interval = int(val)
        return 0

    def IRTDUpdateEvent_Disconnect(self):
        self.dirty = True
        return 0


def pump_windows_messages():
    """Dispatches pending Windows STA COM messages without requiring pywin32."""
    try:
        user32 = ctypes.windll.user32
        msg = wintypes.MSG()
        PM_REMOVE = 0x0001
        for _ in range(32):
            if not user32.PeekMessageW(byref(msg), None, 0, 0, PM_REMOVE):
                break
            user32.TranslateMessage(byref(msg))
            user32.DispatchMessageW(byref(msg))
    except Exception:
        pass


state_lock = threading.Lock()
requested_assets = set()
latest_clipboard_report = None
uia_lock = threading.Lock()
uia_status = {
    "tested": False,
    "supported": None,
    "reason": "Ainda não testado (aguardando encerramento de operação ou clique em Testar UIA).",
    "windowTitle": None,
    "rowsCount": 0,
    "lastCheckedMs": 0,
}
latest_payload = {
    "ok": False,
    "source": "PROFIT_RTD",
    "connectorVersion": CONNECTOR_VERSION,
    "tsMs": int(time.time() * 1000),
    "exportWatchDir": str(EXPORT_WATCH_DIR),
    "quotes": {},
    "error": "Aguardando conexão com RTDTrading.RTDServer...",
}

# ---- Turbo 120-200 Hz Native Windows GDI BitBlt Capture (LAST + Res. Aberto) ----
hf_lock = threading.Lock()
hf_wake_event = threading.Event()
hf_state = {
    "enabled": False,
    "targetHz": 160,
    "actualHz": 0.0,
    "changesCaptured": 0,
    "latestSeq": 0,
    "rois": {},
}
hf_frames_ring = collections.deque(maxlen=260)

# ---- Lossless Capture-Only Live Engine (30 Hz idle pill detector -> 90 Hz raw 5-mask bundle) ----
bundle_lock = threading.Lock()
bundle_wake_event = threading.Event()
bundle_idle_event = threading.Event()
bundle_idle_event.set()
bundle_state = {
    "enabled": False,
    "idleHz": 30,
    "activeHz": 90,
    "actualHz": 0.0,
    "targetHz": 30,
    "phase": "IDLE",
    "inPosition": False,
    "side": None,
    "activeBundleId": None,
    "startedMs": None,
    "lastClosedMs": None,
    "capturedFrames": 0,
    "nextBundleId": 1,
    "rois": {},
    "roiGen": 0,
    "lastError": None,
    "lastDetectedSide": None,
    "lastBuyPx": 0,
    "lastRedPx": 0,
    "lastBrightPx": 0,
    "idleBrightBaseline": None,
    "lastQtdRect": None,
}
sealed_bundles = collections.deque(maxlen=20)
_export_cache_lock = threading.Lock()
_export_cache = {"key": None, "data": None}


def set_below_normal_priority():
    """Lowers connector process priority so Profit Pro DOM and mouse input ALWAYS have higher OS scheduling priority."""
    try:
        kernel32 = ctypes.windll.kernel32
        BELOW_NORMAL_PRIORITY_CLASS = 0x00004000
        handle = kernel32.GetCurrentProcess()
        kernel32.SetPriorityClass(handle, BELOW_NORMAL_PRIORITY_CLASS)
    except Exception:
        pass


class BITMAPINFOHEADER(Structure):
    _fields_ = [
        ("biSize", wintypes.DWORD),
        ("biWidth", c_long),
        ("biHeight", c_long),
        ("biPlanes", wintypes.WORD),
        ("biBitCount", wintypes.WORD),
        ("biCompression", wintypes.DWORD),
        ("biSizeImage", wintypes.DWORD),
        ("biXPelsPerMeter", c_long),
        ("biYPelsPerMeter", c_long),
        ("biClrUsed", wintypes.DWORD),
        ("biClrImportant", wintypes.DWORD),
    ]


class BITMAPINFO(Structure):
    _fields_ = [
        ("bmiHeader", BITMAPINFOHEADER),
        ("bmiColors", wintypes.DWORD * 3),
    ]


def enable_dpi_awareness():
    """Ensures Windows virtual-desktop coordinates match physical pixels 1:1 (100/125/150% DPI)."""
    try:
        user32 = ctypes.windll.user32
        user32.SetProcessDpiAwarenessContext.argtypes = [c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = wintypes.BOOL
        if user32.SetProcessDpiAwarenessContext(c_void_p(-4)):
            return
    except Exception:
        pass
    try:
        shcore = ctypes.windll.shcore
        shcore.SetProcessDpiAwareness(2)
        return
    except Exception:
        pass
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass


def enum_windows_monitors():
    """Returns physical monitor rectangles on the Windows Virtual Desktop (supports multi-monitor negative X)."""
    monitors = []
    try:
        user32 = ctypes.windll.user32
        MONITORENUMPROC = ctypes.WINFUNCTYPE(
            wintypes.BOOL,
            c_void_p,
            c_void_p,
            POINTER(wintypes.RECT),
            wintypes.LPARAM,
        )

        def _cb(hmon, hdc, lprect, lparam):
            r = lprect.contents
            left = int(r.left)
            top = int(r.top)
            w = int(r.right - r.left)
            h = int(r.bottom - r.top)
            if w > 0 and h > 0:
                monitors.append({
                    "index": len(monitors),
                    "left": left,
                    "top": top,
                    "width": w,
                    "height": h,
                    "primary": left == 0 and top == 0,
                })
            return True

        cb = MONITORENUMPROC(_cb)
        user32.EnumDisplayMonitors.argtypes = [c_void_p, c_void_p, MONITORENUMPROC, wintypes.LPARAM]
        user32.EnumDisplayMonitors.restype = wintypes.BOOL
        user32.EnumDisplayMonitors(None, None, cb, 0)
    except Exception:
        pass
    return monitors


_gdi_configured = False


def _configure_gdi_signatures():
    global _gdi_configured
    if _gdi_configured:
        return
    user32 = ctypes.windll.user32
    gdi32 = ctypes.windll.gdi32
    user32.GetDC.argtypes = [wintypes.HWND]
    user32.GetDC.restype = c_void_p
    user32.ReleaseDC.argtypes = [wintypes.HWND, c_void_p]
    user32.ReleaseDC.restype = c_int
    gdi32.CreateCompatibleDC.argtypes = [c_void_p]
    gdi32.CreateCompatibleDC.restype = c_void_p
    gdi32.DeleteDC.argtypes = [c_void_p]
    gdi32.DeleteDC.restype = wintypes.BOOL
    gdi32.CreateCompatibleBitmap.argtypes = [c_void_p, c_int, c_int]
    gdi32.CreateCompatibleBitmap.restype = c_void_p
    gdi32.SelectObject.argtypes = [c_void_p, c_void_p]
    gdi32.SelectObject.restype = c_void_p
    gdi32.DeleteObject.argtypes = [c_void_p]
    gdi32.DeleteObject.restype = wintypes.BOOL
    gdi32.BitBlt.argtypes = [c_void_p, c_int, c_int, c_int, c_int, c_void_p, c_int, c_int, wintypes.DWORD]
    gdi32.BitBlt.restype = wintypes.BOOL
    gdi32.GetDIBits.argtypes = [c_void_p, c_void_p, c_uint, c_uint, c_void_p, POINTER(BITMAPINFO), c_uint]
    gdi32.GetDIBits.restype = c_int
    _gdi_configured = True


_gdi_tls = threading.local()


def _get_tls_gdi_cache(gdi32, screen_dc, w, h):
    cache = getattr(_gdi_tls, "ctx", None)
    if cache is None:
        mem_dc = gdi32.CreateCompatibleDC(screen_dc)
        if not mem_dc:
            return None
        cache = {"mem_dc": mem_dc, "bmp": None, "old_obj": None, "w": 0, "h": 0, "buf": None, "bmi": None, "alpha_fill": None}
        _gdi_tls.ctx = cache
    if cache["bmp"] is None or cache["w"] != w or cache["h"] != h:
        if cache["old_obj"] is not None:
            gdi32.SelectObject(cache["mem_dc"], cache["old_obj"])
            cache["old_obj"] = None
        if cache["bmp"] is not None:
            gdi32.DeleteObject(cache["bmp"])
            cache["bmp"] = None
        bmp = gdi32.CreateCompatibleBitmap(screen_dc, w, h)
        if not bmp:
            return None
        cache["old_obj"] = gdi32.SelectObject(cache["mem_dc"], bmp)
        cache["bmp"] = bmp
        cache["w"] = w
        cache["h"] = h
        cache["buf"] = (ctypes.c_ubyte * (w * h * 4))()
        cache["alpha_fill"] = b"\\xff" * (w * h)
        bmi = BITMAPINFO()
        bmi.bmiHeader.biSize = ctypes.sizeof(BITMAPINFOHEADER)
        bmi.bmiHeader.biWidth = w
        bmi.bmiHeader.biHeight = -h  # top-down DIB
        bmi.bmiHeader.biPlanes = 1
        bmi.bmiHeader.biBitCount = 32
        bmi.bmiHeader.biCompression = 0  # BI_RGB
        cache["bmi"] = bmi
    return cache


def capture_rect_rgba(screen_dc, left, top, width, height, skip_if_hash=None, return_digest=False, return_unchanged=False):
    """Captures a tiny desktop rectangle (<0.12ms) via cached Win32 GDI SRCCOPY (no DWM CAPTUREBLT stall)."""
    _configure_gdi_signatures()
    gdi32 = ctypes.windll.gdi32
    SRCCOPY = 0x00CC0020
    DIB_RGB_COLORS = 0

    w = max(8, min(640, int(width)))
    h = max(8, min(160, int(height)))
    cache = _get_tls_gdi_cache(gdi32, screen_dc, w, h)
    if cache is None:
        return None

    mem_dc = cache["mem_dc"]
    bmp = cache["bmp"]
    buf = cache["buf"]
    bmi = cache["bmi"]
    # Pure SRCCOPY avoids Windows 10/11 DWM synchronous layered-window composition flushes
    # that CAPTUREBLT forces on every call across multi-monitor setups.
    ok = gdi32.BitBlt(mem_dc, 0, 0, w, h, screen_dc, int(left), int(top), SRCCOPY)
    if not ok:
        return None

    lines = gdi32.GetDIBits(mem_dc, bmp, 0, h, buf, byref(bmi), DIB_RGB_COLORS)
    if lines <= 0:
        return None

    mv = memoryview(buf)
    buf_len = w * h * 4
    step = max(4, (buf_len // 4 // 192) * 4)
    # C-speed strided memoryview slices inspect all 3 channels (B, G, R) with zero Python loop overhead
    h_ctx = hashlib.blake2b(digest_size=8)
    h_ctx.update(mv[0:buf_len:step].tobytes())
    h_ctx.update(mv[1:buf_len:step].tobytes())
    h_ctx.update(mv[2:buf_len:step].tobytes())
    digest = h_ctx.hexdigest()
    if skip_if_hash is not None and digest == skip_if_hash:
        if return_unchanged:
            return (None, w, h, digest)
        return None

    rgba = bytearray(buf)
    b_chan = rgba[0::4]
    rgba[0::4] = rgba[2::4]
    rgba[2::4] = b_chan
    rgba[3::4] = cache["alpha_fill"]
    if return_digest:
        return bytes(rgba), w, h, digest
    return bytes(rgba), w, h


def compute_fast_roi_digest(rgba_bytes, width, height):
    """Fast 3-channel C-sliced digest (<0.1ms) catching any R, G, or B digit or pill change."""
    if not rgba_bytes or width <= 0 or height <= 0:
        return ""
    mv = memoryview(rgba_bytes)
    n = len(mv)
    step = max(4, (n // 4 // 192) * 4)
    h_ctx = hashlib.blake2b(digest_size=8)
    h_ctx.update(mv[0:n:step].tobytes())
    h_ctx.update(mv[1:n:step].tobytes())
    h_ctx.update(mv[2:n:step].tobytes())
    return h_ctx.hexdigest()


def hf_capture_loop():
    """Native Windows GDI BitBlt watcher for LAST + Res. Aberto (zero extra pip deps)."""
    winmm = None
    timer_hi = False
    try:
        winmm = ctypes.windll.winmm
    except Exception:
        winmm = None

    last_hashes = {}
    ticks_in_sec = 0
    sec_start = time.perf_counter()

    try:
        while True:
            with bundle_lock:
                bundle_active = bool(bundle_state["enabled"])
            with hf_lock:
                enabled = bool(hf_state["enabled"]) and not bundle_active
                target_hz = max(15, min(240, int(hf_state["targetHz"] or 30)))
                rois_copy = dict(hf_state["rois"])

            if not enabled or not rois_copy:
                if timer_hi and winmm is not None:
                    try:
                        winmm.timeEndPeriod(1)
                    except Exception:
                        pass
                    timer_hi = False
                with hf_lock:
                    hf_state["actualHz"] = 0.0
                last_hashes.clear()
                hf_wake_event.wait(0.25)
                hf_wake_event.clear()
                sec_start = time.perf_counter()
                ticks_in_sec = 0
                continue

            if not timer_hi and winmm is not None:
                try:
                    winmm.timeBeginPeriod(1)
                    timer_hi = True
                except Exception:
                    pass

            loop_t0 = time.perf_counter()
            screen_dc = None
            try:
                _configure_gdi_signatures()
                screen_dc = ctypes.windll.user32.GetDC(None)
                if screen_dc:
                    now_ms = int(time.time() * 1000)
                    for kind, rect in rois_copy.items():
                        if kind not in ("ultimo", "res_aberto"):
                            continue
                        prev_h = last_hashes.get(kind)
                        cap = capture_rect_rgba(
                            screen_dc,
                            rect.get("left", 0),
                            rect.get("top", 0),
                            rect.get("width", 0),
                            rect.get("height", 0),
                            skip_if_hash=prev_h,
                            return_digest=True,
                        )
                        if not cap:
                            continue
                        rgba_bytes, w, h, digest = cap
                        if digest and prev_h != digest:
                            last_hashes[kind] = digest
                            b64 = base64.b64encode(rgba_bytes).decode("ascii")
                            with hf_lock:
                                hf_state["latestSeq"] += 1
                                hf_state["changesCaptured"] += 1
                                seq = hf_state["latestSeq"]
                                hf_frames_ring.append({
                                    "seq": seq,
                                    "tsMs": now_ms,
                                    "kind": kind,
                                    "hash": digest,
                                    "width": w,
                                    "height": h,
                                    "rgbaB64": b64,
                                })
            except Exception:
                pass
            finally:
                if screen_dc:
                    try:
                        ctypes.windll.user32.ReleaseDC(None, screen_dc)
                    except Exception:
                        pass

            ticks_in_sec += 1
            now_perf = time.perf_counter()
            if now_perf - sec_start >= 1.0:
                actual = round(ticks_in_sec / max(0.001, now_perf - sec_start), 1)
                with hf_lock:
                    hf_state["actualHz"] = actual
                ticks_in_sec = 0
                sec_start = now_perf

            interval = 1.0 / float(target_hz)
            elapsed = time.perf_counter() - loop_t0
            rem = interval - elapsed
            if rem > 0.0005:
                hf_wake_event.wait(rem)
                hf_wake_event.clear()
    finally:
        if timer_hi and winmm is not None:
            try:
                winmm.timeEndPeriod(1)
            except Exception:
                pass


def _inspect_pill_metrics(rgba_bytes, width, height, idle_bright_px=None):
    """
    Sub-millisecond RGB + bright-glyph pill presence detector (<0.15ms, zero OCR CPU).
    Returns (side, buy_px, red_px, bright_px, bright_ratio).
    """
    if not rgba_bytes or width <= 0 or height <= 0:
        return None, 0, 0, 0, 0.0
    wide = width >= 115 and width >= height * 4.2
    x_start = int(width * 0.56) if (wide and width - int(width * 0.56) >= 40) else 0
    red_px = 0
    buy_px = 0
    bright_px = 0
    sampled_px = 0
    row_stride = width * 4
    step = 8 if (width - x_start) * height > 4500 else 4
    for y in range(height):
        row_off = y * row_stride
        start = row_off + x_start * 4
        end = row_off + row_stride
        for i in range(start, end, step):
            sampled_px += 1
            r = rgba_bytes[i]
            g = rgba_bytes[i + 1]
            b = rgba_bytes[i + 2]
            if r > 82 and (r - g) > 22 and (r - b) > 18:
                red_px += 1
            elif (g > 72 and (g - r) > 12) or (g > 85 and r > 65 and (g - b) > 22) or (b > 85 and (b - r) > 22) or (g > 70 and b > 70 and r < 55):
                buy_px += 1
            if (r * 3 + g * 6 + b) >= 1450:
                bright_px += 1
    bright_ratio = bright_px / float(sampled_px) if sampled_px > 0 else 0.0
    threshold = max(6, min(14, int(sampled_px * 0.03)))
    if red_px >= threshold and red_px > buy_px * 1.35:
        return "VENDA", buy_px, red_px, bright_px, bright_ratio
    if buy_px >= threshold and buy_px > red_px * 1.35:
        return "COMPRA", buy_px, red_px, bright_px, bright_ratio
    # Neutral/monochrome pill fallback when idle baseline was dark (guards against bright white window occlusion)
    if idle_bright_px is not None and sampled_px > 0:
        min_delta = 5 if step == 8 else 10
        if (bright_px - idle_bright_px) >= min_delta and bright_ratio < 0.28:
            return "COMPRA", buy_px, red_px, bright_px, bright_ratio
    return None, buy_px, red_px, bright_px, bright_ratio


def _detect_pill_side(rgba_bytes, width, height, idle_bright_px=None):
    side, _, _, _, _ = _inspect_pill_metrics(rgba_bytes, width, height, idle_bright_px)
    return side


def _count_right_bright_px(rgba_bytes, width, height):
    if not rgba_bytes or width <= 0 or height <= 0:
        return 0
    wide = width >= 115 and width >= height * 4.2
    x_start = int(width * 0.56) if (wide and width - int(width * 0.56) >= 40) else 0
    row_stride = width * 4
    step = 8 if (width - x_start) * height > 4500 else 4
    bright_px = 0
    for y in range(height):
        row_off = y * row_stride
        start = row_off + x_start * 4
        end = row_off + row_stride
        for i in range(start, end, step):
            if (rgba_bytes[i] * 3 + rgba_bytes[i + 1] * 6 + rgba_bytes[i + 2]) >= 1450:
                bright_px += 1
    return bright_px


def _encode_bundle_frame(frame):
    return {
        "tsMs": frame["tsMs"],
        "hash": frame["hash"],
        "width": frame["width"],
        "height": frame["height"],
        "rgbaB64": base64.b64encode(frame["rgba"]).decode("ascii"),
    }


def _serialize_sealed_bundle(b):
    return {
        "bundleId": b["bundleId"],
        "side": b["side"],
        "startedMs": b["startedMs"],
        "closedMs": b["closedMs"],
        "rdBefore": [_encode_bundle_frame(f) for f in b["rdBefore"]],
        "rdAfter": [_encode_bundle_frame(f) for f in b["rdAfter"]],
        "frames": {
            kind: [_encode_bundle_frame(f) for f in b["frames"][kind]]
            for kind in ("qtd", "medio", "res_aberto", "ultimo")
        },
    }


def bundle_capture_loop():
    """
    Capture-Only Lossless Live Engine:
      - IDLE (30 Hz): checks ONLY qtd pill color (<0.15ms, 0% OCR) + rolling pre-entry res_dia (2 Hz).
      - IN_POSITION (90 Hz): captures deduplicated raw GDI RGBA frames of qtd/medio/res_aberto/ultimo (0% OCR, 0% base64).
      - SETTLING: captures post-close res_dia at +150ms, +450ms, +850ms; ABORTS immediately if a new trade opens so Trade 2 never bleeds into Trade 1.
    """
    winmm = None
    timer_hi = False
    try:
        winmm = ctypes.windll.winmm
    except Exception:
        winmm = None

    pre_rd_ring = collections.deque(maxlen=10)
    last_pre_rd_ms = 0
    idle_bright_baseline = None
    active_bundle = None
    settling_bundle = None
    open_streak = 0
    open_candidate_side = None
    open_first_ms = 0
    flat_streak = 0
    flat_first_ms = 0
    active_last_hashes = {}
    last_roi_gen = -1
    last_qtd_digest = None
    last_qtd_frame = None
    cached_pill_metrics = (None, 0, 0, 0, 0.0)
    ticks_in_sec = 0
    sec_start = time.perf_counter()

    def _cap_frame(screen_dc, rect, now_ms, skip_if_hash=None):
        if not rect:
            return None
        cap = capture_rect_rgba(
            screen_dc,
            rect.get("left", 0),
            rect.get("top", 0),
            rect.get("width", 0),
            rect.get("height", 0),
            skip_if_hash=skip_if_hash,
            return_digest=True,
        )
        if not cap:
            return None
        rgba_bytes, w, h, digest = cap
        return {
            "tsMs": now_ms,
            "hash": digest,
            "width": w,
            "height": h,
            "rgba": rgba_bytes,
        }

    def _finalize_settling(bundle_to_seal):
        if not bundle_to_seal:
            return
        with bundle_lock:
            sealed_bundles.append(bundle_to_seal)

    try:
        while True:
            with bundle_lock:
                enabled = bool(bundle_state["enabled"])
                idle_hz = max(15, min(60, int(bundle_state["idleHz"] or 30)))
                active_hz = max(30, min(120, int(bundle_state["activeHz"] or 90)))
                rois_copy = dict(bundle_state["rois"])
                roi_gen = int(bundle_state.get("roiGen", 0) or 0)

            if roi_gen != last_roi_gen:
                idle_bright_baseline = None
                last_qtd_digest = None
                last_qtd_frame = None
                cached_pill_metrics = (None, 0, 0, 0, 0.0)
                last_roi_gen = roi_gen

            if not enabled or "qtd" not in rois_copy:
                if timer_hi and winmm is not None:
                    try:
                        winmm.timeEndPeriod(1)
                    except Exception:
                        pass
                    timer_hi = False
                if active_bundle is not None:
                    active_bundle["closedMs"] = int(time.time() * 1000)
                    _finalize_settling(active_bundle)
                    active_bundle = None
                if settling_bundle is not None:
                    _finalize_settling(settling_bundle)
                    settling_bundle = None
                open_streak = 0
                flat_streak = 0
                idle_bright_baseline = None
                last_qtd_digest = None
                last_qtd_frame = None
                cached_pill_metrics = (None, 0, 0, 0, 0.0)
                active_last_hashes.clear()
                pre_rd_ring.clear()
                with bundle_lock:
                    bundle_state["actualHz"] = 0.0
                    bundle_state["phase"] = "IDLE"
                    bundle_state["inPosition"] = False
                    bundle_state["side"] = None
                    bundle_state["activeBundleId"] = None
                    bundle_state["startedMs"] = None
                    bundle_state["capturedFrames"] = 0
                    bundle_state["idleBrightBaseline"] = None
                bundle_idle_event.set()
                bundle_wake_event.wait(0.25)
                bundle_wake_event.clear()
                sec_start = time.perf_counter()
                ticks_in_sec = 0
                continue

            bundle_idle_event.clear()
            # Only elevate Windows global timer resolution to 1ms while actively inside a trade
            want_hi = active_bundle is not None
            if want_hi and not timer_hi and winmm is not None:
                try:
                    winmm.timeBeginPeriod(1)
                    timer_hi = True
                except Exception:
                    pass
            elif not want_hi and timer_hi and winmm is not None:
                try:
                    winmm.timeEndPeriod(1)
                except Exception:
                    pass
                timer_hi = False

            loop_t0 = time.perf_counter()
            target_hz = active_hz if active_bundle is not None else idle_hz
            screen_dc = None
            try:
                _configure_gdi_signatures()
                screen_dc = ctypes.windll.user32.GetDC(None)
                if screen_dc:
                    now_ms = int(time.time() * 1000)
                    qtd_rect = rois_copy.get("qtd")
                    qtd_cap = (
                        capture_rect_rgba(
                            screen_dc,
                            qtd_rect.get("left", 0),
                            qtd_rect.get("top", 0),
                            qtd_rect.get("width", 0),
                            qtd_rect.get("height", 0),
                            skip_if_hash=last_qtd_digest,
                            return_digest=True,
                            return_unchanged=True,
                        )
                        if qtd_rect
                        else None
                    )
                    if qtd_cap is None:
                        qtd_ok = False
                        qtd_frame = None
                        detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = None, 0, 0, 0, 0.0
                    else:
                        qtd_ok = True
                        q_rgba, qw, qh, q_digest = qtd_cap
                        if q_rgba is None and last_qtd_frame is not None:
                            # 100% identical Qtd frame: skip bytearray copy, channel swap & pixel metrics loop!
                            qtd_frame = {
                                "tsMs": now_ms,
                                "hash": q_digest,
                                "width": qw,
                                "height": qh,
                                "rgba": last_qtd_frame["rgba"],
                            }
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = cached_pill_metrics
                        elif q_rgba is not None:
                            last_qtd_digest = q_digest
                            qtd_frame = {
                                "tsMs": now_ms,
                                "hash": q_digest,
                                "width": qw,
                                "height": qh,
                                "rgba": q_rgba,
                            }
                            last_qtd_frame = qtd_frame
                            cached_pill_metrics = _inspect_pill_metrics(
                                q_rgba, qw, qh, idle_bright_baseline
                            )
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = cached_pill_metrics
                        else:
                            qtd_frame = None
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = None, 0, 0, 0, 0.0

                    # 1. Handle settling bundle (post-close res_dia checkpoints at +150ms, +450ms, +850ms)
                    if settling_bundle is not None:
                        elapsed_close = now_ms - settling_bundle["closedMs"]
                        if detected_side is not None:
                            # New trade detected while previous trade is settling -> grab 1 clean snapshot right now & seal immediately!
                            if len(settling_bundle["rdAfter"]) == 0 and "res_dia" in rois_copy:
                                rd_snap = _cap_frame(screen_dc, rois_copy.get("res_dia"), now_ms)
                                if rd_snap:
                                    settling_bundle["rdAfter"].append(rd_snap)
                                    # Also seed pre_rd_ring so the immediate Trade 2 gets Trade 1's settled Res. Dia!
                                    pre_rd_ring.append(rd_snap)
                                    last_pre_rd_ms = now_ms
                            _finalize_settling(settling_bundle)
                            settling_bundle = None
                        else:
                            checkpoints = settling_bundle["checkpoints"]
                            while checkpoints and elapsed_close >= checkpoints[0]:
                                checkpoints.pop(0)
                                if "res_dia" in rois_copy:
                                    rd_snap = _cap_frame(screen_dc, rois_copy.get("res_dia"), now_ms)
                                    if rd_snap:
                                        settling_bundle["rdAfter"].append(rd_snap)
                                        pre_rd_ring.append(rd_snap)
                                        last_pre_rd_ms = now_ms
                            if not checkpoints or elapsed_close >= 1100:
                                _finalize_settling(settling_bundle)
                                settling_bundle = None

                    # 2. IDLE state: roll pre-entry res_dia @ 2 Hz and confirm entry on 2 consecutive pill frames (~66ms)
                    if active_bundle is None:
                        if detected_side is None:
                            open_streak = 0
                            open_candidate_side = None
                            if qtd_frame and d_bright_ratio < 0.25:
                                if idle_bright_baseline is None or d_bright_px < idle_bright_baseline:
                                    idle_bright_baseline = d_bright_px
                            if "res_dia" in rois_copy and settling_bundle is None and (now_ms - last_pre_rd_ms >= 500):
                                rd_snap = _cap_frame(screen_dc, rois_copy.get("res_dia"), now_ms)
                                if rd_snap:
                                    pre_rd_ring.append(rd_snap)
                                    last_pre_rd_ms = now_ms
                        else:
                            if open_streak == 0:
                                open_first_ms = now_ms
                            open_candidate_side = detected_side
                            open_streak += 1
                            if open_streak >= 2:
                                with bundle_lock:
                                    bid = bundle_state["nextBundleId"]
                                    bundle_state["nextBundleId"] += 1
                                fresh_before = [f for f in list(pre_rd_ring)[-5:] if now_ms - f["tsMs"] <= 20000]
                                if not fresh_before and "res_dia" in rois_copy:
                                    rd_now = _cap_frame(screen_dc, rois_copy.get("res_dia"), now_ms)
                                    if rd_now:
                                        fresh_before = [rd_now]
                                active_bundle = {
                                    "bundleId": bid,
                                    "side": open_candidate_side or detected_side,
                                    "startedMs": open_first_ms or now_ms,
                                    "closedMs": 0,
                                    "rdBefore": fresh_before,
                                    "rdAfter": [],
                                    "checkpoints": [150, 450, 850],
                                    "frames": {
                                        "qtd": [],
                                        "medio": [],
                                        "res_aberto": [],
                                        "ultimo": [],
                                    },
                                }
                                active_last_hashes.clear()
                                open_streak = 0
                                flat_streak = 0
                                # Immediately capture all 4 live ROIs on tick 0 so even 1-second scalps have complete data
                                if qtd_frame:
                                    active_bundle["frames"]["qtd"].append(qtd_frame)
                                    active_last_hashes["qtd"] = qtd_frame["hash"]
                                for kind in ("medio", "res_aberto", "ultimo"):
                                    if kind in rois_copy:
                                        fr = _cap_frame(screen_dc, rois_copy.get(kind), now_ms)
                                        if fr:
                                            active_bundle["frames"][kind].append(fr)
                                            active_last_hashes[kind] = fr["hash"]

                    # 3. IN_POSITION state (90 Hz): deduplicated lossless capture + 3-tick flat exit (~33ms)
                    # IMPORTANT: Never split on pill color change (RED <-> GREEN) because Profit Pro colors the
                    # Qtd pill by open P&L (a profitable SHORT '2 V' is green!). True side comes from offline Qtd OCR.
                    else:
                        if detected_side is None:
                            if flat_streak == 0:
                                flat_first_ms = now_ms
                            flat_streak += 1
                            if flat_streak >= 3:
                                active_bundle["closedMs"] = flat_first_ms or now_ms
                                settling_bundle = active_bundle
                                active_bundle = None
                                flat_streak = 0
                                active_last_hashes.clear()
                                with bundle_lock:
                                    bundle_state["lastClosedMs"] = settling_bundle["closedMs"]
                        else:
                            flat_streak = 0
                            if active_bundle is not None:
                                if (
                                    qtd_frame
                                    and qtd_frame["hash"]
                                    and active_last_hashes.get("qtd") != qtd_frame["hash"]
                                    and len(active_bundle["frames"]["qtd"]) < 600
                                ):
                                    active_last_hashes["qtd"] = qtd_frame["hash"]
                                    active_bundle["frames"]["qtd"].append(qtd_frame)

                                for kind in ("medio", "res_aberto", "ultimo"):
                                    if kind not in rois_copy:
                                        continue
                                    if len(active_bundle["frames"][kind]) >= 600:
                                        continue
                                    prev_h = active_last_hashes.get(kind)
                                    fr = _cap_frame(screen_dc, rois_copy.get(kind), now_ms, skip_if_hash=prev_h)
                                    if fr and fr["hash"] and prev_h != fr["hash"]:
                                        active_last_hashes[kind] = fr["hash"]
                                        active_bundle["frames"][kind].append(fr)

                    # Publish lightweight status snapshot
                    total_frames = (
                        sum(len(v) for v in active_bundle["frames"].values())
                        if active_bundle is not None
                        else 0
                    )
                    phase = (
                        "IN_POSITION"
                        if active_bundle is not None
                        else ("SETTLING" if settling_bundle is not None else "IDLE")
                    )
                    with bundle_lock:
                        bundle_state["phase"] = phase
                        bundle_state["inPosition"] = active_bundle is not None
                        bundle_state["side"] = active_bundle["side"] if active_bundle is not None else None
                        bundle_state["activeBundleId"] = active_bundle["bundleId"] if active_bundle is not None else None
                        bundle_state["startedMs"] = active_bundle["startedMs"] if active_bundle is not None else None
                        bundle_state["targetHz"] = target_hz
                        bundle_state["capturedFrames"] = total_frames
                        bundle_state["lastError"] = None if qtd_ok else "BitBlt retornou vazio para Qtd"
                        bundle_state["lastDetectedSide"] = detected_side
                        bundle_state["lastBuyPx"] = d_buy_px
                        bundle_state["lastRedPx"] = d_red_px
                        bundle_state["lastBrightPx"] = d_bright_px
                        bundle_state["idleBrightBaseline"] = idle_bright_baseline
                        bundle_state["lastQtdRect"] = dict(qtd_rect) if isinstance(qtd_rect, dict) else None
                else:
                    with bundle_lock:
                        bundle_state["lastError"] = "GetDC(None) retornou nulo"
            except Exception as exc:
                with bundle_lock:
                    bundle_state["lastError"] = str(exc)[:240]
            finally:
                if screen_dc:
                    try:
                        ctypes.windll.user32.ReleaseDC(None, screen_dc)
                    except Exception:
                        pass

            ticks_in_sec += 1
            now_perf = time.perf_counter()
            if now_perf - sec_start >= 1.0:
                actual = round(ticks_in_sec / max(0.001, now_perf - sec_start), 1)
                with bundle_lock:
                    bundle_state["actualHz"] = actual
                ticks_in_sec = 0
                sec_start = now_perf

            interval = 1.0 / float(target_hz)
            elapsed = time.perf_counter() - loop_t0
            rem = interval - elapsed
            if rem > 0.0005:
                bundle_wake_event.wait(rem)
                bundle_wake_event.clear()
    finally:
        bundle_idle_event.set()
        if timer_hi and winmm is not None:
            try:
                winmm.timeEndPeriod(1)
            except Exception:
                pass


def norm_ascii_lower(text):
    raw = unicodedata.normalize("NFKD", str(text or ""))
    stripped = "".join(ch for ch in raw if not unicodedata.combining(ch)).lower()
    return " ".join("".join(ch if ch.isalnum() else " " for ch in stripped).split())


def looks_like_profit_operations_text(text):
    if not text or not isinstance(text, str):
        return False
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if len(lines) < 2:
        return False
    for idx in range(min(len(lines), 8)):
        ln = lines[idx]
        if "\\t" not in ln and ";" not in ln and "," not in ln:
            continue
        norm = norm_ascii_lower(ln)
        words = set(norm.split())
        has_ativo = bool(words & {"ativo", "papel", "contrato"})
        has_time = bool(words & {"abertura", "fechamento", "tempo"})
        has_metrics = (
            bool(words & {"mep", "men"})
            or "res operacao" in norm
            or "res intervalo" in norm
            or "preco compra" in norm
            or "preco venda" in norm
            or "qtd compra" in norm
        )
        if has_ativo and (has_time or has_metrics) and idx < len(lines) - 1:
            return True
    return False


def read_windows_clipboard_text():
    """Reads CF_UNICODETEXT safely on 64-bit Windows without external packages."""
    CF_UNICODETEXT = 13
    user32 = ctypes.windll.user32
    kernel32 = ctypes.windll.kernel32
    user32.OpenClipboard.argtypes = [wintypes.HWND]
    user32.OpenClipboard.restype = wintypes.BOOL
    user32.GetClipboardData.argtypes = [wintypes.UINT]
    user32.GetClipboardData.restype = c_void_p
    user32.CloseClipboard.argtypes = []
    user32.CloseClipboard.restype = wintypes.BOOL
    kernel32.GlobalLock.argtypes = [c_void_p]
    kernel32.GlobalLock.restype = c_void_p
    kernel32.GlobalUnlock.argtypes = [c_void_p]
    kernel32.GlobalUnlock.restype = wintypes.BOOL

    if not user32.OpenClipboard(None):
        return None
    try:
        handle = user32.GetClipboardData(CF_UNICODETEXT)
        if not handle:
            return None
        ptr = kernel32.GlobalLock(handle)
        if not ptr:
            return None
        try:
            return ctypes.wstring_at(ptr)
        finally:
            kernel32.GlobalUnlock(handle)
    finally:
        user32.CloseClipboard()


def clipboard_watcher_loop():
    """Camada 3: zero-CPU Windows clipboard watcher for Profit Operações Ctrl+A / Ctrl+C."""
    global latest_clipboard_report
    user32 = ctypes.windll.user32
    last_seq = 0
    try:
        last_seq = int(user32.GetClipboardSequenceNumber())
    except Exception:
        last_seq = 0
    while True:
        try:
            seq = int(user32.GetClipboardSequenceNumber())
            if seq != last_seq:
                last_seq = seq
                text = read_windows_clipboard_text()
                if text and looks_like_profit_operations_text(text):
                    non_empty = [ln for ln in text.splitlines() if ln.strip()]
                    rows_count = max(1, len(non_empty) - 1)
                    snap = {
                        "seq": seq,
                        "tsMs": int(time.time() * 1000),
                        "rowsCount": rows_count,
                        "content": text,
                    }
                    with state_lock:
                        latest_clipboard_report = snap
                    print(f"[Auditoria Camada 3] Relatório do Profit detectado no Clipboard ({rows_count} linhas)!")
        except Exception:
            pass
        time.sleep(1.0)


def probe_profit_uia_operations(force=False):
    """Camada 1: Passive Windows UI Automation probe for Profit Relatório de Performance grid."""
    global uia_status
    now_ms = int(time.time() * 1000)
    with uia_lock:
        if not force and uia_status.get("tested") and uia_status.get("supported") is False:
            return {
                "ok": True,
                "supported": False,
                "reason": uia_status.get("reason") or "Grid do Profit não expõe células via UIA.",
                "windowTitle": uia_status.get("windowTitle"),
                "rowsCount": 0,
                "rowsText": None,
                "tsMs": now_ms,
            }

        comtypes.CoInitialize()
        try:
            uia_mod = comtypes.client.GetModule("UIAutomationCore.dll")
            uia = comtypes.client.CreateObject(
                "{FF48DBA4-60EF-4201-AA87-54103EEF594E}",
                interface=uia_mod.IUIAutomation,
            )
            root = uia.GetRootElement()
            walker = uia.ControlViewWalker
            true_cond = uia.CreateTrueCondition()

            # Find top-level windows belonging to Profit / Relatório de Performance
            target_windows = []
            child = walker.GetFirstChildElement(root)
            checked_top = 0
            while child is not None and checked_top < 80:
                checked_top += 1
                try:
                    title = str(child.CurrentName or "")
                    low = norm_ascii_lower(title)
                    if (
                        "relatorio de performance" in low
                        or "profit" in low
                        or "operacoes" in low
                    ):
                        target_windows.append((title, child))
                except Exception:
                    pass
                try:
                    child = walker.GetNextSiblingElement(child)
                except Exception:
                    break

            if not target_windows:
                msg = "Janela do Profit / Relatório de Performance não localizada no desktop."
                uia_status = {
                    "tested": False,
                    "supported": None,
                    "reason": msg,
                    "windowTitle": None,
                    "rowsCount": 0,
                    "lastCheckedMs": now_ms,
                }
                return {"ok": True, "supported": False, "reason": msg, "rowsCount": 0, "rowsText": None, "tsMs": now_ms}

            # Prioritize explicit "Relatório de Performance" window first
            target_windows.sort(key=lambda item: (0 if "relatorio" in norm_ascii_lower(item[0]) else 1))

            deadline = time.time() + 1.3
            best_title = target_windows[0][0]
            collected_rows = []

            for win_title, win_el in target_windows[:4]:
                if time.time() > deadline:
                    break
                try:
                    descendants = win_el.FindAll(uia_mod.TreeScope_Descendants, true_cond)
                    total_nodes = min(int(descendants.Length), 550)
                except Exception:
                    continue

                by_y = {}
                for i in range(total_nodes):
                    if time.time() > deadline:
                        break
                    try:
                        el = descendants.GetElement(i)
                        txt = str(el.CurrentName or "").strip()
                        if not txt:
                            try:
                                val_pat = el.GetCurrentPatternAs(10002, uia_mod.IUIAutomationValuePattern)
                                if val_pat:
                                    txt = str(val_pat.CurrentValue or "").strip()
                            except Exception:
                                pass
                        if not txt or len(txt) > 120:
                            continue
                        rect = el.CurrentBoundingRectangle
                        y_bucket = int(round(rect.top / 8.0) * 8)
                        x_pos = int(rect.left)
                        if y_bucket not in by_y:
                            by_y[y_bucket] = []
                        by_y[y_bucket].append((x_pos, txt))
                    except Exception:
                        continue

                candidate_lines = []
                for y_key in sorted(by_y.keys()):
                    cells = [c[1] for c in sorted(by_y[y_key], key=lambda pair: pair[0])]
                    if len(cells) >= 4:
                        candidate_lines.append("\\t".join(cells))
                joined = "\\n".join(candidate_lines)
                if looks_like_profit_operations_text(joined):
                    best_title = win_title
                    collected_rows = candidate_lines
                    break

            if collected_rows:
                rows_text = "\\n".join(collected_rows)
                rows_count = max(1, len(collected_rows) - 1)
                uia_status = {
                    "tested": True,
                    "supported": True,
                    "reason": f"Tabela lida direto via Windows UIA ({rows_count} linhas).",
                    "windowTitle": best_title,
                    "rowsCount": rows_count,
                    "lastCheckedMs": now_ms,
                }
                return {
                    "ok": True,
                    "supported": True,
                    "reason": uia_status["reason"],
                    "windowTitle": best_title,
                    "rowsCount": rows_count,
                    "rowsText": rows_text,
                    "tsMs": now_ms,
                }

            msg = "Grid gráfico do Profit (owner-drawn) não expôs células via Windows UIA — Camada 2 (Visual) e Camada 3 (Clipboard) assumem automaticamente."
            uia_status = {
                "tested": True,
                "supported": False,
                "reason": msg,
                "windowTitle": best_title,
                "rowsCount": 0,
                "lastCheckedMs": now_ms,
            }
            return {
                "ok": True,
                "supported": False,
                "reason": msg,
                "windowTitle": best_title,
                "rowsCount": 0,
                "rowsText": None,
                "tsMs": now_ms,
            }
        except Exception as exc:
            msg = f"UI Automation indisponível neste Windows: {exc}"
            uia_status = {
                "tested": True,
                "supported": False,
                "reason": msg,
                "windowTitle": None,
                "rowsCount": 0,
                "lastCheckedMs": now_ms,
            }
            return {"ok": True, "supported": False, "reason": msg, "rowsCount": 0, "rowsText": None, "tsMs": now_ms}
        finally:
            try:
                comtypes.CoUninitialize()
            except Exception:
                pass


def expand_asset_symbols(asset_raw):
    clean = "".join(ch for ch in str(asset_raw or "").upper().strip() if ch.isalnum() or ch == "_")
    if not clean or len(clean) > 20:
        return []
    if clean.endswith("_F_0") or clean.endswith("_G_0"):
        return [(clean, clean.endswith("_G_0"))]
    if clean in FUTURES_BASES:
        return [(f"{clean}FUT_G_0", True), (f"{clean}FUT_F_0", False)]
    if clean.endswith("FUT"):
        return [(f"{clean}_G_0", True), (f"{clean}_F_0", False)]
    # Spot equity / specific contract (e.g. PETR4, VALE3, WDOM26, BOVA11)
    return [(f"{clean}_F_0", False), (f"{clean}_G_0", True)]


def parse_float(val):
    if val is None:
        return None
    if isinstance(val, (int, float)):
        return float(val) if val == val else None
    s = str(val).strip().replace("R$", "").replace("%", "").replace(" ", "")
    if not s or s.startswith("#") or s in ("-", "--"):
        return None
    if "," in s and "." in s:
        s = s.replace(".", "").replace(",", ".")
    elif "," in s:
        s = s.replace(",", ".")
    try:
        return float(s)
    except Exception:
        return None


def unpack_variant(v):
    if hasattr(v, "value"):
        return v.value
    return v


def extract_refresh_pairs(raw_arr, topic_count):
    """Normalizes 2D SAFEARRAY returned by IRtdServer.RefreshData across comtypes versions."""
    if not raw_arr or topic_count <= 0:
        return []
    if hasattr(raw_arr, "unpack"):
        try:
            raw_arr = raw_arr.unpack()
        except Exception:
            pass
    pairs = []
    try:
        # Shape A: ((tid1, tid2, ...), (val1, val2, ...))
        if (
            isinstance(raw_arr, (tuple, list))
            and len(raw_arr) == 2
            and isinstance(raw_arr[0], (tuple, list))
            and isinstance(raw_arr[1], (tuple, list))
            and len(raw_arr[0]) == len(raw_arr[1])
            and (len(raw_arr[0]) == topic_count or topic_count == 1)
        ):
            for tid, val in zip(raw_arr[0], raw_arr[1]):
                pairs.append((int(unpack_variant(tid)), unpack_variant(val)))
            return pairs
        # Shape B: ((tid1, val1), (tid2, val2), ...)
        if isinstance(raw_arr, (tuple, list)):
            for item in raw_arr:
                if isinstance(item, (tuple, list)) and len(item) == 2:
                    pairs.append((int(unpack_variant(item[0])), unpack_variant(item[1])))
            if pairs:
                return pairs
    except Exception:
        pass
    return pairs


def read_latest_profit_export():
    if not EXPORT_WATCH_DIR.exists():
        return None
    candidates = []
    try:
        for entry in EXPORT_WATCH_DIR.iterdir():
            if entry.is_file() and entry.suffix.lower() in (".csv", ".txt", ".tsv"):
                st = entry.stat()
                if st.st_size > 0 and st.st_size < 5 * 1024 * 1024:
                    candidates.append((st.st_mtime_ns, st.st_mtime, st.st_size, entry))
    except Exception:
        return None
    if not candidates:
        return None
    candidates.sort(key=lambda x: x[0], reverse=True)
    mtime_ns, mtime, fsize, best_file = candidates[0]
    cache_key = (str(best_file), mtime_ns, fsize)
    with _export_cache_lock:
        if _export_cache["key"] == cache_key and _export_cache["data"] is not None:
            return _export_cache["data"]
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            content = best_file.read_text(encoding=enc)
            data = {
                "name": best_file.name,
                "mtimeMs": int(mtime * 1000),
                "content": content,
            }
            with _export_cache_lock:
                _export_cache["key"] = cache_key
                _export_cache["data"] = data
            return data
        except Exception:
            continue
    return None


def call_connect_data(server, tid, strings):
    """Calls IRtdServer.ConnectData safely across comtypes versions without CArgObject errors."""
    str_list = list(strings)
    last_err = None
    # Attempt 1: comtypes high-level wrapper with VARIANT_SAFEARRAY + Python bool
    try:
        sa = VARIANT_SAFEARRAY.from_param(str_list)
        res = server.ConnectData(tid, sa, True)
        val = res[-1] if isinstance(res, tuple) and len(res) >= 2 else res
        return True, unpack_variant(val), None
    except Exception as exc:
        last_err = exc
    # Attempt 2: comtypes high-level wrapper with plain Python list + bool
    try:
        res = server.ConnectData(tid, str_list, True)
        val = res[-1] if isinstance(res, tuple) and len(res) >= 2 else res
        return True, unpack_variant(val), None
    except Exception as exc:
        last_err = exc
    # Attempt 3: low-level COM vtable call with explicit ctypes pointers
    try:
        low_fn = getattr(server, "_IRtdServer__com_ConnectData", None)
        if low_fn is not None:
            sa = VARIANT_SAFEARRAY.from_param(str_list)
            get_new = VARIANT_BOOL(True)
            out_var = VARIANT()
            low_fn(c_long(tid), byref(sa), byref(get_new), byref(out_var))
            return True, unpack_variant(out_var), None
    except Exception as exc:
        last_err = exc
    return False, None, str(last_err)


def call_refresh_data(server):
    """Calls IRtdServer.RefreshData safely across comtypes versions (passes int 0, not byref)."""
    last_err = None
    # Attempt 1: comtypes high-level wrapper (auto-wraps [in, out] c_long from Python int 0)
    try:
        refreshed = server.RefreshData(0)
        if isinstance(refreshed, tuple) and len(refreshed) == 2:
            return int(refreshed[0] or 0), refreshed[1]
        return 0, refreshed
    except Exception as exc:
        last_err = exc
    # Attempt 2: low-level COM vtable call with explicit c_long + VARIANT_SAFEARRAY pointers
    low_fn = getattr(server, "_IRtdServer__com_RefreshData", None)
    if low_fn is not None:
        t_count = c_long(0)
        out_arr = VARIANT_SAFEARRAY()
        low_fn(byref(t_count), byref(out_arr))
        return int(t_count.value), out_arr
    raise last_err


def rtd_worker_loop():
    global latest_payload
    comtypes.CoInitialize()
    backoff_sec = 2.0
    while True:
        server = None
        try:
            server = comtypes.client.CreateObject("RTDTrading.RTDServer", interface=IRtdServer)
            cb = RtdCallback()
            cb_ptr = cb.QueryInterface(IRTDUpdateEvent)
            start_code = server.ServerStart(cb_ptr)
            if start_code is not None and int(start_code) <= 0:
                raise RuntimeError(f"ServerStart retornou {start_code}")

            topic_map = {}
            quotes = {}
            tick_windows = {}
            subscribed_syms = set()
            next_topic_id = 1
            connected_topics = 0
            first_connect_err = None
            first_tick_logged = False

            def subscribe_symbol(sym, is_replay, now_ms):
                nonlocal next_topic_id, connected_topics, first_connect_err, first_tick_logged
                if sym in subscribed_syms:
                    return
                subscribed_syms.add(sym)
                quotes[sym] = {"symbol": sym, "isReplay": is_replay}
                tick_windows[sym] = collections.deque(maxlen=120)
                for rtd_field, json_key in FIELDS:
                    tid = next_topic_id
                    next_topic_id += 1
                    ok, val, err_msg = call_connect_data(server, tid, [sym, rtd_field])
                    if ok:
                        topic_map[tid] = (sym, json_key)
                        connected_topics += 1
                        if val is not None:
                            quotes[sym][json_key] = val
                            if json_key == "ult":
                                p = parse_float(val)
                                if p is not None and p > 0:
                                    tick_windows[sym].append({"tsMs": now_ms, "ult": p})
                                    if not first_tick_logged:
                                        first_tick_logged = True
                                        print(f"[RTD] Primeira cotação recebida: {sym} = {p}")
                    elif first_connect_err is None and err_msg:
                        first_connect_err = f"{sym}/{rtd_field}: {err_msg}"

            now_ms = int(time.time() * 1000)
            for sym, is_replay in DEFAULT_SYMBOLS:
                subscribe_symbol(sym, is_replay, now_ms)

            if connected_topics == 0:
                raise RuntimeError(f"Nenhum tópico RTD aceito ({first_connect_err or 'verifique Profit Pro RTD'})")

            backoff_sec = 2.0
            print(f"[RTD] Conectado a RTDTrading.RTDServer ({connected_topics} tópicos ativos).")
            if first_connect_err:
                print(f"[RTD] Aviso em tópico opcional: {first_connect_err}")

            last_heartbeat_ms = now_ms
            last_publish_ms = 0
            consecutive_refresh_errors = 0
            while True:
                pump_windows_messages()
                now_ms = int(time.time() * 1000)
                cutoff_ms = now_ms - TICK_WINDOW_MS
                data_changed = False

                # Subscribe dynamically to any new asset requested by Diário Vivo (?asset=...)
                with state_lock:
                    pending = list(requested_assets)
                    requested_assets.clear()
                for asset_name in pending:
                    for sym, is_replay in expand_asset_symbols(asset_name):
                        if sym not in subscribed_syms:
                            subscribe_symbol(sym, is_replay, now_ms)
                            data_changed = True
                            print(f"[RTD] Assinatura dinâmica adicionada: {sym}")

                try:
                    count_val, raw_arr = call_refresh_data(server)
                    consecutive_refresh_errors = 0

                    if count_val > 0 and raw_arr:
                        for tid, val in extract_refresh_pairs(raw_arr, count_val):
                            info = topic_map.get(tid)
                            if info:
                                sym, json_key = info
                                if quotes[sym].get(json_key) != val:
                                    quotes[sym][json_key] = val
                                    data_changed = True
                                if json_key == "ult":
                                    p = parse_float(val)
                                    if p is not None and p > 0:
                                        dq = tick_windows[sym]
                                        if not dq or dq[-1]["ult"] != p or (now_ms - dq[-1]["tsMs"]) >= 40:
                                            dq.append({"tsMs": now_ms, "ult": p})
                                            data_changed = True
                                        if not first_tick_logged:
                                            first_tick_logged = True
                                            print(f"[RTD] Primeira cotação recebida: {sym} = {p}")

                    if now_ms - last_heartbeat_ms >= 5000:
                        last_heartbeat_ms = now_ms
                        try:
                            hb = server.Heartbeat()
                            if hb is not None and int(hb) <= 0:
                                raise RuntimeError("Profit RTD Heartbeat encerrado")
                        except Exception:
                            raise

                    pruned_any = False
                    for dq in tick_windows.values():
                        while dq and dq[0]["tsMs"] < cutoff_ms:
                            dq.popleft()
                            pruned_any = True

                    if data_changed or pruned_any or (now_ms - last_publish_ms >= 1000):
                        last_publish_ms = now_ms
                        snapshot_quotes = {}
                        for sym, q in quotes.items():
                            dq = tick_windows[sym]
                            q_copy = dict(q)
                            if dq:
                                prices = [item["ult"] for item in dq]
                                q_copy["high2s"] = max(prices)
                                q_copy["low2s"] = min(prices)
                                q_copy["recentTicks"] = list(dq)[-40:]
                            snapshot_quotes[sym] = q_copy

                        with state_lock:
                            latest_payload = {
                                "ok": True,
                                "source": "PROFIT_RTD",
                                "connectorVersion": CONNECTOR_VERSION,
                                "tsMs": now_ms,
                                "exportWatchDir": str(EXPORT_WATCH_DIR),
                                "quotes": snapshot_quotes,
                            }
                except Exception as exc:
                    consecutive_refresh_errors += 1
                    print(f"[RTD] Aviso RefreshData ({consecutive_refresh_errors}/5): {exc}")
                    if consecutive_refresh_errors >= 5:
                        break
                    time.sleep(0.4)
                time.sleep(POLL_INTERVAL_SEC)
        except Exception as exc:
            with state_lock:
                latest_payload = {
                    "ok": False,
                    "source": "PROFIT_RTD",
                    "connectorVersion": CONNECTOR_VERSION,
                    "tsMs": int(time.time() * 1000),
                    "exportWatchDir": str(EXPORT_WATCH_DIR),
                    "quotes": {},
                    "error": f"Profit RTD indisponível: {exc}",
                }
            print(f"[RTD] Aguardando Profit Pro ({exc})... tentando novamente em {backoff_sec:.0f}s")
            time.sleep(backoff_sec)
            backoff_sec = min(15.0, backoff_sec * 1.5)
        finally:
            if server is not None:
                try:
                    server.ServerTerminate()
                except Exception:
                    pass
                server = None
            cb_ptr = None
            cb = None


class _ConnectorHttpServer(ThreadingHTTPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        return


class RtdHttpHandler(BaseHTTPRequestHandler):
    def _send_cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Cache-Control", "no-store")

    def _write_json(self, status, payload):
        try:
            body = json.dumps(payload, ensure_ascii=False, default=str).encode("utf-8")
            self.send_response(status)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def do_OPTIONS(self):
        try:
            self.send_response(204)
            self._send_cors_headers()
            self.end_headers()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def do_POST(self):
        parsed_url = urlparse(self.path)
        route = parsed_url.path
        if route not in ("/hf-config", "/bundle-config", "/bundle-probe"):
            try:
                self.send_response(404)
                self._send_cors_headers()
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            return
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
            raw = self.rfile.read(min(length, 65536)) if length > 0 else b"{}"
            cfg = json.loads(raw.decode("utf-8"))
            if route == "/bundle-probe":
                rel = cfg.get("relRect") or {}
                rx = max(0.0, min(0.99, float(rel.get("x", 0) or 0)))
                ry = max(0.0, min(0.99, float(rel.get("y", 0) or 0)))
                rw = max(0.01, min(1.0 - rx, float(rel.get("w", 0.05) or 0.05)))
                rh = max(0.01, min(1.0 - ry, float(rel.get("h", 0.02) or 0.02)))
                mons = enum_windows_monitors()
                probes = []
                screen_dc = None
                try:
                    _configure_gdi_signatures()
                    screen_dc = ctypes.windll.user32.GetDC(None)
                    if screen_dc:
                        for mon in mons:
                            left = int(round(mon["left"] + rx * mon["width"]))
                            top = int(round(mon["top"] + ry * mon["height"]))
                            w = max(8, min(640, int(round(rw * mon["width"]))))
                            h = max(8, min(160, int(round(rh * mon["height"]))))
                            cap = capture_rect_rgba(screen_dc, left, top, w, h)
                            if cap:
                                rgba_bytes, cw, ch = cap
                                probes.append({
                                    "monitorIndex": mon["index"],
                                    "left": left,
                                    "top": top,
                                    "width": cw,
                                    "height": ch,
                                    "rgbaB64": base64.b64encode(rgba_bytes).decode("ascii"),
                                })
                finally:
                    if screen_dc:
                        try:
                            ctypes.windll.user32.ReleaseDC(None, screen_dc)
                        except Exception:
                            pass
                self._write_json(200, {"ok": True, "probes": probes})
                return

            if route == "/bundle-config":
                enabled = bool(cfg.get("enabled", False))
                idle_hz = max(15, min(60, int(cfg.get("idleHz", 30) or 30)))
                active_hz = max(30, min(120, int(cfg.get("activeHz", 90) or 90)))
                reset_flag = bool(cfg.get("reset", False))
                clean_rois = {}
                raw_rois = cfg.get("rois") or {}
                if isinstance(raw_rois, dict):
                    for kind in ("qtd", "medio", "res_aberto", "res_dia", "ultimo"):
                        r = raw_rois.get(kind)
                        if isinstance(r, dict):
                            w = int(r.get("width", 0) or 0)
                            h = int(r.get("height", 0) or 0)
                            if w >= 8 and h >= 8:
                                clean_rois[kind] = {
                                    "left": int(r.get("left", 0) or 0),
                                    "top": int(r.get("top", 0) or 0),
                                    "width": min(640, w),
                                    "height": min(160, h),
                                }
                with bundle_lock:
                    if reset_flag:
                        sealed_bundles.clear()
                    prev_qtd = bundle_state["rois"].get("qtd")
                    bundle_state["enabled"] = enabled and ("qtd" in clean_rois)
                    bundle_state["idleHz"] = idle_hz
                    bundle_state["activeHz"] = active_hz
                    bundle_state["rois"] = clean_rois
                    if reset_flag or prev_qtd != clean_rois.get("qtd"):
                        bundle_state["roiGen"] = int(bundle_state.get("roiGen", 0) or 0) + 1
                    if not bundle_state["enabled"]:
                        bundle_state["actualHz"] = 0.0
                    is_enabled_now = bool(bundle_state["enabled"])
                bundle_wake_event.set()
                if not is_enabled_now:
                    # Wait briefly so bundle_capture_loop finishes sealing any open/settling trade before HTTP 200 returns
                    bundle_idle_event.wait(timeout=0.8)
                with bundle_lock:
                    payload = {
                        "ok": True,
                        "enabled": bundle_state["enabled"],
                        "idleHz": bundle_state["idleHz"],
                        "activeHz": bundle_state["activeHz"],
                        "sealedCount": len(sealed_bundles),
                        "connectorVersion": CONNECTOR_VERSION,
                        "rois": dict(bundle_state["rois"]),
                    }
                if payload["enabled"]:
                    print(f"[Diário Vivo] Captura Lossless ativa ({idle_hz}/{active_hz} Hz): {', '.join(clean_rois.keys())}")
                self._write_json(200, payload)
                return

            enabled = bool(cfg.get("enabled", False))
            hz = max(15, min(240, int(cfg.get("hz", 30) or 30)))
            clean_rois = {}
            raw_rois = cfg.get("rois") or {}
            if isinstance(raw_rois, dict):
                for kind in ("ultimo", "res_aberto"):
                    r = raw_rois.get(kind)
                    if isinstance(r, dict):
                        w = int(r.get("width", 0) or 0)
                        h = int(r.get("height", 0) or 0)
                        if w >= 8 and h >= 8:
                            clean_rois[kind] = {
                                "left": int(r.get("left", 0) or 0),
                                "top": int(r.get("top", 0) or 0),
                                "width": min(640, w),
                                "height": min(160, h),
                            }
            with hf_lock:
                hf_state["enabled"] = enabled and len(clean_rois) > 0
                hf_state["targetHz"] = hz
                hf_state["rois"] = clean_rois
                if not hf_state["enabled"]:
                    hf_state["actualHz"] = 0.0
                payload = {
                    "ok": True,
                    "enabled": hf_state["enabled"],
                    "targetHz": hf_state["targetHz"],
                    "actualHz": hf_state["actualHz"],
                    "rois": dict(hf_state["rois"]),
                }
            hf_wake_event.set()
            if payload["enabled"]:
                print(f"[Turbo HF] Ativo em {hz} Hz para: {', '.join(clean_rois.keys())}")
            self._write_json(200, payload)
        except Exception as exc:
            self._write_json(400, {"ok": False, "error": str(exc)})

    def do_GET(self):
        parsed_url = urlparse(self.path)
        route = parsed_url.path
        qs = parse_qs(parsed_url.query)
        asset_param = qs.get("asset", [None])[0]
        if asset_param:
            with state_lock:
                requested_assets.add(asset_param)

        if route == "/profit-exports":
            payload = {
                "ok": True,
                "watchDir": str(EXPORT_WATCH_DIR),
                "latestFile": read_latest_profit_export(),
            }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/profit-audit":
            with state_lock:
                clip_snap = latest_clipboard_report
            with uia_lock:
                uia_snap = dict(uia_status)
            payload = {
                "ok": True,
                "watchDir": str(EXPORT_WATCH_DIR),
                "latestFile": read_latest_profit_export(),
                "latestClipboard": clip_snap,
                "uiaStatus": uia_snap,
            }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/profit-uia":
            force_flag = qs.get("force", ["0"])[0] == "1"
            payload = probe_profit_uia_operations(force=force_flag)
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/hf-monitors":
            with hf_lock:
                payload = {
                    "ok": True,
                    "monitors": enum_windows_monitors(),
                    "enabled": hf_state["enabled"],
                    "targetHz": hf_state["targetHz"],
                    "actualHz": hf_state["actualHz"],
                    "changesCaptured": hf_state["changesCaptured"],
                    "rois": dict(hf_state["rois"]),
                }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/hf-frames":
            try:
                since_seq = int(qs.get("sinceSeq", ["0"])[0] or "0")
            except Exception:
                since_seq = 0
            with hf_lock:
                frames = [f for f in hf_frames_ring if f["seq"] > since_seq][-80:]
                payload = {
                    "ok": True,
                    "enabled": hf_state["enabled"],
                    "targetHz": hf_state["targetHz"],
                    "actualHz": hf_state["actualHz"],
                    "latestSeq": hf_state["latestSeq"],
                    "changesCaptured": hf_state["changesCaptured"],
                    "frames": frames,
                }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/bundle-status":
            with bundle_lock:
                payload = {
                    "ok": True,
                    "enabled": bundle_state["enabled"],
                    "phase": bundle_state["phase"],
                    "inPosition": bundle_state["inPosition"],
                    "side": bundle_state["side"],
                    "activeBundleId": bundle_state["activeBundleId"],
                    "startedMs": bundle_state["startedMs"],
                    "lastClosedMs": bundle_state["lastClosedMs"],
                    "sealedCount": len(sealed_bundles),
                    "actualHz": bundle_state["actualHz"],
                    "targetHz": bundle_state["targetHz"],
                    "capturedFrames": bundle_state["capturedFrames"],
                    "roisCount": len(bundle_state["rois"]),
                    "connectorVersion": CONNECTOR_VERSION,
                    "lastError": bundle_state["lastError"],
                    "lastDetectedSide": bundle_state["lastDetectedSide"],
                    "lastBuyPx": bundle_state["lastBuyPx"],
                    "lastRedPx": bundle_state["lastRedPx"],
                    "lastBrightPx": bundle_state["lastBrightPx"],
                    "idleBrightBaseline": bundle_state["idleBrightBaseline"],
                    "lastQtdRect": bundle_state["lastQtdRect"],
                }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route == "/bundle-pop":
            popped = None
            remaining = 0
            with bundle_lock:
                if sealed_bundles:
                    popped = sealed_bundles.popleft()
                remaining = len(sealed_bundles)
            payload = {
                "ok": True,
                "bundle": _serialize_sealed_bundle(popped) if popped is not None else None,
                "remaining": remaining,
            }
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        elif route in ("/rtd", "/health", "/"):
            with state_lock:
                body = json.dumps(latest_payload, ensure_ascii=False, default=str).encode("utf-8")
        else:
            try:
                self.send_response(404)
                self._send_cors_headers()
                self.end_headers()
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                pass
            return
        try:
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass

    def log_message(self, format, *args):
        return


def main():
    enable_dpi_awareness()
    set_below_normal_priority()
    worker = threading.Thread(target=rtd_worker_loop, daemon=True)
    worker.start()
    clip_worker = threading.Thread(target=clipboard_watcher_loop, daemon=True)
    clip_worker.start()
    hf_worker = threading.Thread(target=hf_capture_loop, daemon=True)
    hf_worker.start()
    bundle_worker = threading.Thread(target=bundle_capture_loop, daemon=True)
    bundle_worker.start()
    httpd = _ConnectorHttpServer(("127.0.0.1", PORT), RtdHttpHandler)
    print(f"[Diário Vivo] Conector rodando em http://127.0.0.1:{PORT}/rtd")
    print(f"[Diário Vivo] Pasta monitorada de CSV do Profit: {EXPORT_WATCH_DIR}")
    print("[Diário Vivo] Captura Lossless 30/90 Hz (5 máscaras), RTD, UIA e Clipboard ativos em prioridade leve!")
    print("[Diário Vivo] Não precisa abrir Excel. Deixe esta janela minimizada durante o pregão.")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\\n[Diário Vivo] Conector encerrado.")
        httpd.server_close()


if __name__ == "__main__":
    main()
`;
}

function encodeUtf8Base64(text: string): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(text, 'utf8').toString('base64');
  }
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Generates a 1-click self-contained Windows launcher (`Conector-Diario-Vivo.bat`)
 * designed for non-technical multi-user setups:
 *  - No Excel and no copying RTD formulas needed
 *  - Auto-checks Python 3 (offers winget install if absent)
 *  - Auto-installs pure-Python comtypes (native COM vtable IRtdServer/IRTDUpdateEvent)
 *  - Extracts the embedded Python bridge into `%LOCALAPPDATA%\DiarioVivo\`
 *  - Launches the RTD + Profit Export Watcher bridge immediately
 */
export function buildWindowsConnectorBat(port = 8765): string {
  const pySource = buildWindowsRtdBridgeScript(port);
  const b64 = encodeUtf8Base64(pySource);
  // Split base64 into clean 76-char lines for certutil / PowerShell decoding on Windows
  const b64Lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) {
    b64Lines.push(b64.slice(i, i + 76));
  }

  return [
    '@echo off',
    'setlocal EnableExtensions',
    'chcp 65001 >nul',
    'title Conector Diario Vivo - Profit Pro RTD',
    'echo ============================================================',
    'echo   CONECTOR DIARIO VIVO - Profit Pro RTD + Auto-Conciliacao',
    'echo   Nao precisa abrir Excel nem copiar formulas do Profit!',
    'echo ============================================================',
    'echo.',
    '',
    'set "APP_DIR=%LOCALAPPDATA%\\DiarioVivo"',
    'if not exist "%APP_DIR%" mkdir "%APP_DIR%"',
    'set "PY_SCRIPT=%APP_DIR%\\diario_vivo_rtd_bridge.py"',
    'set "SELF_FILE=%~f0"',
    '',
    'echo [1/4] Extraindo conector em %APP_DIR%...',
    'if exist "%PY_SCRIPT%" del /f /q "%PY_SCRIPT%" >nul 2>&1',
    'powershell -NoProfile -ExecutionPolicy Bypass -Command "$lines = Get-Content -LiteralPath $env:SELF_FILE; $idx = [Array]::IndexOf($lines, \'::PAYLOAD_BASE64_START\'); if ($idx -ge 0) { $b64 = ($lines[($idx+1)..($lines.Length-1)] -join \'\').Trim(); [IO.File]::WriteAllBytes($env:PY_SCRIPT, [Convert]::FromBase64String($b64)) }"',
    'if exist "%PY_SCRIPT%" goto :CHECK_PYTHON',
    'echo.',
    'echo [ERRO] Nao foi possivel extrair o script do conector.',
    'echo Dica: clique com o botao direito no arquivo .bat ^> Propriedades ^> Desbloquear.',
    'pause',
    'exit /b 1',
    '',
    ':CHECK_PYTHON',
    'echo [2/4] Verificando Python 3...',
    'set "PY_CMD="',
    'py -3 -c "import sys; raise SystemExit(0 if sys.version_info[0]>=3 else 1)" >nul 2>&1',
    'if not errorlevel 1 set "PY_CMD=py -3"',
    'if defined PY_CMD goto :CHECK_COMTYPES',
    'python -c "import sys; raise SystemExit(0 if sys.version_info[0]>=3 else 1)" >nul 2>&1',
    'if not errorlevel 1 set "PY_CMD=python"',
    'if defined PY_CMD goto :CHECK_COMTYPES',
    '',
    'echo [INFO] Python 3 nao encontrado. Tentando instalar automaticamente via winget...',
    'winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements',
    'echo.',
    'echo [INFO] Se o Python acabou de instalar, feche esta janela e de 2 cliques neste arquivo novamente.',
    'echo [INFO] Se o winget nao estiver disponivel, instale Python 3 em https://www.python.org/downloads/ marcando Add Python to PATH.',
    'pause',
    'exit /b 0',
    '',
    ':CHECK_COMTYPES',
    'echo [3/4] Verificando modulo Windows COM comtypes...',
    '%PY_CMD% -c "import comtypes, comtypes.client" >nul 2>&1',
    'if not errorlevel 1 goto :START_BRIDGE',
    'echo [INFO] Instalando modulo comtypes pela primeira vez - aguarde...',
    '%PY_CMD% -m pip install --upgrade comtypes',
    '%PY_CMD% -c "import comtypes, comtypes.client" >nul 2>&1',
    'if not errorlevel 1 goto :START_BRIDGE',
    'echo.',
    'echo [ERRO] Falha ao instalar comtypes automaticamente.',
    'echo Tente executar manualmente: %PY_CMD% -m pip install comtypes',
    'pause',
    'exit /b 1',
    '',
    ':START_BRIDGE',
    'echo [4/4] Iniciando Conector Diario Vivo em http://127.0.0.1:' + port + '/rtd ...',
    'echo [DICA] Deixe o Profit Pro aberto com Exportar em Tempo Real / RTD ativado e minimize esta janela.',
    'echo [DICA] Quem opera Profit One em mesa proprietaria nao tem RTD; use o sensor de tela + Print Ctrl+V.',
    'echo.',
    '%PY_CMD% "%PY_SCRIPT%"',
    'echo.',
    'echo [INFO] Conector encerrado. Pressione qualquer tecla para fechar.',
    'pause',
    'exit /b 0',
    '::PAYLOAD_BASE64_START',
    ...b64Lines,
    '',
  ].join('\r\n');
}

