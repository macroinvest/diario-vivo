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
export const CONNECTOR_VERSION = '2.0.6';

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

export interface RunningPlatformProc {
  pid: number;
  name: string;
  hasVisibleWindow: boolean;
  ageSec: number;
}

export interface ComRtdGuardInput {
  armed: boolean;
  localServer32?: string | null;
  inprocServer32?: string | null;
  runningProcesses: RunningPlatformProc[];
  failedHostPid?: number;
}

export interface ComRtdGuardDecision {
  allow: boolean;
  clsCtx: 'INPROC_ONLY' | 'LOCAL_SERVER' | 'NONE';
  hostPid: number;
  reason?: string;
}

const PROFIT_PLATFORM_PREFIXES = [
  'profitchart',
  'profitpro',
  'profitone',
  'profitultra',
  'profitplus',
  'profit',
  'clearpro',
  'ricotrader',
  'torotrader',
  'genialtrader',
  'xptrader',
  'vector',
];

function extractWindowsExeBaseName(cmdLine: string): string {
  const s = cmdLine.trim();
  if (!s) return '';
  let pathPart = s;
  if (s.startsWith('"')) {
    const endQuote = s.indexOf('"', 1);
    pathPart = endQuote > 1 ? s.slice(1, endQuote) : s.replace(/^"+|"+$/g, '');
  } else {
    const exeIdx = s.toLowerCase().indexOf('.exe');
    if (exeIdx >= 0) {
      pathPart = s.slice(0, exeIdx + 4);
    } else {
      const sp = s.indexOf(' ');
      pathPart = sp > 0 ? s.slice(0, sp) : s;
    }
  }
  const base = pathPart.split(/[\\/]/).pop() ?? '';
  return base.replace(/\.exe$/i, '').trim().toLowerCase();
}

function detectPlatformHint(serverPath: string): 'blackarrow' | 'profit' | null {
  const low = serverPath.toLowerCase();
  if (low.includes('blackarrow')) return 'blackarrow';
  if (low.includes('profit')) return 'profit';
  return null;
}

function isProfitPlatformName(nameLower: string): boolean {
  return PROFIT_PLATFORM_PREFIXES.some((p) => nameLower === p || nameLower.startsWith(p));
}

function findReadyPlatformProc(
  procs: RunningPlatformProc[],
  hint: 'blackarrow' | 'profit' | null
): RunningPlatformProc | null {
  for (const p of procs) {
    const low = p.name.trim().toLowerCase().replace(/\.exe$/i, '');
    if (!p.hasVisibleWindow || p.ageSec < 6) continue;
    if (hint === 'blackarrow') {
      if (low.includes('blackarrow')) return p;
      continue;
    }
    if (hint === 'profit') {
      if (low.includes('blackarrow')) continue;
      if (isProfitPlatformName(low)) return p;
      continue;
    }
    if (isProfitPlatformName(low) || low.includes('blackarrow')) return p;
  }
  return null;
}

/**
 * Pure mirror of the Windows NativeAOT COM RTD zero-auto-launch guard.
 * Guarantees Diário Vivo NEVER calls CoCreateInstance in a way that launches Profit or BlackArrow.
 */
