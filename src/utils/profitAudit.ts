import type { CorretoraData, FichaTecnica, Operation, Workspace } from '../types/diario.ts';
import { applyCostRule, parseBrNumber, parseSide, resolveBaseTicker, roundHalfUp } from './tradingMath.ts';

export type ProfitAuditSource =
  | 'PROFIT_CLIPBOARD_CSV'
  | 'CORRETORA_PROFIT'
  | 'PROFIT_UIA'
  | 'PROFIT_RELATORIO_VISUAL'
  | 'OCR_TEMPO_REAL'
  | 'CORRIGIDO_POR_PONTOS';

export interface VisualAuditRow {
  ativo?: string | null;
  lado?: string | null;
  qtd?: number | null;
  opened_at?: string | null;
  closed_at?: string | null;
  tempo_seg?: number | null;
  preco_entrada?: number | null;
  preco_saida?: number | null;
  res_pontos?: number | null;
  mep?: number | null;
  men?: number | null;
  res_bruto?: number | null;
  custos?: number | null;
  res_liquido?: number | null;
  nova_linha_detectada?: boolean;
  confianca?: 'ALTA' | 'MEDIA' | 'BAIXA' | string;
}

export interface VisualAuditValidationResult {
  valid: boolean;
  reason?: string;
  patch?: Partial<Operation>;
}

const SOURCE_PRIORITY: Record<string, number> = {
  PROFIT_CLIPBOARD_CSV: 40,
  CORRETORA_PROFIT: 40,
  PROFIT_UIA: 35,
  PROFIT_RELATORIO_VISUAL: 25,
  CORRIGIDO_POR_PONTOS: 15,
  OCR_TEMPO_REAL: 10,
};

/**
 * Numeric confidence rank for Profit audit layers:
 * Clipboard/CSV (40) > Windows UIA (35) > Visual Report Crop (25) > Live Sensor (10)
 */
export function getAuditSourcePriority(source?: string | null): number {
  if (!source) return 0;
  return SOURCE_PRIORITY[String(source).trim().toUpperCase()] ?? 5;
}

/**
 * Returns true if `incomingSource` is allowed to overwrite `currentSource`.
 * Strictly prevents lower-confidence layers from downgrading official Profit stamps.
 */
export function canUpgradeAuditSource(
  currentSource?: string | null,
  incomingSource?: string | null
): boolean {
  const cur = getAuditSourcePriority(currentSource);
  const inc = getAuditSourcePriority(incomingSource);
  if (inc <= 0) return false;
  return inc >= cur;
}

export function isOfficialProfitAuditSource(source?: string | null): boolean {
  return getAuditSourcePriority(source) >= 25;
}

export function formatAuditSourceBadge(source?: string | null): {
  label: string;
  title: string;
  isOfficial: boolean;
} {
  const key = String(source ?? '').trim().toUpperCase();
  if (key === 'PROFIT_CLIPBOARD_CSV') {
    return {
      label: 'Profit Clipboard/CSV',
      title: 'MEP/MEN e números oficiais carimbados direto do texto do Profit (Camada 3: Clipboard/CSV)',
      isOfficial: true,
    };
  }
  if (key === 'CORRETORA_PROFIT') {
    return {
      label: 'Profit Oficial',
      title: 'MEP/MEN conciliados diretamente do Relatório de Performance do Profit Pro',
      isOfficial: true,
    };
  }
  if (key === 'PROFIT_UIA') {
    return {
      label: 'Profit UIA',
      title: 'MEP/MEN lidos direto da janela do Profit via Windows UI Automation (Camada 1)',
      isOfficial: true,
    };
  }
  if (key === 'PROFIT_RELATORIO_VISUAL') {
    return {
      label: 'Profit Visual',
      title: 'MEP/MEN lidos automaticamente da linha do Relatório de Performance do Profit (Camada 2)',
      isOfficial: true,
    };
  }
  return {
    label: 'Ao Vivo',
    title: 'MEP/MEN estimados ao vivo pelo sensor da boleta + RTD',
    isOfficial: false,
  };
}

