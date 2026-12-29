import {
  DEFAULT_SYMBOL_RULES,
  type CostMode,
  type ExecutionRow,
  type FichaTecnica,
  type Operation,
  type Workspace,
} from '../types/diario.ts';

export const MATCH_WINDOW_SEC = 180;

export function roundHalfUp(val: number, ndigits = 2): number {
  const factor = Math.pow(10, ndigits);
  const sign = val < 0 ? -1 : 1;
  return (sign * Math.floor(Math.abs(val) * factor + 0.5 + 1e-12)) / factor;
}

export function normKey(s: string): string {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function slugId(text: string, fallback = 'item'): string {
  const cleaned = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
  return cleaned || `${fallback}_${Math.random().toString(36).slice(2, 8)}`;
}

export function makeSafeId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rnd = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${ts}_${rnd}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function getModoCusto(ws?: Partial<Workspace> | null): CostMode {
  const raw = String(ws?.modo_custo ?? 'auto').toLowerCase().trim();
  if (raw === 'workspace' || raw === 'fixo' || raw === 'pessoal') return 'workspace';
  if (raw === 'profit' || raw === 'espelho') return 'profit';
  return 'auto';
}

export function resolveBaseTicker(ws: Partial<Workspace> | null | undefined, ativo: string): string {
  const t = String(ativo ?? '')
    .toUpperCase()
    .trim()
    .replace(/^\[R\]\s*/, '')
    .trim();
  if (!t) return '';
  const aliases: Record<string, string> = {
    WDOFUT: 'WDO',
    WINFUT: 'WIN',
    DOLFUT: 'DOL',
    INDFUT: 'IND',
    DI1FUT: 'DI1',
  };
  if (aliases[t]) return aliases[t];
  const rules = ws?.symbol_rules?.length ? ws.symbol_rules : DEFAULT_SYMBOL_RULES;
  for (const rule of rules) {
    try {
      if (new RegExp(rule.pattern).test(t)) {
        return String(rule.target).toUpperCase().trim();
      }
    } catch {
      // ignore invalid user regex
    }
  }
  return t;
}

export function getCustoContrato(ws: Partial<Workspace> | null | undefined, ativo: string): number {
  const base = resolveBaseTicker(ws, ativo);
  const found = (ws?.ativos ?? []).find((a) => a.ticker.toUpperCase().trim() === base);
  if (found && found.custo_contrato != null) {
    return Math.max(0, Number(found.custo_contrato) || 0);
  }
  if (base === 'WDO') return 2.5;
  if (base === 'DOL') return 4.55;
  if (base === 'WIN') return 0.5;
  if (base === 'IND') return 1.0;
  return 0;
}

export function getValorPonto(ws: Partial<Workspace> | null | undefined, ativo: string): number | null {
  const base = resolveBaseTicker(ws, ativo);
  const found = (ws?.ativos ?? []).find((a) => a.ticker.toUpperCase().trim() === base);
  if (found && found.valor_ponto > 0) return Number(found.valor_ponto);
  if (base === 'WDO') return 10.0;
  if (base === 'WIN') return 0.2;
  if (base === 'DOL') return 50.0;
  if (base === 'IND') return 1.0;
  return null;
}

export function getTickSize(ws: Partial<Workspace> | null | undefined, ativo: string): number | null {
  const base = resolveBaseTicker(ws, ativo);
  const found = (ws?.ativos ?? []).find((a) => a.ticker.toUpperCase().trim() === base);
  if (found && found.tick > 0) return Number(found.tick);
  if (base === 'WDO' || base === 'DOL') return 0.5;
  if (base === 'WIN' || base === 'IND') return 5.0;
  return null;
}

/**
 * Single Gross -> Net rule without double discount.
 * WDO example: R$ 2.50/ct (R$ 1.25 buy + R$ 1.25 sell)
 * - Gain +100 with 2 cts => gross +100, costs 5, net +95
 * - Loss -100 with 2 cts => gross -100, costs 5, net -105
 * - Zero 0 with 1 ct => gross 0, costs 2.50, net -2.50
 */
export function applyCostRule(
  ativo: string,
  qtd: number | null | undefined,
  gross: number | null | undefined,
  costs: number | null | undefined,
  net: number | null | undefined,
  ws?: Partial<Workspace> | null,
  options?: { assumeGrossIfEqual?: boolean; forceWorkspaceCost?: boolean; respectWsMode?: boolean }
): { gross: number | null; costs: number; net: number | null } {
  let assumeGrossIfEqual = options?.assumeGrossIfEqual ?? true;
  let forceWorkspaceCost = options?.forceWorkspaceCost ?? false;

  if (options?.respectWsMode) {
    const mc = getModoCusto(ws);
    if (mc === 'workspace') {
      forceWorkspaceCost = true;
    } else if (mc === 'profit') {
      assumeGrossIfEqual = false;
      const cRaw = Math.abs(Number(costs ?? 0) || 0);
      if (cRaw === 0 && gross != null && (net == null || Math.abs(gross - net) < 0.01)) {
        const g = roundHalfUp(gross, 2);
        return { gross: g, costs: 0, net: g };
      }
    }
  }

  const custoCtr = getCustoContrato(ws, ativo);
  const qNum = Math.max(0, Number(qtd ?? 0) || 0);
  let cVal = costs != null && Number.isFinite(Number(costs)) ? Math.abs(Number(costs)) : 0;
  let gVal = gross != null && Number.isFinite(Number(gross)) ? Number(gross) : null;
  let nVal = net != null && Number.isFinite(Number(net)) ? Number(net) : null;

  if (forceWorkspaceCost && qNum > 0 && custoCtr > 0) {
    cVal = roundHalfUp(qNum * custoCtr, 2);
    if (gVal != null) nVal = roundHalfUp(gVal - cVal, 2);
  } else if (cVal === 0 && gVal != null && nVal != null && Math.abs(gVal - nVal) >= 0.01) {
    cVal = roundHalfUp(Math.max(0, gVal - nVal), 2);
  } else if (cVal === 0 && qNum > 0 && custoCtr > 0) {
    cVal = roundHalfUp(qNum * custoCtr, 2);
  }

  if (gVal != null && nVal == null) {
    nVal = roundHalfUp(gVal - cVal, 2);
  } else if (gVal != null && nVal != null) {
    if (assumeGrossIfEqual && cVal > 0 && Math.abs(gVal - nVal) < 0.01) {
      nVal = roundHalfUp(gVal - cVal, 2);
    }
  } else if (gVal == null && nVal != null) {
    if (assumeGrossIfEqual) {
      gVal = nVal;
      nVal = roundHalfUp(gVal - cVal, 2);
    } else {
      gVal = roundHalfUp(nVal + cVal, 2);
    }
  }

  return {
    gross: gVal != null ? roundHalfUp(gVal, 2) : null,
    costs: roundHalfUp(cVal, 2),
    net: nVal != null ? roundHalfUp(nVal, 2) : null,
  };
}

export function enforceMepMenInvariant(
  ficha: Partial<FichaTecnica> | null | undefined,
  ptsFinal: number | null | undefined,
  ativoBase = ''
): Partial<FichaTecnica> {
  const out: Partial<FichaTecnica> = { ...(ficha ?? {}) };
  const toNum = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };

  const ptsF = toNum(ptsFinal);
  let mepV = toNum(out.mep);
  let menV = toNum(out.men);

  if (mepV != null && mepV < 0) mepV = 0;
  if (menV != null && menV > 0) menV = -Math.abs(menV);

  const origem = String(out.mep_men_origem ?? '');
  const subTick = ['WDO', 'DOL'].includes(ativoBase.toUpperCase()) ? 0.45 : 0.25;

  if (ptsF != null) {
    const badMen = ptsF < 0 && (menV == null || menV > ptsF + 0.01);
    const badMep = ptsF > 0 && (mepV == null || mepV < ptsF - 0.01);
    if (badMen || badMep) {
      if (ptsF < 0 && badMen) menV = ptsF;
      if (ptsF > 0 && badMep) mepV = ptsF;
      if (origem === 'OCR_TEMPO_REAL' || origem === 'REPLAY_OCR') {
        if (badMen && mepV != null && mepV < subTick) mepV = null;
        if (badMep && menV != null && Math.abs(menV) < subTick) menV = null;
      }
      out.mep_men_origem = 'CORRIGIDO_POR_PONTOS';
    }
    if (ptsF > 0 && (mepV == null || mepV < ptsF)) mepV = ptsF;
    if (ptsF < 0 && (menV == null || menV > ptsF)) menV = ptsF;
  }

  out.mep = mepV != null ? roundHalfUp(mepV, 2) : null;
  out.men = menV != null ? roundHalfUp(menV, 2) : null;
  return out;
}