export function evaluateComRtdActivationGuard(input: ComRtdGuardInput): ComRtdGuardDecision {
  if (!input.armed) {
    return {
      allow: false,
      clsCtx: 'NONE',
      hostPid: 0,
      reason: 'RTD em espera — conecta apenas durante sessão Ao Vivo com o Profit já aberto.',
    };
  }
  const localServer = (input.localServer32 ?? '').trim();
  const inprocServer = (input.inprocServer32 ?? '').trim();
  if (!localServer && !inprocServer) {
    return {
      allow: false,
      clsCtx: 'NONE',
      hostPid: 0,
      reason: 'Servidor COM RTDTrading.RTDServer sem executável/DLL no registro.',
    };
  }

  const checkLatch = (pid: number): ComRtdGuardDecision | null => {
    if (pid > 0 && input.failedHostPid && input.failedHostPid === pid) {
      return {
        allow: false,
        clsCtx: 'NONE',
        hostPid: pid,
        reason: 'Profit aberto sem RTD ativo (ative Exportar em Tempo Real no Profit e reinicie a sessão).',
      };
    }
    return null;
  };

  if (inprocServer) {
    const hint = detectPlatformHint(inprocServer);
    const plat = findReadyPlatformProc(input.runningProcesses, hint);
    if (!plat) {
      return {
        allow: false,
        clsCtx: 'NONE',
        hostPid: 0,
        reason:
          hint === 'blackarrow'
            ? 'RTD registrado para BlackArrow (fechado) — Diário Vivo não abre plataformas automaticamente.'
            : 'Aguardando Profit aberto pelo usuário (Diário Vivo nunca abre o Profit/BlackArrow sozinho).',
      };
    }
    const latched = checkLatch(plat.pid);
    if (latched) return latched;
    return { allow: true, clsCtx: 'INPROC_ONLY', hostPid: plat.pid };
  }

  const targetExe = extractWindowsExeBaseName(localServer);
  if (!targetExe) {
    return {
      allow: false,
      clsCtx: 'NONE',
      hostPid: 0,
      reason: 'Caminho LocalServer32 do RTD inválido — ativação COM bloqueada por segurança.',
    };
  }

  const isHelper = targetExe.includes('rtd') || targetExe === 'nelogicartd';
  if (!isHelper) {
    const exact = input.runningProcesses.find(
      (p) =>
        p.name.trim().toLowerCase().replace(/\.exe$/i, '') === targetExe &&
        p.hasVisibleWindow &&
        p.ageSec >= 6
    );
    if (!exact) {
      return {
        allow: false,
        clsCtx: 'NONE',
        hostPid: 0,
        reason: targetExe.includes('blackarrow')
          ? 'RTD no Windows está apontando para BlackArrow (fechado) — bloqueado para não abrir o BlackArrow.'
          : `Aguardando ${targetExe}.exe já aberto pelo usuário (Diário Vivo nunca abre plataformas automaticamente).`,
      };
    }
    const latched = checkLatch(exact.pid);
    if (latched) return latched;
    return { allow: true, clsCtx: 'LOCAL_SERVER', hostPid: exact.pid };
  }

  const helperHint = detectPlatformHint(localServer);
  const plat = findReadyPlatformProc(input.runningProcesses, helperHint);
  if (!plat) {
    return {
      allow: false,
      clsCtx: 'NONE',
      hostPid: 0,
      reason:
        helperHint === 'blackarrow'
          ? 'RTD do Windows aponta para BlackArrow (fechado) — bloqueado para não abrir o BlackArrow.'
          : 'Aguardando Profit já aberto pelo usuário (Diário Vivo nunca abre o Profit/BlackArrow automaticamente).',
    };
  }
  if (!helperHint) {
    const helperRunning = input.runningProcesses.some(
      (p) => p.name.trim().toLowerCase().replace(/\.exe$/i, '') === targetExe
    );
    if (!helperRunning) {
      return {
        allow: false,
        clsCtx: 'NONE',
        hostPid: 0,
        reason: `Aguardando ${targetExe}.exe ativo (ative Exportar em Tempo Real no Profit).`,
      };
    }
  }
  const latched = checkLatch(plat.pid);
  if (latched) return latched;
  return { allow: true, clsCtx: 'LOCAL_SERVER', hostPid: plat.pid };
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

export interface RtdBundleTick {
  tsMs: number;
  ult: number | null;
  agrSaldo?: number | null;
}

export interface RtdEntrySnapshot {
  symbol: string;
  ult: number | null;
  ocp: number | null;
  ovd: number | null;
  ptax: number | null;
  aju: number | null;
  fec: number | null;
  agrSaldo: number | null;
  isReplay: boolean;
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
  rtdTicksBySym?: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot>;
  protocol?: 'DVBD' | 'JSON';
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
  payload?: RtdBridgePayload | null | undefined;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot> | null | undefined;
  ativoBase: string;
  lado: 'COMPRA' | 'VENDA' | null | undefined;
  entryPrice: number | null | undefined;
  preferReplay?: boolean;
  workspace?: Partial<Workspace> | null;
}): Partial<FichaTecnica> {
  const { payload, rtdEntrySnapshot, ativoBase, lado, entryPrice, preferReplay = false, workspace } = params;
  const hasPayload = Boolean(payload && payload.quotes);
  const hasSnapshot = Boolean(rtdEntrySnapshot && Object.keys(rtdEntrySnapshot).length > 0);
  if (!hasPayload && !hasSnapshot) return {};

  const base = resolveBaseTicker(workspace, ativoBase) || (ativoBase || 'WDO').toUpperCase().trim();
  const activeSel = hasPayload ? selectRtdQuoteForAsset(payload, base, preferReplay) : null;

  // Prefer frozen entry snapshot fields when available so post-trade drift never overwrites entry POI/aggressor
  const pickSnapshot = (ticker: string): RtdEntrySnapshot | null => {
    if (!rtdEntrySnapshot) return null;
    const t = ticker.toUpperCase();
    const candidates = Object.entries(rtdEntrySnapshot).filter(([sym]) => {
      const up = sym.toUpperCase();
      return up.startsWith(`${t}FUT_`) || up.startsWith(`${t}_`) || up === t;
    });
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const aRep = a[0].toUpperCase().endsWith('_G_0') || Boolean(a[1]?.isReplay);
      const bRep = b[0].toUpperCase().endsWith('_G_0') || Boolean(b[1]?.isReplay);
      if ((aRep === preferReplay) !== (bRep === preferReplay)) return aRep === preferReplay ? -1 : 1;
      return 0;
    });
    return candidates[0][1] ?? null;
  };

  const snap = pickSnapshot(base);
  const activeQ = activeSel?.quote ?? null;
  if (!activeQ && !snap) return {};

  const agrSaldo = snap?.agrSaldo ?? activeQ?.agrSaldo ?? null;
  const aju = snap?.aju ?? activeQ?.aju ?? null;
  const aja = activeQ?.aja ?? null;
  const max = activeQ?.max ?? null;
  const min = activeQ?.min ?? null;
  const fec = snap?.fec ?? activeQ?.fec ?? null;
  const ptax = snap?.ptax ?? activeQ?.ptax ?? null;

  const patch: Partial<FichaTecnica> = {};

  // 1. Saldo de Agressão (AGRSALDO)
  if (agrSaldo != null && Number.isFinite(agrSaldo)) {
    if (agrSaldo > 0) patch.saldo_agressao = 'Positivo';
    else if (agrSaldo < 0) patch.saldo_agressao = 'Negativo';
    else patch.saldo_agressao = 'Neutro';
  }

  // 2. Alinhamento Interno (DI1FUT, WINFUT, Saldo Agressão)
  if (lado === 'COMPRA' || lado === 'VENDA') {
    const corrMap = workspace?.matriz_ativo_fator?.[base] ?? DEFAULT_ATIVO_FATOR_B3[base] ?? {};
    const aligned: string[] = [];

    const diSel = hasPayload ? selectRtdQuoteForAsset(payload, 'DI1', preferReplay) : null;
    const diMove = diSel?.quote.varPct ?? diSel?.quote.varPts ?? null;
    if (diMove != null && Math.abs(diMove) > 1e-6) {
      if (isFactorAligned(lado, corrMap.DI1FUT ?? (base === 'WIN' || base === 'IND' ? 'INVERSO' : 'DIRETO'), Math.sign(diMove))) {
        aligned.push('DI1FUT');
      }
    }

    if (base !== 'WIN' && base !== 'IND') {
      const winSel = hasPayload ? selectRtdQuoteForAsset(payload, 'WIN', preferReplay) : null;
      const winMove = winSel?.quote.varPct ?? winSel?.quote.varPts ?? null;
      if (winMove != null && Math.abs(winMove) > 1e-6) {
        if (isFactorAligned(lado, corrMap.WINFUT ?? 'INVERSO', Math.sign(winMove))) {
          aligned.push('WINFUT');
        }
      }
    }

    if (agrSaldo != null && Math.abs(agrSaldo) > 1e-6) {
      if (isFactorAligned(lado, 'DIRETO', Math.sign(agrSaldo))) {
        aligned.push('Saldo Agressão');
      }
    }

    if (aligned.length > 0) {
      patch.alinhamento_interno = aligned;
    }
  }

  // 3. Ponto de Interesse (Ajuste / Extremidade Máx-Mín / PTEC Fechamento-PTAX)
  const effectiveEntryPrice = entryPrice != null && Number.isFinite(entryPrice) && entryPrice > 0 ? entryPrice : snap?.ult ?? null;
  if (effectiveEntryPrice != null && Number.isFinite(effectiveEntryPrice) && effectiveEntryPrice > 0) {
    const proximity = base === 'WIN' || base === 'IND' ? 100 : 2.5;
    const pois: string[] = [];
    const near = (ref: number | null) =>
      ref != null && Number.isFinite(ref) && ref > 0 && Math.abs(effectiveEntryPrice - ref) <= proximity;

    if (near(aju) || near(aja)) {
      pois.push('AJUSTE');
    }
    if (near(max) || near(min)) {
      pois.push('EXTREMIDADE');
    }
    if (near(fec) || near(ptax)) {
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
import struct
import sys
import threading
import time
import traceback
import unicodedata
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

class _NullStream:
    def write(self, _s):
        return 0
    def flush(self):
        pass

if sys.stdout is None:
    sys.stdout = _NullStream()
elif hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
if sys.stderr is None:
    sys.stderr = _NullStream()
elif hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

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
POLL_INTERVAL_IDLE_SEC = 0.20
POLL_INTERVAL_ACTIVE_SEC = 0.025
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
    ("INDFUT_G_0", True),   # [R] INDFUT (Replay)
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


_msg_wait_configured = False


def _configure_msg_wait_signatures():
    global _msg_wait_configured
    if _msg_wait_configured:
        return
    try:
        user32 = ctypes.windll.user32
        user32.MsgWaitForMultipleObjects.argtypes = [
            wintypes.DWORD,
            c_void_p,
            wintypes.BOOL,
            wintypes.DWORD,
            wintypes.DWORD,
        ]
        user32.MsgWaitForMultipleObjects.restype = wintypes.DWORD
        user32.PeekMessageW.argtypes = [
            POINTER(wintypes.MSG),
            wintypes.HWND,
            wintypes.UINT,
            wintypes.UINT,
            wintypes.UINT,
        ]
        user32.PeekMessageW.restype = wintypes.BOOL
        user32.TranslateMessage.argtypes = [POINTER(wintypes.MSG)]
        user32.TranslateMessage.restype = wintypes.BOOL
        user32.DispatchMessageW.argtypes = [POINTER(wintypes.MSG)]
        user32.DispatchMessageW.restype = c_long
    except Exception:
        pass
    _msg_wait_configured = True


def pump_windows_messages():
    """Drains all pending Windows STA COM messages so MsgWaitForMultipleObjects never spins."""
    try:
        _configure_msg_wait_signatures()
        user32 = ctypes.windll.user32
        msg = wintypes.MSG()
        PM_REMOVE = 0x0001
        for _ in range(1024):
            if not user32.PeekMessageW(byref(msg), None, 0, 0, PM_REMOVE):
                break
            user32.TranslateMessage(byref(msg))
            user32.DispatchMessageW(byref(msg))
    except Exception:
        pass


def wait_windows_messages_or_timeout(timeout_ms):
    """Waits on the STA thread message queue (0% CPU) and wakes immediately on COM UpdateNotify."""
    ms = max(1, min(1000, int(timeout_ms)))
    try:
        _configure_msg_wait_signatures()
        QS_ALLINPUT = 0x04FF
        ctypes.windll.user32.MsgWaitForMultipleObjects(0, None, False, ms, QS_ALLINPUT)
    except Exception:
        time.sleep(ms / 1000.0)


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
rtd_armed = False
rtd_failed_host_exe = None
latest_payload = {
    "ok": False,
    "source": "PROFIT_RTD",
    "connectorVersion": CONNECTOR_VERSION,
    "tsMs": int(time.time() * 1000),
    "exportWatchDir": str(EXPORT_WATCH_DIR),
    "quotes": {},
    "error": "RTD em espera — conecta apenas durante sessão Ao Vivo com o Profit já aberto.",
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

# ---- RTD × Bundle In-Process Fusion (zero OCR on ultimo for Profit Pro) ----
rtd_fusion_lock = threading.Lock()
rtd_fusion_in_position = False
rtd_fusion_collecting = False
rtd_fusion_quotes_snap = {}
rtd_fusion_pre_ticks = {}  # sym -> deque(maxlen=120) of {"tsMs", "ult", "agrSaldo"}
rtd_fusion_bundle_ticks = {}  # sym -> list of {"tsMs", "ult", "agrSaldo"}
RTD_MAX_BUNDLE_TICKS_PER_SYM = 6000


def _rtd_fusion_begin_bundle(started_ms):
    global rtd_fusion_in_position, rtd_fusion_collecting, rtd_fusion_bundle_ticks
    cutoff = int(started_ms) - 400
    with rtd_fusion_lock:
        rtd_fusion_in_position = True
        rtd_fusion_collecting = True
        entry_snap = {k: dict(v) for k, v in rtd_fusion_quotes_snap.items()}
        seeded = {}
        for sym, dq in rtd_fusion_pre_ticks.items():
            recent = [t for t in dq if t["tsMs"] >= cutoff]
            if recent:
                seeded[sym] = list(recent)
        rtd_fusion_bundle_ticks = seeded
    return entry_snap


def _rtd_fusion_mark_exited():
    global rtd_fusion_in_position
    with rtd_fusion_lock:
        rtd_fusion_in_position = False


def _rtd_fusion_detach_ticks():
    global rtd_fusion_collecting, rtd_fusion_bundle_ticks
    with rtd_fusion_lock:
        out = {sym: list(ticks) for sym, ticks in rtd_fusion_bundle_ticks.items() if ticks}
        rtd_fusion_bundle_ticks = {}
        rtd_fusion_collecting = False
    return out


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
    user32.GetSystemMetrics.argtypes = [c_int]
    user32.GetSystemMetrics.restype = c_int
    gdi32.CreateDCW.argtypes = [wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.LPCWSTR, c_void_p]
    gdi32.CreateDCW.restype = c_void_p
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


def _virtual_screen_sig():
    try:
        user32 = ctypes.windll.user32
        return (
            int(user32.GetSystemMetrics(76)),  # SM_XVIRTUALSCREEN
            int(user32.GetSystemMetrics(77)),  # SM_YVIRTUALSCREEN
            int(user32.GetSystemMetrics(78)),  # SM_CXVIRTUALSCREEN
            int(user32.GetSystemMetrics(79)),  # SM_CYVIRTUALSCREEN
        )
    except Exception:
        return (0, 0, 0, 0)


def _reset_tls_gdi_cache():
    cache = getattr(_gdi_tls, "ctx", None)
    if cache is not None:
        gdi32 = ctypes.windll.gdi32
        try:
            if cache.get("old_obj") is not None and cache.get("mem_dc"):
                gdi32.SelectObject(cache["mem_dc"], cache["old_obj"])
            if cache.get("bmp") is not None:
                gdi32.DeleteObject(cache["bmp"])
            if cache.get("mem_dc") is not None:
                gdi32.DeleteDC(cache["mem_dc"])
        except Exception:
            pass
        _gdi_tls.ctx = None


def _release_thread_screen_dc():
    info = getattr(_gdi_tls, "screen_dc_info", None)
    if not info:
        return
    dc, is_owned = info
    _gdi_tls.screen_dc_info = None
    _reset_tls_gdi_cache()
    if dc:
        try:
            if is_owned:
                ctypes.windll.gdi32.DeleteDC(dc)
            else:
                ctypes.windll.user32.ReleaseDC(None, dc)
        except Exception:
            pass


def _get_thread_screen_dc(force_recreate=False):
    """Dedicated per-thread CreateDCW('DISPLAY') avoiding shared user32 GetDC cache stalls/invalidation."""
    _configure_gdi_signatures()
    sig = _virtual_screen_sig()
    info = getattr(_gdi_tls, "screen_dc_info", None)
    prev_sig = getattr(_gdi_tls, "screen_sig", None)
    if force_recreate or info is None or prev_sig != sig:
        _release_thread_screen_dc()
        gdi32 = ctypes.windll.gdi32
        dc = None
        is_owned = False
        try:
            dc = gdi32.CreateDCW("DISPLAY", None, None, None)
            if dc:
                is_owned = True
        except Exception:
            dc = None
        if not dc:
            dc = ctypes.windll.user32.GetDC(None)
            is_owned = False
        if not dc:
            return None
        _gdi_tls.screen_dc_info = (dc, is_owned)
        _gdi_tls.screen_sig = sig
        return dc
    return info[0]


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


def _bgra_to_rgba_bytes(bgra_bytes, w, h):
    rgba = bytearray(bgra_bytes)
    b_chan = rgba[0::4]
    rgba[0::4] = rgba[2::4]
    rgba[2::4] = b_chan
    rgba[3::4] = b"\\xff" * (w * h)
    return bytes(rgba)


def compute_fast_roi_digest(raw_bytes, width, height):
    """Lossless C-speed full-buffer CRC32 digest (zero stride blind spot for narrow -, ,, 1->7 glyphs)."""
    if not raw_bytes or width <= 0 or height <= 0:
        return ""
    crc = zlib.crc32(raw_bytes) & 0xFFFFFFFF
    return f"{crc:08x}-{len(raw_bytes):x}"


def capture_rect_raw_bgra(
    screen_dc,
    left,
    top,
    width,
    height,
    skip_if_bytes=None,
    skip_if_hash=None,
    return_digest=False,
    return_unchanged=False,
):
    """
    Captures a desktop rectangle in native Win32 BGRA with ZERO Python channel swap
    and lossless full-buffer C comparison (never drops narrow digit/minus changes).
    """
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
    ok = gdi32.BitBlt(mem_dc, 0, 0, w, h, screen_dc, int(left), int(top), SRCCOPY)
    if not ok:
        raise OSError("BitBlt failed")

    lines = gdi32.GetDIBits(mem_dc, bmp, 0, h, buf, byref(bmi), DIB_RGB_COLORS)
    if lines <= 0:
        raise OSError("GetDIBits failed")

    raw_bytes = bytes(buf)
    if skip_if_bytes is not None and raw_bytes == skip_if_bytes:
        if return_unchanged:
            return (None, w, h, skip_if_hash or compute_fast_roi_digest(raw_bytes, w, h))
        return None

    digest = compute_fast_roi_digest(raw_bytes, w, h) if (return_digest or skip_if_hash is not None or return_unchanged) else ""
    if skip_if_hash is not None and digest == skip_if_hash and skip_if_bytes is None:
        if return_unchanged:
            return (None, w, h, digest)
        return None

    if return_digest:
        return raw_bytes, w, h, digest
    return raw_bytes, w, h


def capture_rect_rgba(screen_dc, left, top, width, height, skip_if_hash=None, return_digest=False, return_unchanged=False):
    """Captures a desktop rectangle as RGBA (used by /bundle-probe and legacy /hf-frames)."""
    cap = capture_rect_raw_bgra(
        screen_dc,
        left,
        top,
        width,
        height,
        skip_if_hash=skip_if_hash,
        return_digest=True,
        return_unchanged=return_unchanged,
    )
    if cap is None:
        return None
    raw_bytes, w, h, digest = cap
    if raw_bytes is None:
        return (None, w, h, digest)
    rgba = _bgra_to_rgba_bytes(raw_bytes, w, h)
    if return_digest:
        return rgba, w, h, digest
    return rgba, w, h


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


class _UniqueBitmapTimeline:
    """
    Zero-decimation bitmap dictionary + compact timeline (v1.0.12):
      - unique_bitmaps: dict[hash -> frame_dict(raw, width, height, isBgra)] stored ONCE per distinct image.
      - timeline: list[(tsMs, hash, pinned)] — ~16 bytes per tick change (10,000 oscillations ~ 160 KB).
    For consolidating trades (e.g. WDO bouncing between 3 price levels 600 times), only 3 bitmaps are kept
    with 0% wick loss (even on Profit One without RTD). Bounded by max_unique for ultra-noisy ROIs like res_aberto.
    """

    def __init__(self, max_unique=240, max_timeline=10000, head_unique_reserve=24, tail_cap=64):
        self.max_unique = max(16, int(max_unique))
        self.max_timeline = max(200, int(max_timeline))
        self.head_unique_reserve = max(4, int(head_unique_reserve))
        self.tail_cap = max(8, int(tail_cap))
        self.unique_bitmaps = {}  # hash -> {"width", "height", "raw", "isBgra"}
        self.timeline = []        # list of (tsMs, hash, pinned)
        self.head_hashes = set()
        self.pinned_hashes = set()

    def __len__(self):
        return len(self.timeline)

    def unique_count(self):
        return len(self.unique_bitmaps)

    def _evict_one_unpinned(self, protected_hashes):
        # Evict the oldest unpinned, non-head, non-tail bitmap so memory stays bounded under cent-by-cent P&L churn
        for ts_ms, h, is_pin in self.timeline:
            if h not in self.unique_bitmaps:
                continue
            if is_pin or h in self.head_hashes or h in self.pinned_hashes or h in protected_hashes:
                continue
            del self.unique_bitmaps[h]
            self.timeline = [item for item in self.timeline if item[1] != h]
            return True
        return False

    def append(self, frame, pinned=False):
        if not frame:
            return
        h = frame["hash"]
        ts_ms = int(frame["tsMs"])
        is_pin = bool(pinned)
        if h not in self.unique_bitmaps:
            if len(self.unique_bitmaps) >= self.max_unique:
                recent_tail = {item[1] for item in self.timeline[-self.tail_cap:]}
                if not self._evict_one_unpinned(recent_tail):
                    # All unique bitmaps are pinned/head/tail: replace oldest non-tail entry
                    if len(self.timeline) > self.tail_cap:
                        oldest_h = self.timeline[0][1]
                        if oldest_h not in recent_tail and oldest_h in self.unique_bitmaps:
                            del self.unique_bitmaps[oldest_h]
                            self.pinned_hashes.discard(oldest_h)
                            self.head_hashes.discard(oldest_h)
                            self.timeline = [item for item in self.timeline if item[1] != oldest_h]
                    if len(self.unique_bitmaps) >= self.max_unique:
                        return
            self.unique_bitmaps[h] = {
                "width": frame["width"],
                "height": frame["height"],
                "raw": frame["raw"] if "raw" in frame else frame.get("rgba", b""),
                "isBgra": bool(frame.get("isBgra", True)),
            }
            if len(self.head_hashes) < self.head_unique_reserve:
                self.head_hashes.add(h)
        if is_pin:
            self.pinned_hashes.add(h)
        if len(self.timeline) >= self.max_timeline:
            # Drop oldest unpinned middle timeline pointer (bitmap dictionary stays intact)
            drop_idx = self.head_unique_reserve
            if drop_idx < len(self.timeline) - self.tail_cap:
                self.timeline.pop(drop_idx)
            else:
                self.timeline.pop(0)
        self.timeline.append((ts_ms, h, is_pin))

    def to_frame_list(self):
        out = []
        for ts_ms, h, _ in self.timeline:
            bmp = self.unique_bitmaps.get(h)
            if not bmp:
                continue
            out.append({
                "tsMs": ts_ms,
                "hash": h,
                "width": bmp["width"],
                "height": bmp["height"],
                "raw": bmp["raw"],
                "isBgra": bmp["isBgra"],
            })
        return out

    def to_dict_and_timeline(self):
        return self.unique_bitmaps, [(ts_ms, h) for ts_ms, h, _ in self.timeline if h in self.unique_bitmaps]


def _inspect_pill_metrics(raw_bytes, width, height, idle_bright_px=None, is_bgra=False):
    """
    Sub-millisecond RGB/BGRA + bright-glyph pill presence detector (<0.15ms, zero OCR CPU).
    Returns (side, buy_px, red_px, bright_px, bright_ratio).
    """
    if not raw_bytes or width <= 0 or height <= 0:
        return None, 0, 0, 0, 0.0
    wide = width >= 115 and width >= height * 4.2
    x_start = int(width * 0.56) if (wide and width - int(width * 0.56) >= 40) else 0
    red_px = 0
    buy_px = 0
    bright_px = 0
    sampled_px = 0
    row_stride = width * 4
    step = 8 if (width - x_start) * height > 4500 else 4
    r_off = 2 if is_bgra else 0
    b_off = 0 if is_bgra else 2
    for y in range(height):
        row_off = y * row_stride
        start = row_off + x_start * 4
        end = row_off + row_stride
        for i in range(start, end, step):
            sampled_px += 1
            r = raw_bytes[i + r_off]
            g = raw_bytes[i + 1]
            b = raw_bytes[i + b_off]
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


def _detect_pill_side(raw_bytes, width, height, idle_bright_px=None, is_bgra=False):
    side, _, _, _, _ = _inspect_pill_metrics(raw_bytes, width, height, idle_bright_px, is_bgra=is_bgra)
    return side


def _count_right_bright_px(raw_bytes, width, height, is_bgra=False):
    if not raw_bytes or width <= 0 or height <= 0:
        return 0
    wide = width >= 115 and width >= height * 4.2
    x_start = int(width * 0.56) if (wide and width - int(width * 0.56) >= 40) else 0
    row_stride = width * 4
    step = 8 if (width - x_start) * height > 4500 else 4
    r_off = 2 if is_bgra else 0
    b_off = 0 if is_bgra else 2
    bright_px = 0
    for y in range(height):
        row_off = y * row_stride
        start = row_off + x_start * 4
        end = row_off + row_stride
        for i in range(start, end, step):
            if (raw_bytes[i + r_off] * 3 + raw_bytes[i + 1] * 6 + raw_bytes[i + b_off]) >= 1450:
                bright_px += 1
    return bright_px


def _get_bundle_frame_list(frames_obj):
    if isinstance(frames_obj, _UniqueBitmapTimeline):
        return frames_obj.to_frame_list()
    return list(frames_obj or [])


def _encode_bundle_frame_rgba_json(frame):
    raw = frame["raw"] if "raw" in frame else frame.get("rgba", b"")
    if frame.get("isBgra"):
        raw = _bgra_to_rgba_bytes(raw, frame["width"], frame["height"])
    return {
        "tsMs": frame["tsMs"],
        "hash": frame["hash"],
        "width": frame["width"],
        "height": frame["height"],
        "rgbaB64": base64.b64encode(raw).decode("ascii"),
    }


def _serialize_sealed_bundle(b):
    return {
        "bundleId": b["bundleId"],
        "side": b["side"],
        "startedMs": b["startedMs"],
        "closedMs": b["closedMs"],
        "protocol": "JSON",
        "rtdTicksBySym": b.get("rtdTicksBySym") or {},
        "rtdEntrySnapshot": b.get("rtdEntrySnapshot") or {},
        "rdBefore": [_encode_bundle_frame_rgba_json(f) for f in b["rdBefore"]],
        "rdAfter": [_encode_bundle_frame_rgba_json(f) for f in b["rdAfter"]],
        "frames": {
            kind: [_encode_bundle_frame_rgba_json(f) for f in _get_bundle_frame_list(b["frames"][kind])]
            for kind in ("qtd", "medio", "res_aberto", "ultimo")
        },
    }


def _pack_sealed_bundle_dvbd(b):
    """
    Packs a sealed bundle into 4-byte-aligned DVBD v2 binary + zlib(level=1) using uniqueBitmaps + timeline.
    Each distinct bitmap per ROI is transmitted ONCE; timeline holds compact [tsMs, hash] pairs.
    Keeps raw BGRA bytes untouched in Python; browser swaps BGRA->RGBA once per unique bitmap via Uint32Array.
    Header: 4s 'DVBD' | uint32 LE version (2) | uint32 LE metaLen | UTF-8 JSON meta (padded to 4B) | raw BGRA blocks.
    """
    chunks = []
    cur_offset = 0

    def _add_raw_bytes(raw):
        nonlocal cur_offset
        length = len(raw)
        offset = cur_offset
        chunks.append(raw)
        cur_offset += length
        pad = (-cur_offset) & 3
        if pad:
            chunks.append(b"\\x00" * pad)
            cur_offset += pad
        return offset, length

    def _add_frames(frame_list):
        descs = []
        for f in frame_list:
            raw = f["raw"] if "raw" in f else f.get("rgba", b"")
            if not raw:
                continue
            offset, length = _add_raw_bytes(raw)
            descs.append({
                "tsMs": f["tsMs"],
                "hash": f["hash"],
                "width": f["width"],
                "height": f["height"],
                "offset": offset,
                "length": length,
                "bgra": bool(f.get("isBgra", True)),
            })
        return descs

    unique_bitmaps_meta = {}
    timelines_meta = {}
    for kind in ("qtd", "medio", "res_aberto", "ultimo"):
        container = b["frames"][kind]
        if isinstance(container, _UniqueBitmapTimeline):
            bmp_dict, tl = container.to_dict_and_timeline()
        else:
            bmp_dict = {}
            tl = []
            for f in list(container or []):
                h = f["hash"]
                if h not in bmp_dict:
                    bmp_dict[h] = {
                        "width": f["width"],
                        "height": f["height"],
                        "raw": f["raw"] if "raw" in f else f.get("rgba", b""),
                        "isBgra": bool(f.get("isBgra", True)),
                    }
                tl.append((int(f["tsMs"]), h))
        kind_bmps = {}
        for h, bmp in bmp_dict.items():
            raw = bmp["raw"]
            if not raw:
                continue
            offset, length = _add_raw_bytes(raw)
            kind_bmps[h] = {
                "width": bmp["width"],
                "height": bmp["height"],
                "offset": offset,
                "length": length,
                "bgra": bool(bmp.get("isBgra", True)),
            }
        unique_bitmaps_meta[kind] = kind_bmps
        timelines_meta[kind] = [[ts_ms, h] for ts_ms, h in tl if h in kind_bmps]

    meta = {
        "bundleId": b["bundleId"],
        "side": b["side"],
        "startedMs": b["startedMs"],
        "closedMs": b["closedMs"],
        "pixelFormat": "BGRA",
        "rtdTicksBySym": b.get("rtdTicksBySym") or {},
        "rtdEntrySnapshot": b.get("rtdEntrySnapshot") or {},
        "rdBefore": _add_frames(b["rdBefore"]),
        "rdAfter": _add_frames(b["rdAfter"]),
        "uniqueBitmaps": unique_bitmaps_meta,
        "timeline": timelines_meta,
    }
    meta_bytes = json.dumps(meta, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    meta_pad = (-len(meta_bytes)) & 3
    header = struct.pack("<4sII", b"DVBD", 2, len(meta_bytes))
    raw_payload = bytearray(12 + len(meta_bytes) + meta_pad + cur_offset)
    pos = 0
    raw_payload[pos:pos + 12] = header
    pos += 12
    raw_payload[pos:pos + len(meta_bytes)] = meta_bytes
    pos += len(meta_bytes) + meta_pad
    for c in chunks:
        clen = len(c)
        raw_payload[pos:pos + clen] = c
        pos += clen
    return zlib.compress(raw_payload, level=1)


def bundle_capture_loop():
    """
    Capture-Only Lossless Live Engine (v1.0.12):
      - Dedicated per-thread CreateDCW('DISPLAY') with auto-recreation on error / resolution change / entry.
      - Lossless raw BGRA capture (zero Python channel swap, zero 192-px stride blind spot).
      - UniqueBitmapTimeline stores each distinct bitmap ONCE + compact [tsMs, hash] timeline (0% wick loss on Profit One).
      - Fuses in-process RTD ticks (rtdTicksBySym + rtdEntrySnapshot) directly into sealed bundles.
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
    active_last_bytes = {}
    active_last_hashes = {}
    last_roi_gen = -1
    last_qtd_bytes = None
    last_qtd_digest = None
    last_qtd_frame = None
    cached_pill_metrics = (None, 0, 0, 0, 0.0)
    ticks_in_sec = 0
    sec_start = time.perf_counter()

    def _cap_frame_bgra(screen_dc, rect, now_ms, skip_if_bytes=None, skip_if_hash=None):
        if not rect:
            return None
        cap = capture_rect_raw_bgra(
            screen_dc,
            rect.get("left", 0),
            rect.get("top", 0),
            rect.get("width", 0),
            rect.get("height", 0),
            skip_if_bytes=skip_if_bytes,
            skip_if_hash=skip_if_hash,
            return_digest=True,
        )
        if not cap:
            return None
        raw_bytes, w, h, digest = cap
        if raw_bytes is None:
            return None
        return {
            "tsMs": now_ms,
            "hash": digest,
            "width": w,
            "height": h,
            "raw": raw_bytes,
            "isBgra": True,
        }

    def _finalize_settling(bundle_to_seal):
        if not bundle_to_seal:
            return
        if not bundle_to_seal.get("_rtdDetached"):
            bundle_to_seal["rtdTicksBySym"] = _rtd_fusion_detach_ticks()
            bundle_to_seal["_rtdDetached"] = True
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
                last_qtd_bytes = None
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
                    _rtd_fusion_mark_exited()
                    _finalize_settling(active_bundle)
                    active_bundle = None
                if settling_bundle is not None:
                    _finalize_settling(settling_bundle)
                    settling_bundle = None
                _rtd_fusion_mark_exited()
                _release_thread_screen_dc()
                open_streak = 0
                flat_streak = 0
                idle_bright_baseline = None
                last_qtd_bytes = None
                last_qtd_digest = None
                last_qtd_frame = None
                cached_pill_metrics = (None, 0, 0, 0, 0.0)
                active_last_bytes.clear()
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
            try:
                screen_dc = _get_thread_screen_dc(force_recreate=False)
                if screen_dc:
                    now_ms = int(time.time() * 1000)
                    qtd_rect = rois_copy.get("qtd")
                    qtd_cap = (
                        capture_rect_raw_bgra(
                            screen_dc,
                            qtd_rect.get("left", 0),
                            qtd_rect.get("top", 0),
                            qtd_rect.get("width", 0),
                            qtd_rect.get("height", 0),
                            skip_if_bytes=last_qtd_bytes,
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
                        q_raw, qw, qh, q_digest = qtd_cap
                        if q_raw is None and last_qtd_frame is not None:
                            qtd_frame = {
                                "tsMs": now_ms,
                                "hash": q_digest,
                                "width": qw,
                                "height": qh,
                                "raw": last_qtd_frame["raw"],
                                "isBgra": True,
                            }
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = cached_pill_metrics
                        elif q_raw is not None:
                            last_qtd_bytes = q_raw
                            last_qtd_digest = q_digest
                            qtd_frame = {
                                "tsMs": now_ms,
                                "hash": q_digest,
                                "width": qw,
                                "height": qh,
                                "raw": q_raw,
                                "isBgra": True,
                            }
                            last_qtd_frame = qtd_frame
                            cached_pill_metrics = _inspect_pill_metrics(
                                q_raw, qw, qh, idle_bright_baseline, is_bgra=True
                            )
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = cached_pill_metrics
                        else:
                            qtd_frame = None
                            detected_side, d_buy_px, d_red_px, d_bright_px, d_bright_ratio = None, 0, 0, 0, 0.0

                    # 1. Handle settling bundle (post-close res_dia checkpoints at +150ms, +450ms, +850ms)
                    if settling_bundle is not None:
                        elapsed_close = now_ms - settling_bundle["closedMs"]
                        if detected_side is not None:
                            if len(settling_bundle["rdAfter"]) == 0 and "res_dia" in rois_copy:
                                rd_snap = _cap_frame_bgra(screen_dc, rois_copy.get("res_dia"), now_ms)
                                if rd_snap:
                                    settling_bundle["rdAfter"].append(rd_snap)
                                    pre_rd_ring.append(rd_snap)
                                    last_pre_rd_ms = now_ms
                            _finalize_settling(settling_bundle)
                            settling_bundle = None
                        else:
                            checkpoints = settling_bundle["checkpoints"]
                            while checkpoints and elapsed_close >= checkpoints[0]:
                                checkpoints.pop(0)
                                if "res_dia" in rois_copy:
                                    rd_snap = _cap_frame_bgra(screen_dc, rois_copy.get("res_dia"), now_ms)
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
                                rd_snap = _cap_frame_bgra(screen_dc, rois_copy.get("res_dia"), now_ms)
                                if rd_snap:
                                    pre_rd_ring.append(rd_snap)
                                    last_pre_rd_ms = now_ms
                        else:
                            if open_streak == 0:
                                open_first_ms = now_ms
                            open_candidate_side = detected_side
                            open_streak += 1
                            if open_streak >= 2:
                                # Refresh dedicated DISPLAY DC cleanly on IDLE -> IN_POSITION transition
                                fresh_dc = _get_thread_screen_dc(force_recreate=True)
                                if fresh_dc:
                                    screen_dc = fresh_dc
                                with bundle_lock:
                                    bid = bundle_state["nextBundleId"]
                                    bundle_state["nextBundleId"] += 1
                                fresh_before = [f for f in list(pre_rd_ring)[-5:] if now_ms - f["tsMs"] <= 20000]
                                if not fresh_before and "res_dia" in rois_copy:
                                    rd_now = _cap_frame_bgra(screen_dc, rois_copy.get("res_dia"), now_ms)
                                    if rd_now:
                                        fresh_before = [rd_now]
                                entry_started_ms = open_first_ms or now_ms
                                entry_rtd_snap = _rtd_fusion_begin_bundle(entry_started_ms)
                                active_bundle = {
                                    "bundleId": bid,
                                    "side": open_candidate_side or detected_side,
                                    "startedMs": entry_started_ms,
                                    "closedMs": 0,
                                    "rdBefore": fresh_before,
                                    "rdAfter": [],
                                    "checkpoints": [150, 450, 850],
                                    "rtdEntrySnapshot": entry_rtd_snap,
                                    "rtdTicksBySym": {},
                                    "frames": {
                                        "qtd": _UniqueBitmapTimeline(max_unique=120, max_timeline=4000),
                                        "medio": _UniqueBitmapTimeline(max_unique=180, max_timeline=4000),
                                        "res_aberto": _UniqueBitmapTimeline(max_unique=240, max_timeline=10000),
                                        "ultimo": _UniqueBitmapTimeline(max_unique=500, max_timeline=10000),
                                    },
                                }
                                active_last_bytes.clear()
                                active_last_hashes.clear()
                                open_streak = 0
                                flat_streak = 0
                                if qtd_frame:
                                    active_bundle["frames"]["qtd"].append(qtd_frame, pinned=True)
                                    active_last_bytes["qtd"] = qtd_frame["raw"]
                                    active_last_hashes["qtd"] = qtd_frame["hash"]
                                for kind in ("medio", "res_aberto", "ultimo"):
                                    if kind in rois_copy:
                                        fr = _cap_frame_bgra(screen_dc, rois_copy.get(kind), now_ms)
                                        if fr:
                                            active_bundle["frames"][kind].append(fr, pinned=True)
                                            active_last_bytes[kind] = fr["raw"]
                                            active_last_hashes[kind] = fr["hash"]

                    # 3. IN_POSITION state (90 Hz): lossless BGRA SmartRing + qtd-transition pins + 3-tick exit
                    else:
                        if detected_side is None:
                            if flat_streak == 0:
                                flat_first_ms = now_ms
                            flat_streak += 1
                            if flat_streak >= 3:
                                active_bundle["closedMs"] = flat_first_ms or now_ms
                                _rtd_fusion_mark_exited()
                                active_bundle["rtdTicksBySym"] = _rtd_fusion_detach_ticks()
                                active_bundle["_rtdDetached"] = True
                                settling_bundle = active_bundle
                                active_bundle = None
                                flat_streak = 0
                                active_last_bytes.clear()
                                active_last_hashes.clear()
                                with bundle_lock:
                                    bundle_state["lastClosedMs"] = settling_bundle["closedMs"]
                        else:
                            flat_streak = 0
                            if active_bundle is not None:
                                qtd_changed = False
                                if qtd_frame and qtd_frame["raw"] is not None:
                                    prev_qb = active_last_bytes.get("qtd")
                                    if prev_qb is None or prev_qb != qtd_frame["raw"]:
                                        active_last_bytes["qtd"] = qtd_frame["raw"]
                                        active_last_hashes["qtd"] = qtd_frame["hash"]
                                        active_bundle["frames"]["qtd"].append(qtd_frame, pinned=True)
                                        qtd_changed = True

                                for kind in ("medio", "res_aberto", "ultimo"):
                                    if kind not in rois_copy:
                                        continue
                                    prev_b = active_last_bytes.get(kind)
                                    prev_h = active_last_hashes.get(kind)
                                    fr = _cap_frame_bgra(
                                        screen_dc,
                                        rois_copy.get(kind),
                                        now_ms,
                                        skip_if_bytes=prev_b,
                                        skip_if_hash=prev_h,
                                    )
                                    if fr and fr["raw"] is not None:
                                        active_last_bytes[kind] = fr["raw"]
                                        active_last_hashes[kind] = fr["hash"]
                                        active_bundle["frames"][kind].append(fr, pinned=qtd_changed)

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
                        bundle_state["lastError"] = "CreateDCW('DISPLAY') retornou nulo"
            except Exception as exc:
                _release_thread_screen_dc()
                with bundle_lock:
                    bundle_state["lastError"] = str(exc)[:240]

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
        _rtd_fusion_mark_exited()
        _release_thread_screen_dc()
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


def _list_running_exe_names():
    names = set()
    try:
        TH32CS_SNAPPROCESS = 0x00000002
        class PROCESSENTRY32W(ctypes.Structure):
            _fields_ = [
                ("dwSize", wintypes.DWORD),
                ("cntUsage", wintypes.DWORD),
                ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_void_p),
                ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD),
                ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", ctypes.c_long),
                ("dwFlags", wintypes.DWORD),
                ("szExeFile", ctypes.c_wchar * 260),
            ]
        snap = ctypes.windll.kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
        if snap and snap != ctypes.c_void_p(-1).value:
            try:
                pe = PROCESSENTRY32W()
                pe.dwSize = ctypes.sizeof(PROCESSENTRY32W)
                if ctypes.windll.kernel32.Process32FirstW(snap, ctypes.byref(pe)):
                    while True:
                        nm = str(pe.szExeFile or "").strip().lower()
                        if nm.endswith(".exe"):
                            nm = nm[:-4]
                        if nm:
                            names.add(nm)
                        if not ctypes.windll.kernel32.Process32NextW(snap, ctypes.byref(pe)):
                            break
            finally:
                ctypes.windll.kernel32.CloseHandle(snap)
    except Exception:
        pass
    return names


def _can_safely_activate_rtd():
    try:
        import winreg
        clsid = None
        for root, path in (
            (winreg.HKEY_CURRENT_USER, r"Software\\Classes\\RTDTrading.RTDServer\\CLSID"),
            (winreg.HKEY_LOCAL_MACHINE, r"Software\\Classes\\RTDTrading.RTDServer\\CLSID"),
            (winreg.HKEY_CLASSES_ROOT, r"RTDTrading.RTDServer\\CLSID"),
        ):
            try:
                with winreg.OpenKey(root, path) as k:
                    clsid = winreg.QueryValue(k, None)
                    if clsid:
                        break
            except OSError:
                continue
        if not clsid:
            return False, None, "Profit Pro RTD não registrado."
        local_srv = None
        inproc_srv = None
        for root, prefix in (
            (winreg.HKEY_CURRENT_USER, f"Software\\\\Classes\\\\CLSID\\\\{clsid}"),
            (winreg.HKEY_LOCAL_MACHINE, f"Software\\\\Classes\\\\CLSID\\\\{clsid}"),
            (winreg.HKEY_CLASSES_ROOT, f"CLSID\\\\{clsid}"),
        ):
            if not local_srv:
                try:
                    with winreg.OpenKey(root, f"{prefix}\\\\LocalServer32") as k:
                        local_srv = winreg.QueryValue(k, None)
                except OSError:
                    pass
            if not inproc_srv:
                try:
                    with winreg.OpenKey(root, f"{prefix}\\\\InprocServer32") as k:
                        inproc_srv = winreg.QueryValue(k, None)
                except OSError:
                    pass
        running = _list_running_exe_names()
        profit_running = any(n.startswith(("profitchart", "profit", "clearpro", "ricotrader", "torotrader", "genialtrader", "xptrader", "vector")) for n in running)
        blackarrow_running = any("blackarrow" in n for n in running)
        srv_str = (inproc_srv or local_srv or "").strip()
        if not srv_str:
            return False, None, "Servidor COM RTD sem executável/DLL no registro."
        low = srv_str.lower()
        if "blackarrow" in low:
            if blackarrow_running:
                return True, "blackarrow", None
            return False, None, "RTD do Windows aponta para BlackArrow (fechado) — bloqueado para não abrir automaticamente."
        if "profit" in low:
            if profit_running:
                return True, "profit", None
            return False, None, "Aguardando Profit já aberto pelo usuário (nunca abrimos plataformas automaticamente)."
        if profit_running or blackarrow_running:
            return True, "nelogica", None
        return False, None, "Aguardando plataforma aberta pelo usuário (nunca abrimos Profit/BlackArrow automaticamente)."
    except Exception:
        return False, None, "Verificação segura do RTD indisponível."


def rtd_worker_loop():
    global latest_payload, rtd_failed_host_exe
    comtypes.CoInitialize()
    backoff_sec = 2.0
    while True:
        server = None
        try:
            with state_lock:
                armed_now = bool(rtd_armed)
            if not armed_now:
                with state_lock:
                    latest_payload["ok"] = False
                    latest_payload["error"] = "RTD em espera — conecta apenas durante sessão Ao Vivo com o Profit já aberto."
                    latest_payload["tsMs"] = int(time.time() * 1000)
                time.sleep(0.8)
                continue
            can_open, host_tag, block_msg = _can_safely_activate_rtd()
            if not can_open:
                with state_lock:
                    latest_payload["ok"] = False
                    latest_payload["error"] = block_msg or "Aguardando Profit aberto pelo usuário."
                    latest_payload["tsMs"] = int(time.time() * 1000)
                time.sleep(2.5)
                continue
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
            last_refresh_perf = 0.0
            consecutive_refresh_errors = 0
            while True:
                pump_windows_messages()
                now_ms = int(time.time() * 1000)
                now_perf = time.perf_counter()
                cutoff_ms = now_ms - TICK_WINDOW_MS
                data_changed = False

                with rtd_fusion_lock:
                    in_pos_now = rtd_fusion_in_position
                min_refresh_gap = POLL_INTERVAL_ACTIVE_SEC if in_pos_now else POLL_INTERVAL_IDLE_SEC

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

                should_refresh = (
                    cb.dirty
                    and (now_perf - last_refresh_perf >= min_refresh_gap)
                ) or (now_perf - last_refresh_perf >= min_refresh_gap * (2.0 if in_pos_now else 1.0))

                if should_refresh:
                    cb.dirty = False
                    last_refresh_perf = now_perf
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
                                            agr_val = parse_float(quotes[sym].get("agrSaldo"))
                                            tick_rec = {"tsMs": now_ms, "ult": p, "agrSaldo": agr_val}
                                            with rtd_fusion_lock:
                                                pre_dq = rtd_fusion_pre_ticks.get(sym)
                                                if pre_dq is None:
                                                    pre_dq = collections.deque(maxlen=120)
                                                    rtd_fusion_pre_ticks[sym] = pre_dq
                                                if not pre_dq or pre_dq[-1]["ult"] != p or (now_ms - pre_dq[-1]["tsMs"]) >= 25:
                                                    pre_dq.append(tick_rec)
                                                if rtd_fusion_collecting:
                                                    blist = rtd_fusion_bundle_ticks.get(sym)
                                                    if blist is None:
                                                        blist = []
                                                        rtd_fusion_bundle_ticks[sym] = blist
                                                    if len(blist) < RTD_MAX_BUNDLE_TICKS_PER_SYM:
                                                        if not blist or blist[-1]["ult"] != p or (now_ms - blist[-1]["tsMs"]) >= 25:
                                                            blist.append(tick_rec)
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
                            fusion_snap = {}
                            for sym, q in quotes.items():
                                dq = tick_windows[sym]
                                q_copy = dict(q)
                                if dq:
                                    prices = [item["ult"] for item in dq]
                                    q_copy["high2s"] = max(prices)
                                    q_copy["low2s"] = min(prices)
                                    q_copy["recentTicks"] = list(dq)[-40:]
                                snapshot_quotes[sym] = q_copy
                                fusion_snap[sym] = {
                                    "symbol": sym,
                                    "ult": parse_float(q.get("ult")),
                                    "ocp": parse_float(q.get("ocp")),
                                    "ovd": parse_float(q.get("ovd")),
                                    "ptax": parse_float(q.get("ptax")),
                                    "aju": parse_float(q.get("aju")),
                                    "fec": parse_float(q.get("fec")),
                                    "agrSaldo": parse_float(q.get("agrSaldo")),
                                    "isReplay": bool(q.get("isReplay")),
                                }

                            with rtd_fusion_lock:
                                rtd_fusion_quotes_snap.clear()
                                rtd_fusion_quotes_snap.update(fusion_snap)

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

                wait_ms = max(5, int(min_refresh_gap * 1000))
                wait_windows_messages_or_timeout(wait_ms)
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
        self.send_header("Access-Control-Expose-Headers", "X-Bundle-Encoding, X-Bundle-Remaining")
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
                with state_lock:
                    global rtd_armed
                    rtd_armed = bool(enabled)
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
            want_json = qs.get("format", [""])[0].lower() == "json"
            if want_json:
                payload = {
                    "ok": True,
                    "bundle": _serialize_sealed_bundle(popped) if popped is not None else None,
                    "remaining": remaining,
                }
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            else:
                if popped is None:
                    try:
                        self.send_response(204)
                        self._send_cors_headers()
                        self.send_header("X-Bundle-Remaining", "0")
                        self.end_headers()
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                        pass
                    return
                bin_body = _pack_sealed_bundle_dvbd(popped)
                try:
                    self.send_response(200)
                    self._send_cors_headers()
                    self.send_header("Content-Type", "application/octet-stream")
                    self.send_header("X-Bundle-Encoding", "dvbd-zlib")
                    self.send_header("X-Bundle-Remaining", str(remaining))
                    self.send_header("Content-Length", str(len(bin_body)))
                    self.end_headers()
                    self.wfile.write(bin_body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                    pass
                return
        elif route in ("/rtd", "/health", "/"):
            arm_vals = qs.get("arm")
            if arm_vals:
                with state_lock:
                    global rtd_armed
                    if arm_vals[0] == "1":
                        rtd_armed = True
                    elif arm_vals[0] == "0":
                        rtd_armed = False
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
    try:
        main()
    except Exception:
        try:
            err_dir = Path.home() / "Documents" / "DiarioVivo"
            err_dir.mkdir(parents=True, exist_ok=True)
            with open(err_dir / "connector-error.log", "a", encoding="utf-8") as ef:
                ef.write(f"\\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] Fatal error v{CONNECTOR_VERSION}:\\n")
                ef.write(traceback.format_exc())
        except Exception:
            pass
        raise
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