function normHeader(s: string): string {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Fast detector for Profit Pro / Profit One "Relatório de Performance -> Operações"
 * clipboard copies (TSV or CSV), avoiding false positives on normal user clipboard text.
 */
export function looksLikeProfitOperationsText(text?: string | null): boolean {
  if (!text || typeof text !== 'string') return false;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return false;

  const inspectLimit = Math.min(lines.length, 8);
  for (let i = 0; i < inspectLimit; i++) {
    const line = lines[i];
    if (!line.includes('\t') && !line.includes(';') && !line.includes(',')) continue;
    const norm = normHeader(line);
    const hasAtivo = /\b(ativo|papel|contrato)\b/.test(norm);
    const hasOpenOrTime = /\b(abertura|fechamento|tempo)\b/.test(norm);
    const hasMetrics =
      /\b(mep|men|res operacao|res intervalo|preco compra|preco venda|qtd compra|qtd venda)\b/.test(norm);
    if (hasAtivo && (hasOpenOrTime || hasMetrics) && i < lines.length - 1) {
      return true;
    }
  }
  return false;
}

/**
 * Parses Profit Pro duration strings like "29s", "1m 12s", "00:01:12", "1h 02m 05s" into seconds.
 */
export function parseProfitDurationToSec(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return null;
  const hms = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (hms) {
    if (hms[3] != null) {
      return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
    }
    return Number(hms[1]) * 60 + Number(hms[2]);
  }
  let total = 0;
  let matched = false;
  const h = s.match(/(\d+)\s*h/);
  const m = s.match(/(\d+)\s*m(?:in)?/);
  const sec = s.match(/(\d+)\s*s/);
  if (h) {
    total += Number(h[1]) * 3600;
    matched = true;
  }
  if (m) {
    total += Number(m[1]) * 60;
    matched = true;
  }
  if (sec) {
    total += Number(sec[1]);
    matched = true;
  }
  return matched ? total : null;
}

/**
 * Validates a Camada 2 (Visual Report Crop) row against the newly closed live Operation
 * before stamping official Profit MEP/MEN and financials.
 * Guards against covered windows, stale rows, wrong side, wrong qty, or mismatched PnL.
 */
export function validateVisualAuditMatch(
  op: Operation,
  candidate: VisualAuditRow | null | undefined,
  workspace?: Partial<Workspace>
): VisualAuditValidationResult {
  if (!candidate || typeof candidate !== 'object') {
    return { valid: false, reason: 'Nenhuma linha lida do relatório.' };
  }
  if (!canUpgradeAuditSource(op.ficha?.mep_men_origem, 'PROFIT_RELATORIO_VISUAL')) {
    return { valid: false, reason: 'Operação já possui carimbo oficial de prioridade superior.' };
  }
  if (candidate.nova_linha_detectada === false) {
    return { valid: false, reason: 'Nenhuma nova linha detectada após o encerramento.' };
  }
  if (String(candidate.confianca ?? '').toUpperCase() === 'BAIXA') {
    return { valid: false, reason: 'Confiança visual baixa (tabela obstruída ou ilegível).' };
  }

  const candMepRaw = typeof candidate.mep === 'number' ? candidate.mep : parseBrNumber(candidate.mep);
  const candMenRaw = typeof candidate.men === 'number' ? candidate.men : parseBrNumber(candidate.men);
  const candPts = typeof candidate.res_pontos === 'number' ? candidate.res_pontos : parseBrNumber(candidate.res_pontos);
  const candGrossRaw = typeof candidate.res_bruto === 'number' ? candidate.res_bruto : parseBrNumber(candidate.res_bruto);
  const candCostsRaw = typeof candidate.custos === 'number' ? candidate.custos : parseBrNumber(candidate.custos);
  const candNetRaw = typeof candidate.res_liquido === 'number' ? candidate.res_liquido : parseBrNumber(candidate.res_liquido);
  const candQtdRaw = typeof candidate.qtd === 'number' ? candidate.qtd : parseBrNumber(candidate.qtd);
  const candPin = typeof candidate.preco_entrada === 'number' ? candidate.preco_entrada : parseBrNumber(candidate.preco_entrada);
  const candPout = typeof candidate.preco_saida === 'number' ? candidate.preco_saida : parseBrNumber(candidate.preco_saida);

  const mep = candMepRaw != null && Number.isFinite(candMepRaw) ? roundHalfUp(Math.abs(candMepRaw), 2) : null;
  const men = candMenRaw != null && Number.isFinite(candMenRaw) ? roundHalfUp(-Math.abs(candMenRaw), 2) : null;

  if (mep == null && men == null) {
    return { valid: false, reason: 'Colunas MEP/MEN não visíveis ou ilegíveis no recorte.' };
  }

  const candSide = parseSide(String(candidate.lado ?? ''));
  const opSide = parseSide(String(op.corretora?.lado || op.side_visual || ''));
  if (candSide && opSide && candSide !== opSide) {
    return { valid: false, reason: `Lado divergente (relatório=${candSide} vs trade=${opSide}).` };
  }

  const candAtivo = String(candidate.ativo ?? '').toUpperCase().trim();
  const candBase = candAtivo ? resolveBaseTicker(workspace, candAtivo).replace(/^\[R\]\s*/i, '').slice(0, 3) : '';
  const opBase = String(op.corretora?.ativo_base || op.corretora?.ativo || '')
    .toUpperCase()
    .replace(/^\[R\]\s*/i, '')
    .slice(0, 3);
  if (candBase && opBase && candBase !== opBase) {
    return { valid: false, reason: `Ativo divergente (relatório=${candBase} vs trade=${opBase}).` };
  }

  const candQtd = candQtdRaw != null && candQtdRaw > 0 ? Math.round(candQtdRaw) : null;
  const opQtd = op.corretora?.qtd ?? null;
  if (candQtd != null && opQtd != null && opQtd > 0) {
    const ratio = Math.max(candQtd, opQtd) / Math.min(candQtd, opQtd);
    // Allow 1-2 missed contracts on fast fills, reject wildly mismatched rows (e.g., 1 vs 10)
    if (Math.abs(candQtd - opQtd) > 2 && ratio > 2.2) {
      return { valid: false, reason: `Quantidade divergente (relatório=${candQtd} vs trade=${opQtd}).` };
    }
  }

  // Financial / points consistency gate so an old row from a prior trade can NEVER stamp the current trade
  const opGross = op.corretora?.res_bruto ?? null;
  const opNet = op.corretora?.res_liquido ?? null;
  const opPts = op.corretora?.res_pontos ?? null;

  const checks: boolean[] = [];
  if (candGrossRaw != null && opGross != null) {
    const tol = Math.max(15, Math.abs(opGross) * 0.25);
    checks.push(Math.abs(candGrossRaw - opGross) <= tol);
  }
  if (candNetRaw != null && opNet != null) {
    const tol = Math.max(15, Math.abs(opNet) * 0.25);
    checks.push(Math.abs(candNetRaw - opNet) <= tol);
  }
  if (candPts != null && opPts != null) {
    checks.push(Math.abs(candPts - opPts) <= 1.5);
  }
  if (checks.length > 0 && !checks.some(Boolean)) {
    return {
      valid: false,
      reason: 'Resultado da última linha do relatório não bate com o trade encerrado (possível atraso ou janela sobreposta).',
    };
  }

  const effAtivo = candAtivo || op.corretora?.ativo || op.corretora?.ativo_base || '';
  const effQtd = candQtd ?? opQtd ?? 1;
  let gross = op.corretora?.res_bruto ?? null;
  let costs = op.corretora?.custos ?? null;
  let net = op.corretora?.res_liquido ?? null;

  if (candGrossRaw != null || candNetRaw != null) {
    const calc = applyCostRule(
      effAtivo,
      effQtd,
      candGrossRaw,
      candCostsRaw != null ? Math.abs(candCostsRaw) : 0,
      candNetRaw,
      workspace,
      { assumeGrossIfEqual: true, respectWsMode: true }
    );
    gross = calc.gross != null ? roundHalfUp(calc.gross, 2) : gross;
    costs = roundHalfUp(calc.costs, 2);
    net = calc.net != null ? roundHalfUp(calc.net, 2) : net;
  }

  const nextCorretora: CorretoraData = {
    ...(op.corretora ?? {}),
    ...(candAtivo ? { ativo: candAtivo, ativo_base: resolveBaseTicker(workspace, candAtivo) } : {}),
    ...(candSide ? { lado: candSide } : {}),
    ...(candQtd != null ? { qtd: candQtd } : {}),
    ...(candidate.opened_at ? { opened_at: candidate.opened_at } : {}),
    ...(candidate.closed_at ? { closed_at: candidate.closed_at } : {}),
    ...(candPin != null ? { preco_entrada: roundHalfUp(candPin, 4) } : {}),
    ...(candPout != null ? { preco_saida: roundHalfUp(candPout, 4) } : {}),
    ...(candPts != null ? { res_pontos: roundHalfUp(candPts, 2) } : {}),
    ...(gross != null ? { res_bruto: gross } : {}),
    ...(costs != null ? { custos: costs } : {}),
    ...(net != null ? { res_liquido: net } : {}),
  };

  const nextFicha: FichaTecnica = {
    ...(op.ficha ?? {}),
    ...(mep != null ? { mep } : {}),
    ...(men != null ? { men } : {}),
    mep_men_origem: 'PROFIT_RELATORIO_VISUAL',
  };

  return {
    valid: true,
    patch: {
      corretora: nextCorretora,
      ficha: nextFicha,
    },
  };
}