export function parseBrNumber(val: unknown): number | null {
  if (val == null) return null;
  let s = String(val).trim();
  if (!s || ['-', '--', 'N/A', 'n/a'].includes(s)) return null;
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/[R$US\spts%]/gi, '');
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  }
  if (!s) return null;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return neg ? -Math.abs(n) : n;
}

export function parseSide(val: string): 'COMPRA' | 'VENDA' | null {
  const k = normKey(val);
  if (['c', 'compra', 'comprado', 'buy', 'long'].includes(k)) return 'COMPRA';
  if (['v', 'venda', 'vendido', 'sell', 'short'].includes(k)) return 'VENDA';
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseDtToIso(val: string, fallbackDate?: string | null): string | null {
  const s = String(val ?? '').trim();
  if (!s) return null;

  // DD/MM/YYYY HH:MM(:SS) or DD/MM/YY
  let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  if (m) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    let year = Number(m[3]);
    if (year < 100) year += 2000;
    const hh = Number(m[4] ?? 0);
    const mm = Number(m[5] ?? 0);
    const ss = Number(m[6] ?? 0);
    return `${year}-${pad2(month)}-${pad2(day)}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  }

  // YYYY-MM-DD[T ]HH:MM(:SS)
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (m) {
    const hh = Number(m[4] ?? 0);
    const mm = Number(m[5] ?? 0);
    const ss = Number(m[6] ?? 0);
    return `${m[1]}-${m[2]}-${m[3]}T${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  }

  // Time-only + fallback date
  m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (m && fallbackDate) {
    const base = parseDtToIso(fallbackDate);
    if (base) {
      return `${base.slice(0, 10)}T${pad2(Number(m[1]))}:${pad2(Number(m[2]))}:${pad2(Number(m[3] ?? 0))}`;
    }
  }
  return null;
}

export function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 15).join('\n');
  const counts: Record<string, number> = {
    ';': (sample.match(/;/g) ?? []).length,
    '\t': (sample.match(/\t/g) ?? []).length,
    ',': (sample.match(/,/g) ?? []).length,
  };
  let best = ';';
  let bestVal = 0;
  for (const [k, v] of Object.entries(counts)) {
    if (v > bestVal) {
      bestVal = v;
      best = k;
    }
  }
  return best;
}

function splitDelimitedLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delim && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function findHeaderIndex(rows: string[][]): number {
  const keywords = [
    'ativo',
    'papel',
    'contrato',
    'ticker',
    'abertura',
    'fechamento',
    'lado',
    'resultado',
    'res operacao',
    'qtd',
    'qtd compra',
  ];
  let bestIdx = 0;
  let bestScore = -1;
  for (let i = 0; i < Math.min(rows.length, 30); i++) {
    const row = rows[i];
    if (row.length < 4) continue;
    const nk = row.map(normKey);
    const score = nk.filter((c) => keywords.some((kw) => c.includes(kw))).length;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function findCol(headersNorm: string[], aliases: string[]): number {
  for (const a of aliases) {
    const exact = headersNorm.findIndex((h) => h === a);
    if (exact >= 0) return exact;
  }
  for (const a of aliases) {
    const partial = headersNorm.findIndex((h) => h.includes(a));
    if (partial >= 0) return partial;
  }
  return -1;
}

function deterministicHash(str: string): string {
  let h1 = 0xdeadbeef ^ str.length;
  let h2 = 0x41c6ce57 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).slice(0, 12);
}

export function buildExecId(row: {
  ativo: string;
  opened_at?: string | null;
  closed_at?: string | null;
  lado?: string | null;
  qtd?: number | null;
  res_bruto?: number | null;
}): string {
  const sig = `${row.ativo}|${row.opened_at ?? ''}|${row.closed_at ?? ''}|${row.lado ?? ''}|${row.qtd ?? ''}|${row.res_bruto ?? ''}`;
  return `pf_${deterministicHash(sig)}`;
}

export function parseProfitText(text: string, ws?: Partial<Workspace> | null): ExecutionRow[] {
  const rawLines = text
    .split(/\r?\n/)
    .map((ln) => ln.trim())
    .filter(Boolean);
  if (rawLines.length < 2) return [];

  const delim = detectDelimiter(rawLines);
  const rows = rawLines.map((ln) => splitDelimitedLine(ln, delim));
  const hIdx = findHeaderIndex(rows);
  const headers = rows[hIdx];
  const hn = headers.map(normKey);

  const cAtivo = findCol(hn, ['ativo', 'papel', 'contrato', 'ticker']);
  const cData = findCol(hn, ['data', 'pregao']);
  const cOpen = findCol(hn, ['abertura', 'data hora abertura', 'hora abertura', 'entrada']);
  const cClose = findCol(hn, ['fechamento', 'data hora fechamento', 'hora fechamento', 'saida']);
  const cLado = findCol(hn, ['lado', 'operacao', 'tipo', 'c v', 'compra venda']);
  const cQtd = findCol(hn, ['qtd compra', 'qtd venda', 'qtd', 'quantidade', 'contratos', 'lote']);
  const cPrecoCompra = findCol(hn, ['preco compra']);
  const cPrecoVenda = findCol(hn, ['preco venda']);
  const cPin = findCol(hn, ['preco entrada', 'preco abertura', 'medio entrada', 'preco compra']);
  const cPout = findCol(hn, ['preco saida', 'preco fechamento', 'medio saida', 'preco venda']);
  const cPts = findCol(hn, ['res operacao pts', 'res intervalo pts', 'res pontos', 'pontos', 'pts', 'variacao']);
  const cGross = findCol(hn, ['res intervalo bruto', 'res operacao', 'res intervalo', 'resultado bruto', 'res bruto', 'resultado']);
  const cCosts = findCol(hn, ['custos', 'custo', 'taxas', 'corretagem', 'emolumentos']);
  const cNet = findCol(hn, ['res operacao liquido', 'res intervalo liquido', 'resultado liquido', 'res liquido', 'liquido']);
  const cMep = findCol(hn, ['mep', 'mfe']);
  const cMen = findCol(hn, ['men', 'mae']);

  if (cAtivo < 0 || (cOpen < 0 && cGross < 0)) {
    throw new Error(`Cabeçalho não reconhecido. Colunas encontradas: ${headers.join(', ')}`);
  }

  const results: ExecutionRow[] = [];
  for (const row of rows.slice(hIdx + 1)) {
    if (row.length < 3) continue;
    const get = (idx: number) => (idx >= 0 && idx < row.length ? row[idx].trim() : '');
    const ativo = get(cAtivo).toUpperCase();
    if (!ativo || ['total', 'subtotal', 'ativo', 'resumo'].includes(normKey(ativo))) continue;

    const fdate = cData >= 0 ? get(cData) : null;
    const openedAt = parseDtToIso(get(cOpen), fdate);
    const closedAt = parseDtToIso(get(cClose), fdate);
    const lado = parseSide(get(cLado));
    const qtd = parseBrNumber(get(cQtd));
    let pIn = parseBrNumber(get(cPin));
    let pOut = parseBrNumber(get(cPout));
    // Profit Pro "Lista de Operações" uses Preço Compra & Preço Venda columns:
    // on short trades (VENDA), Preço Venda is entry and Preço Compra is exit.
    if (lado === 'VENDA' && cPrecoCompra >= 0 && cPrecoVenda >= 0 && cPin === cPrecoCompra && cPout === cPrecoVenda) {
      pIn = parseBrNumber(get(cPrecoVenda));
      pOut = parseBrNumber(get(cPrecoCompra));
    }
    const pts = parseBrNumber(get(cPts));
    const rawGross = parseBrNumber(get(cGross));
    const rawCosts = parseBrNumber(get(cCosts));
    const rawNet = parseBrNumber(get(cNet));
    const rawMep = parseBrNumber(get(cMep));
    const rawMen = parseBrNumber(get(cMen));
    const mep = rawMep != null ? roundHalfUp(Math.abs(rawMep), 2) : null;
    const men = rawMen != null ? roundHalfUp(-Math.abs(rawMen), 2) : null;

    const { gross, costs, net } = applyCostRule(ativo, qtd, rawGross, rawCosts, rawNet, ws, {
      assumeGrossIfEqual: true,
      respectWsMode: true,
    });

    const execId = buildExecId({
      ativo,
      opened_at: openedAt,
      closed_at: closedAt,
      lado,
      qtd,
      res_bruto: gross,
    });

    results.push({
      exec_id: execId,
      ativo,
      ativo_base: resolveBaseTicker(ws, ativo),
      lado,
      qtd: qtd != null && Number.isInteger(qtd) ? qtd : qtd,
      opened_at: openedAt,
      closed_at: closedAt,
      preco_entrada: pIn,
      preco_saida: pOut,
      res_pontos: pts,
      mep,
      men,
      res_bruto: gross,
      custos: costs,
      res_liquido: net,
      origem: 'CSV_IMPORT',
      matched_op_id: null,
      match_diff_seg: null,
    });
  }
  return results;
}

export interface ReconcileMatch {
  exec: ExecutionRow;
  op: Operation;
  diffSec: number;
  matchMode: 'TIMESTAMP' | 'REPLAY_SIGNATURE';
}

function getDurationSec(startIso?: string | null, endIso?: string | null): number | null {
  if (!startIso || !endIso) return null;
  const a = Date.parse(startIso);
  const b = Date.parse(endIso);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return (b - a) / 1000;
}

export function reconcileExecutions(
  execs: ExecutionRow[],
  operations: Operation[]
): { matches: ReconcileMatch[]; unmatched: ExecutionRow[] } {
  const eligible = operations.filter(
    (o) =>
      o.started_at &&
      ['EXECUTADA', 'IMPULSO', 'CORREU_ATRAS'].includes(o.kind)
  );
  const usedOps = new Set<string>();
  const matches: ReconcileMatch[] = [];
  const remainingAfterTimestamp: ExecutionRow[] = [];

  const sorted = [...execs].sort((a, b) => (a.opened_at ?? '').localeCompare(b.opened_at ?? ''));

  // Pass 1: Standard live timestamp matching (+/- 180s window)
  for (const ex of sorted) {
    const dtEx = ex.opened_at ? Date.parse(ex.opened_at) : NaN;
    if (!Number.isFinite(dtEx)) {
      remainingAfterTimestamp.push(ex);
      continue;
    }
    let bestOp: Operation | null = null;
    let bestDiff = 0;
    let bestScore = Infinity;

    for (const op of eligible) {
      if (usedOps.has(op.id)) continue;
      const dtOp = Date.parse(op.started_at);
      if (!Number.isFinite(dtOp)) continue;
      const diff = Math.abs((dtOp - dtEx) / 1000);
      if (diff > MATCH_WINDOW_SEC) continue;
      const oppSide = op.corretora?.lado || op.side_visual;
      const sidePenalty = !ex.lado || !oppSide || ex.lado === oppSide || oppSide === 'POSICIONADO' ? 0 : 90;
      const qtdPenalty =
        ex.qtd != null && op.corretora?.qtd != null && ex.qtd !== op.corretora.qtd ? 45 : 0;
      const score = diff + sidePenalty + qtdPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestOp = op;
        bestDiff = roundHalfUp(diff, 1);
      }
    }

    if (bestOp) {
      usedOps.add(bestOp.id);
      matches.push({ exec: ex, op: bestOp, diffSec: bestDiff, matchMode: 'TIMESTAMP' });
    } else {
      remainingAfterTimestamp.push(ex);
    }
  }

  // Pass 2: Replay / Historical-date matching
  // In Profit Pro Replay, exported trades carry the historical replay date (e.g. 18/08/2025)
  // while Diário Vivo's live-recorded operations carry today's wall-clock date.
  // Match strictly by (ativo_base + lado + qtd + close res_bruto/res_pontos + duration proximity)
  // in chronological order so there are zero false positives.
  const unmatched: ExecutionRow[] = [];
  const unusedOpsChrono = eligible
    .filter((op) => !usedOps.has(op.id))
    .sort((a, b) => (a.started_at ?? '').localeCompare(b.started_at ?? ''));

  for (const ex of remainingAfterTimestamp) {
    const exBase = (ex.ativo_base || ex.ativo || '').toUpperCase().replace(/^\[R\]\s*/i, '').slice(0, 3);
    const exDur = getDurationSec(ex.opened_at, ex.closed_at);
    let bestOp: Operation | null = null;
    let bestScore = Infinity;

    for (let idx = 0; idx < unusedOpsChrono.length; idx++) {
      const op = unusedOpsChrono[idx];
      if (usedOps.has(op.id)) continue;

      const opBase = (op.corretora?.ativo_base || op.corretora?.ativo || '')
        .toUpperCase()
        .replace(/^\[R\]\s*/i, '')
        .slice(0, 3);
      const isSameFamily =
        exBase === opBase ||
        (exBase === 'DOL' && opBase === 'WDO') ||
        (exBase === 'WDO' && opBase === 'DOL') ||
        (exBase === 'IND' && opBase === 'WIN') ||
        (exBase === 'WIN' && opBase === 'IND');
      if (exBase && opBase && !isSameFamily) continue;

      const opSide = op.corretora?.lado || op.side_visual;
      if (ex.lado && opSide && opSide !== 'POSICIONADO' && ex.lado !== opSide) continue;

      const opQtd = op.corretora?.qtd;
      if (ex.qtd != null && opQtd != null && ex.qtd !== opQtd) continue;

      // Require strong financial or points signature match
      const opGross = op.corretora?.res_bruto;
      const opPts = op.corretora?.res_pontos;
      const grossDiff =
        ex.res_bruto != null && opGross != null ? Math.abs(ex.res_bruto - opGross) : null;
      const ptsDiff =
        ex.res_pontos != null && opPts != null ? Math.abs(ex.res_pontos - opPts) : null;

      const grossTol =
        ex.res_bruto != null ? Math.max(5, Math.abs(ex.res_bruto) * 0.05) : 5;
      const grossMatch = grossDiff != null && grossDiff <= grossTol;
      const ptsMatch = exBase === opBase && ptsDiff != null && ptsDiff <= 0.55;
      if (!grossMatch && !ptsMatch) continue;

      const opDur = getDurationSec(op.started_at, op.ended_at);
      const durDiff = exDur != null && opDur != null ? Math.abs(exDur - opDur) : 0;
      if (exDur != null && opDur != null && durDiff > 45) continue;

      // Prefer operations that haven't already been reconciled from Profit CSV, and prefer closer financial/duration match
      const alreadyProfitBonus = op.ficha?.mep_men_origem === 'CORRETORA_PROFIT' ? 50 : 0;
      const familyPenalty = exBase && opBase && exBase !== opBase ? 15 : 0;
      const score =
        (grossDiff ?? 0) * 0.5 +
        (exBase === opBase ? (ptsDiff ?? 0) * 10 : 0) +
        durDiff * 0.3 +
        alreadyProfitBonus +
        familyPenalty +
        // Slight preference for most recent matching session ops when multiple identical trades exist
        (unusedOpsChrono.length - 1 - idx) * 0.01;

      if (score < bestScore) {
        bestScore = score;
        bestOp = op;
      }
    }

    if (bestOp) {
      usedOps.add(bestOp.id);
      matches.push({ exec: ex, op: bestOp, diffSec: 0, matchMode: 'REPLAY_SIGNATURE' });
    } else {
      unmatched.push(ex);
    }
  }

  return { matches, unmatched };
}

export function formatMoney(val: number | null | undefined, symbol = 'R$'): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : val > 0 ? '+' : '';
  const abs = Math.abs(val).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}${symbol} ${abs}`;
}

export function formatMoneyPlain(val: number | null | undefined, symbol = 'R$'): string {
  if (val == null || !Number.isFinite(val)) return '—';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${sign}${symbol} ${abs}`;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return '—';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m > 0 ? `${m}m ${String(r).padStart(2, '0')}s` : `${r}s`;
}
