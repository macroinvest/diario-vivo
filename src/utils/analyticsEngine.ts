import type { FichaTecnica, Operacional, Operation, StressAlert, Workspace } from '../types/diario.ts';
import { applyCostRule, enforceMepMenInvariant, roundHalfUp } from './tradingMath.ts';

export const DAYS_PT = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sab', 'Dom'];

export interface AnalyticsFilters {
  period?: string;
  dateFrom?: string;
  dateTo?: string;
  side?: string;
  hourFrom?: string;
  hourTo?: string;
  minSample?: number;
  reqOps?: string[];
  excOps?: string[];
  reqKinds?: string[];
  excKinds?: string[];
  reqSents?: string[];
  excSents?: string[];
}

export interface GroupRow {
  key: string;
  total: number;
  com_financeiro: number;
  amostra_pequena: boolean;
  win_rate: number | null;
  net: number | null;
  avg_op: number | null;
  ev: number | null;
  ev_r: number | null;
  payoff: number | null;
}

export interface MiniSummary {
  total: number;
  com_fin: number;
  wins: number;
  losses: number;
  net: number;
  has_fin: boolean;
  win_rate: number | null;
  payoff: number | null;
  avg_op: number | null;
  drawdown: number;
  maior_perda: number | null;
}

export interface RuleBrokenRow {
  regra: string;
  ocorrencias: number;
  unidade: string;
  impacto: number | null;
  configurada: boolean;
}

export interface EquityPoint {
  id: string;
  label: string;
  pnl: number;
  r_mult: number;
  equity: number;
  equity_r: number;
  dd: number;
  dd_r: number;
  kind: string;
}

export interface DailyBar {
  date: string;
  label: string;
  total: number;
  com_fin: number;
  net: number | null;
  r_mult: number | null;
}

export interface CalendarMonth {
  ym: string;
  year: number;
  month: number;
  first_weekday: number;
  num_days: number;
  days: Record<number, { total: number; net: number | null; has_fin: boolean }>;
}

export interface MotivadorCmpRow {
  motivador: string;
  atendido_n: number;
  faltou_n: number;
  atendido_net: number | null;
  faltou_net: number | null;
  atendido_avg: number | null;
  faltou_avg: number | null;
  delta_avg: number | null;
  atendido_wr: number | null;
  faltou_wr: number | null;
  amostra_pequena: boolean;
}

export interface AnalyticsStats {
  resumo_cards: {
    hoje: MiniSummary;
    semana: MiniSummary & { label: string; days: Array<{ day: string; count: number; net: number; has_fin: boolean }> };
    ultimas_10: MiniSummary;
    mes: MiniSummary & { label: string };
    onde_ganha_30d: ({ key: string } & MiniSummary) | null;
    dias_operados: number;
    ops_per_day: number;
    dias_positivos_pct: number;
    ultimos_20_pregoes: DailyBar[];
    avg_op_20_pregoes: number | null;
    maior_ganho: number;
    maior_perda: number;
    max_win_streak: number;
    max_loss_streak: number;
    duracao_media_seg: number | null;
  };
  facets: {
    operacionais: string[];
    kinds: string[];
    sentimentos: string[];
  };
  kpis: {
    total_oportunidades: number;
    total_sem_filtro: number;
    com_financeiro: number;
    com_ia: number;
    executadas: number;
    impulso: number;
    na_pedra: number;
    correu_atras: number;
    desistencia: number;
    protocolo_pct: number | null;
    divergencias_lado: number;
    net_total: number | null;
    gross_total: number | null;
    costs_total: number | null;
    cost_pct_gross: number | null;
    ret_cap_pct: number | null;
    wins: number;
    losses: number;
    breakevens: number;
    win_rate: number | null;
    avg_win: number | null;
    avg_loss: number | null;
    payoff: number | null;
    profit_factor: number | null;
    expectancy: number | null;
    expectancy_r: number | null;
    max_drawdown: number | null;
    max_drawdown_r: number | null;
    max_drawdown_pct: number | null;
    amostra_pequena: boolean;
  };
  matriz_qualidade: {
    gain_bom: { count: number; net: number; pct: number };
    gain_ruim: { count: number; net: number; pct: number };
    loss_bom: { count: number; net: number; pct: number };
    loss_ruim: { count: number; net: number; pct: number };
    total_classificados: number;
    nao_classificados: number;
  };
  excursoes: {
    n_mep: number;
    n_men: number;
    avg_mep: number | null;
    avg_men: number | null;
    avg_mep_wins: number | null;
    avg_men_wins: number | null;
    avg_mep_losses: number | null;
    avg_men_losses: number | null;
    eficiencia_saida_pct: number | null;
  };
  verificacao: {
    registros_no_workspace: number;
    registros_apos_filtro: number;
    trades_com_financeiro: number;
    soma_bruto_menos_custos: number | null;
    liquido_apurado: number | null;
    dias_operados: number;
  };
  missao_semana: string;
  equity_curve: EquityPoint[];
  daily_bars: DailyBar[];
  calendar_months: CalendarMonth[];
  hour_day_matrix: {
    hours: Array<{
      hour: string;
      days: Record<string, { count: number; fin_n: number; net: number | null; avg: number | null } | null>;
    }>;
    days: string[];
  };
  rules_broken: RuleBrokenRow[];
  patterns: { best: GroupRow[]; worst: GroupRow[]; behavioral: GroupRow[] };
  motivadores: MotivadorCmpRow[];
  top_traps: Array<{ armadilha: string; ocorrencias: number }>;
  recortes: Record<string, GroupRow[]>;
}

function parseDateLocal(iso?: string | null): Date | null {
  if (!iso) return null;
  const s = String(iso).slice(0, 19);
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0));
}

function dateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseHhmm(s?: string): number | null {
  if (!s || !s.includes(':')) return null;
  const [hh, mm] = s.split(':').map(Number);
  if (!Number.isFinite(hh) || !Number.isFinite(mm)) return null;
  return hh * 60 + mm;
}

function boolLabel(val: unknown): 'Sim' | 'Não' | null {
  if (val === true || String(val).toLowerCase() === 'true' || String(val).toLowerCase() === 'sim') return 'Sim';
  if (val === false || String(val).toLowerCase() === 'false' || String(val).toLowerCase() === 'nao' || String(val).toLowerCase() === 'não') return 'Não';
  return null;
}

function weekdayPtIndex(d: Date): number {
  // Monday=0 ... Sunday=6
  return (d.getDay() + 6) % 7;
}

function toNum(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

interface NormalizedRecord {
  op: Operation;
  dt: Date | null;
  lado: string;
  ativo: string;
  ficha: FichaTecnica;
  sents: string[];
  pts: number | null;
  pnl: number | null;
  gross: number | null;
  costs: number;
}

export function mergeFicha(op: Operation): FichaTecnica {
  const aiF = op.analysis?.ficha_tecnica ?? {};
  const merged: FichaTecnica = { ...aiF };
  if (op.analysis?.emocional && !merged.emocional) merged.emocional = op.analysis.emocional;
  if (op.analysis?.emocional_palavra && !merged.emocional_palavra) {
    merged.emocional_palavra = op.analysis.emocional_palavra;
  }
  if (op.analysis?.sentimento_detectado?.length && !merged.sentimentos?.length) {
    merged.sentimentos = [...op.analysis.sentimento_detectado];
  }
  const manual = op.ficha ?? {};
  for (const [k, v] of Object.entries(manual)) {
    if (v != null && v !== '' && !(Array.isArray(v) && v.length === 0)) {
      (merged as Record<string, unknown>)[k] = v;
    }
  }
  return merged;
}

function matchesPeriod(dt: Date | null, period: string, dateFrom: string, dateTo: string, now: Date): boolean {
  if (!period || period === 'all') return true;
  if (!dt) return false;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dStart = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((todayStart - dStart) / 86400000);
  if (period === '7d') return diffDays >= 0 && diffDays <= 6;
  if (period === '30d') return diffDays >= 0 && diffDays <= 29;
  if (period === '60d') return diffDays >= 0 && diffDays <= 59;
  if (period === '90d') return diffDays >= 0 && diffDays <= 89;
  if (period === 'month') return dt.getFullYear() === now.getFullYear() && dt.getMonth() === now.getMonth();
  if (period === 'year') return dt.getFullYear() === now.getFullYear();
  if (period === 'custom') {
    const dk = dateKey(dt);
    if (dateFrom && dk < dateFrom.slice(0, 10)) return false;
    if (dateTo && dk > dateTo.slice(0, 10)) return false;
  }
  return true;
}

function buildGroupRows(map: Map<string, NormalizedRecord[]>, minSample: number, risk1r: number): GroupRow[] {
  const rows: GroupRow[] = [];
  for (const [key, group] of map.entries()) {
    const gp = group.map((x) => x.pnl).filter((v): v is number => v != null);
    const gw = gp.filter((v) => v > 0);
    const gl = gp.filter((v) => v < 0);
    const net = gp.length ? roundHalfUp(gp.reduce((a, b) => a + b, 0), 2) : null;
    const wr = gp.length ? roundHalfUp((gw.length / gp.length) * 100, 1) : null;
    const avgOp = net != null && gp.length ? roundHalfUp(net / gp.length, 2) : null;
    const evR = avgOp != null && risk1r > 0 ? roundHalfUp(avgOp / risk1r, 2) : null;
    const avgW = gw.length ? gw.reduce((a, b) => a + b, 0) / gw.length : null;
    const avgL = gl.length ? gl.reduce((a, b) => a + b, 0) / gl.length : null;
    const payoff = avgW != null && avgL != null && avgL !== 0 ? roundHalfUp(avgW / Math.abs(avgL), 2) : null;
    const sampleN = gp.length || group.length;
    rows.push({
      key,
      total: group.length,
      com_financeiro: gp.length,
      amostra_pequena: sampleN < minSample,
      win_rate: wr,
      net,
      avg_op: avgOp,
      ev: avgOp,
      ev_r: evR,
      payoff,
    });
  }
  rows.sort((a, b) => (b.net ?? -1e12) - (a.net ?? -1e12) || b.total - a.total);
  return rows;
}

function calcMini(group: NormalizedRecord[]): MiniSummary {
  const gp = group.map((x) => x.pnl).filter((v): v is number => v != null);
  const gw = gp.filter((v) => v > 0);
  const gl = gp.filter((v) => v < 0);
  const wr = gp.length ? roundHalfUp((gw.length / gp.length) * 100, 1) : null;
  const avgW = gw.length ? gw.reduce((a, b) => a + b, 0) / gw.length : null;
  const avgL = gl.length ? gl.reduce((a, b) => a + b, 0) / gl.length : null;
  const pay = avgW != null && avgL != null && avgL !== 0 ? roundHalfUp(avgW / Math.abs(avgL), 2) : null;
  const net = gp.length ? roundHalfUp(gp.reduce((a, b) => a + b, 0), 2) : 0;
  const avgOp = gp.length ? roundHalfUp(net / gp.length, 2) : null;
  let cum = 0;
  let pk = 0;
  let mdd = 0;
  for (const v of gp) {
    cum += v;
    pk = Math.max(pk, cum);
    mdd = Math.min(mdd, cum - pk);
  }
  return {
    total: group.length,
    com_fin: gp.length,
    wins: gw.length,
    losses: gl.length,
    net,
    has_fin: gp.length > 0,
    win_rate: wr,
    payoff: pay,
    avg_op: avgOp,
    drawdown: roundHalfUp(mdd, 2),
    maior_perda: gl.length ? roundHalfUp(Math.min(...gl), 2) : null,
  };
}

export function computeStats(
  ws: Workspace,
  operations: Operation[],
  filters: AnalyticsFilters = {},
  nowRef: Date = new Date()
): AnalyticsStats {
  const minSample = filters.minSample ?? ws.min_sample ?? 10;
  const risk1r = Number(ws.risk_per_r ?? 0) || 0;
  const capitalRef = Number(ws.capital_ref ?? 0) || 0;
  const maxLossDay = Number(ws.max_loss_day ?? 0) || 0;
  const goalDay = Number(ws.goal_day ?? 0) || 0;
  const maxOpsDay = Number(ws.max_ops_day ?? 0) || 0;
  const stopOnGoal = Boolean(ws.stop_on_goal);
  const symbol = ws.currency_symbol || 'R$';

  const allRecs: NormalizedRecord[] = operations
    .map((op) => {
      const cor = op.corretora ?? {};
      let lado = String(cor.lado ?? op.side_visual ?? 'INDEFINIDO').toUpperCase();
      if (lado !== 'COMPRA' && lado !== 'VENDA') lado = 'INDEFINIDO';
      const ativo = String(cor.ativo_base ?? cor.ativo ?? 'N/D').toUpperCase();
      const ficha = mergeFicha(op);
      const sents = Array.from(
        new Set((ficha.sentimentos ?? op.analysis?.sentimento_detectado ?? []).map((x) => String(x).trim()).filter(Boolean))
      );
      const pnl = cor.res_liquido != null && Number.isFinite(Number(cor.res_liquido)) ? Number(cor.res_liquido) : null;
      const gross =
        pnl != null
          ? Number(cor.res_bruto != null ? cor.res_bruto : pnl)
          : null;
      const costs = pnl != null ? Number(cor.custos ?? 0) : 0;
      return {
        op,
        dt: parseDateLocal(op.started_at),
        lado,
        ativo,
        ficha,
        sents,
        pts: toNum(cor.res_pontos),
        pnl,
        gross,
        costs,
      };
    })
    .sort((a, b) => (a.op.started_at || '').localeCompare(b.op.started_at || ''));

  const facetOps = Array.from(new Set(allRecs.map((r) => r.op.operacional || 'SEM_OPERACIONAL'))).sort();
  const facetKinds = Array.from(new Set(allRecs.map((r) => r.op.kind || 'EXECUTADA'))).sort();
  const facetSents = Array.from(new Set(allRecs.flatMap((r) => r.sents))).sort();

  const hMin = parseHhmm(filters.hourFrom);
  const hMax = parseHhmm(filters.hourTo);
  const rOps = new Set(filters.reqOps ?? []);
  const eOps = new Set(filters.excOps ?? []);
  const rKinds = new Set(filters.reqKinds ?? []);
  const eKinds = new Set(filters.excKinds ?? []);
  const rSents = new Set((filters.reqSents ?? []).map((x) => x.toLowerCase()));
  const eSents = new Set((filters.excSents ?? []).map((x) => x.toLowerCase()));

  const recs = allRecs.filter((r) => {
    if (!matchesPeriod(r.dt, filters.period ?? 'all', filters.dateFrom ?? '', filters.dateTo ?? '', nowRef)) return false;
    if (filters.side && filters.side !== 'all' && r.lado !== filters.side) return false;
    if (r.dt && (hMin != null || hMax != null)) {
      const mins = r.dt.getHours() * 60 + r.dt.getMinutes();
      if (hMin != null && mins < hMin) return false;
      if (hMax != null && mins > hMax) return false;
    }
    const opK = r.op.operacional || 'SEM_OPERACIONAL';
    const kndK = r.op.kind || 'EXECUTADA';
    if (rOps.size && !rOps.has(opK)) return false;
    if (eOps.has(opK)) return false;
    if (rKinds.size && !rKinds.has(kndK)) return false;
    if (eKinds.has(kndK)) return false;
    const sLow = r.sents.map((s) => s.toLowerCase());
    if (rSents.size && !sLow.some((s) => rSents.has(s))) return false;
    if (sLow.some((s) => eSents.has(s))) return false;
    return true;
  });

  const kindCounts: Record<string, number> = {};
  for (const r of recs) kindCounts[r.op.kind] = (kindCounts[r.op.kind] ?? 0) + 1;

  const totalOpps = recs.length;
  const nProtocolo = recs.filter((r) => r.op.protocolo_verbal).length;
  const nDivLado = recs.filter((r) => r.op.lado_bateu === false).length;
  const nWithAi = recs.filter((r) => r.op.analysis && Object.keys(r.op.analysis).length > 0).length;

  const finRecs = recs.filter((r) => r.pnl != null);
  const pnls = finRecs.map((r) => r.pnl as number);
  const grossList = finRecs.map((r) => r.gross as number);
  const costsList = finRecs.map((r) => r.costs);
  const wins = pnls.filter((v) => v > 0);
  const losses = pnls.filter((v) => v < 0);
  const bevens = pnls.filter((v) => v === 0);

  const netTotal = finRecs.length ? roundHalfUp(pnls.reduce((a, b) => a + b, 0), 2) : null;
  const grossTotal = finRecs.length ? roundHalfUp(grossList.reduce((a, b) => a + b, 0), 2) : null;
  const costsTotal = finRecs.length ? roundHalfUp(costsList.reduce((a, b) => a + b, 0), 2) : null;
  const winRate = pnls.length ? roundHalfUp((wins.length / pnls.length) * 100, 1) : null;
  const avgWin = wins.length ? roundHalfUp(wins.reduce((a, b) => a + b, 0) / wins.length, 2) : null;
  const avgLoss = losses.length ? roundHalfUp(losses.reduce((a, b) => a + b, 0) / losses.length, 2) : null;
  const payoff = avgWin != null && avgLoss != null && avgLoss !== 0 ? roundHalfUp(avgWin / Math.abs(avgLoss), 2) : null;
  const sumLosses = losses.reduce((a, b) => a + b, 0);
  const profitFactor = wins.length && sumLosses < 0 ? roundHalfUp(wins.reduce((a, b) => a + b, 0) / Math.abs(sumLosses), 2) : null;
  const expectancy = netTotal != null && pnls.length ? roundHalfUp(netTotal / pnls.length, 2) : null;
  const expectancyR = expectancy != null && risk1r > 0 ? roundHalfUp(expectancy / risk1r, 2) : null;
  const costPctGross = grossTotal != null && grossTotal !== 0 && costsTotal ? roundHalfUp((costsTotal / Math.abs(grossTotal)) * 100, 1) : null;
  const retCapPct = netTotal != null && capitalRef > 0 ? roundHalfUp((netTotal / capitalRef) * 100, 2) : null;

  // Equity & Drawdown
  const equityCurve: EquityPoint[] = [];
  let cum = 0;
  let cumR = 0;
  let peak = 0;
  let peakR = 0;
  let maxDd = 0;
  let maxDdR = 0;
  for (const r of finRecs) {
    const v = r.pnl as number;
    const rm = risk1r > 0 ? roundHalfUp(v / risk1r, 2) : 0;
    cum += v;
    cumR += rm;
    peak = Math.max(peak, cum);
    peakR = Math.max(peakR, cumR);
    const dd = cum - peak;
    const ddR = cumR - peakR;
    maxDd = Math.min(maxDd, dd);
    maxDdR = Math.min(maxDdR, ddR);
    equityCurve.push({
      id: r.op.id,
      label: r.dt ? `${String(r.dt.getDate()).padStart(2, '0')}/${String(r.dt.getMonth() + 1).padStart(2, '0')} ${String(r.dt.getHours()).padStart(2, '0')}:${String(r.dt.getMinutes()).padStart(2, '0')}` : r.op.id,
      pnl: roundHalfUp(v, 2),
      r_mult: rm,
      equity: roundHalfUp(cum, 2),
      equity_r: roundHalfUp(cumR, 2),
      dd: roundHalfUp(dd, 2),
      dd_r: roundHalfUp(ddR, 2),
      kind: r.op.kind,
    });
  }
  const maxDdPct = finRecs.length && capitalRef > 0 ? roundHalfUp((Math.abs(maxDd) / capitalRef) * 100, 2) : null;

  // Matriz 2x2
  const mq = {
    gain_bom: { count: 0, net: 0, pct: 0 },
    gain_ruim: { count: 0, net: 0, pct: 0 },
    loss_bom: { count: 0, net: 0, pct: 0 },
    loss_ruim: { count: 0, net: 0, pct: 0 },
  };
  let naoClassificados = 0;
  for (const r of finRecs) {
    const boa = boolLabel(r.ficha.boa_operacao);
    if (!boa || r.pnl === 0) {
      naoClassificados++;
      continue;
    }
    const slot =
      (r.pnl as number) > 0
        ? boa === 'Sim'
          ? 'gain_bom'
          : 'gain_ruim'
        : boa === 'Sim'
          ? 'loss_bom'
          : 'loss_ruim';
    mq[slot].count++;
    mq[slot].net = roundHalfUp(mq[slot].net + (r.pnl as number), 2);
  }
  const mqTotal = mq.gain_bom.count + mq.gain_ruim.count + mq.loss_bom.count + mq.loss_ruim.count;
  for (const k of ['gain_bom', 'gain_ruim', 'loss_bom', 'loss_ruim'] as const) {
    mq[k].pct = mqTotal ? roundHalfUp((mq[k].count / mqTotal) * 100, 1) : 0;
  }

  // MEP / MEN
  const meps: number[] = [];
  const mens: number[] = [];
  const mepW: number[] = [];
  const menW: number[] = [];
  const mepL: number[] = [];
  const menL: number[] = [];
  const efList: number[] = [];
  for (const r of recs) {
    const mep = toNum(r.ficha.mep);
    const men = toNum(r.ficha.men);
    if (mep != null) {
      meps.push(mep);
      if (r.pnl != null) (r.pnl > 0 ? mepW : mepL).push(mep);
      if (r.pts != null && mep > 0 && (r.pnl ?? 0) > 0) {
        efList.push(Math.min(100, (r.pts / mep) * 100));
      }
    }
    if (men != null) {
      mens.push(men);
      if (r.pnl != null) (r.pnl > 0 ? menW : menL).push(men);
    }
  }
  const avgOf = (arr: number[]) => (arr.length ? roundHalfUp(arr.reduce((a, b) => a + b, 0) / arr.length, 2) : null);

  // Buckets / Recortes
  const bucketKeys = [
    'operacional', 'kind', 'emocional_palavra', 'sentimento', 'emocional', 'ativo', 'lado', 'modo', 'dia_semana',
    'tipo_mercado', 'saldo_agressao', 'ponto_interesse', 'motivador_entrada', 'defesa_book', 'absorcao_clara',
    'stop_atras_de', 'alvo_em', 'saida_por', 'parcial', 'alvo', 'respeitou_horarios',
    'alinhamento_interno', 'alinhamento_externo', 'como_saiu', 'nota_execucao', 'leitura_fluxo',
  ];
  const buckets = new Map<string, Map<string, NormalizedRecord[]>>();
  for (const bk of bucketKeys) buckets.set(bk, new Map());
  const addTo = (bk: string, label: string, r: NormalizedRecord) => {
    const m = buckets.get(bk)!;
    const arr = m.get(label) ?? [];
    arr.push(r);
    m.set(label, arr);
  };

  const motAtt = new Map<string, NormalizedRecord[]>();
  const motMis = new Map<string, NormalizedRecord[]>();
  const trapsCounter = new Map<string, number>();
  const dayGroups = new Map<string, NormalizedRecord[]>();
  const hmMatrix = new Map<string, { count: number; fin_n: number; net: number }>();

  for (const r of recs) {
    const f = r.ficha;
    addTo('operacional', r.op.operacional || 'SEM_OPERACIONAL', r);
    addTo('kind', r.op.kind || 'EXECUTADA', r);
    addTo('ativo', r.ativo, r);
    addTo('lado', r.lado, r);
    addTo('modo', r.op.mode || 'GESTAO', r);
    for (const s of r.sents) addTo('sentimento', s, r);
    if (f.emocional_palavra) addTo('emocional_palavra', String(f.emocional_palavra), r);
    if (f.emocional) addTo('emocional', String(f.emocional).toUpperCase(), r);
    if (f.tipo_mercado) addTo('tipo_mercado', String(f.tipo_mercado), r);
    if (f.saldo_agressao) addTo('saldo_agressao', String(f.saldo_agressao), r);
    for (const sf of ['como_saiu', 'nota_execucao', 'leitura_fluxo'] as const) {
      if (f[sf]) addTo(sf, String(f[sf]), r);
    }
    for (const bf of ['defesa_book', 'absorcao_clara', 'parcial', 'alvo', 'respeitou_horarios'] as const) {
      const bl = boolLabel(f[bf]);
      if (bl) addTo(bf, bl, r);
    }
    for (const lf of [
      'ponto_interesse',
      'motivador_entrada',
      'stop_atras_de',
      'alvo_em',
      'saida_por',
      'alinhamento_interno',
      'alinhamento_externo',
    ] as const) {
      const vals = f[lf] ?? [];
      for (const item of vals) if (item) addTo(lf, String(item), r);
    }
    for (const trap of r.op.analysis?.armadilhas_detectadas ?? []) {
      const t = String(trap).trim();
      if (t) trapsCounter.set(t, (trapsCounter.get(t) ?? 0) + 1);
    }
    for (const mt of r.op.analysis?.motivadores_status ?? []) {
      const txt = String(mt.texto ?? '').trim();
      if (!txt) continue;
      if (mt.status === 'ATENDIDO') {
        const a = motAtt.get(txt) ?? [];
        a.push(r);
        motAtt.set(txt, a);
      } else if (mt.status === 'FALTOU') {
        const a = motMis.get(txt) ?? [];
        a.push(r);
        motMis.set(txt, a);
      }
    }
    if (r.dt) {
      const dk = dateKey(r.dt);
      const dg = dayGroups.get(dk) ?? [];
      dg.push(r);
      dayGroups.set(dk, dg);
      const dw = DAYS_PT[weekdayPtIndex(r.dt)];
      addTo('dia_semana', dw, r);
      const hk = `${dw}|${String(r.dt.getHours()).padStart(2, '0')}`;
      const cell = hmMatrix.get(hk) ?? { count: 0, fin_n: 0, net: 0 };
      cell.count++;
      if (r.pnl != null) {
        cell.fin_n++;
        cell.net = roundHalfUp(cell.net + r.pnl, 2);
      }
      hmMatrix.set(hk, cell);
    }
  }

  // Motivadores comparison
  const allMotKeys = Array.from(new Set([...motAtt.keys(), ...motMis.keys()])).sort();
  const motivadoresCmp: MotivadorCmpRow[] = allMotKeys
    .map((mk) => {
      const att = motAtt.get(mk) ?? [];
      const mis = motMis.get(mk) ?? [];
      const ap = att.map((x) => x.pnl).filter((v): v is number => v != null);
      const mp = mis.map((x) => x.pnl).filter((v): v is number => v != null);
      const aAvg = ap.length ? roundHalfUp(ap.reduce((a, b) => a + b, 0) / ap.length, 2) : null;
      const mAvg = mp.length ? roundHalfUp(mp.reduce((a, b) => a + b, 0) / mp.length, 2) : null;
      const delta = aAvg != null && mAvg != null ? roundHalfUp(aAvg - mAvg, 2) : null;
      return {
        motivador: mk,
        atendido_n: att.length,
        faltou_n: mis.length,
        atendido_net: ap.length ? roundHalfUp(ap.reduce((a, b) => a + b, 0), 2) : null,
        faltou_net: mp.length ? roundHalfUp(mp.reduce((a, b) => a + b, 0), 2) : null,
        atendido_avg: aAvg,
        faltou_avg: mAvg,
        delta_avg: delta,
        atendido_wr: ap.length ? roundHalfUp((ap.filter((v) => v > 0).length / ap.length) * 100, 1) : null,
        faltou_wr: mp.length ? roundHalfUp((mp.filter((v) => v > 0).length / mp.length) * 100, 1) : null,
        amostra_pequena: (ap.length + mp.length || att.length + mis.length) < minSample,
      };
    })
    .sort((a, b) => Math.abs(b.delta_avg ?? 0) - Math.abs(a.delta_avg ?? 0));

  // Daily bars & Calendar months
  const dailyBars: DailyBar[] = [];
  const monthsMap = new Map<string, Record<number, { total: number; net: number | null; has_fin: boolean }>>();
  for (const dk of Array.from(dayGroups.keys()).sort()) {
    const g = dayGroups.get(dk)!;
    const gp = g.map((x) => x.pnl).filter((v): v is number => v != null);
    const dNet = gp.length ? roundHalfUp(gp.reduce((a, b) => a + b, 0), 2) : null;
    dailyBars.push({
      date: dk,
      label: `${dk.slice(8, 10)}/${dk.slice(5, 7)}`,
      total: g.length,
      com_fin: gp.length,
      net: dNet,
      r_mult: dNet != null && risk1r > 0 ? roundHalfUp(dNet / risk1r, 2) : null,
    });
    const ym = dk.slice(0, 7);
    const mDays = monthsMap.get(ym) ?? {};
    mDays[Number(dk.slice(8, 10))] = { total: g.length, net: dNet, has_fin: gp.length > 0 };
    monthsMap.set(ym, mDays);
  }

  const calendarMonths: CalendarMonth[] = Array.from(monthsMap.keys())
    .sort()
    .reverse()
    .map((ym) => {
      const year = Number(ym.slice(0, 4));
      const month = Number(ym.slice(5, 7));
      const firstDate = new Date(year, month - 1, 1);
      const numDays = new Date(year, month, 0).getDate();
      return {
        ym,
        year,
        month,
        first_weekday: weekdayPtIndex(firstDate),
        num_days: numDays,
        days: monthsMap.get(ym)!,
      };
    });

  // Hour x Day matrix
  const hoursSet = new Set<number>();
  for (const k of hmMatrix.keys()) hoursSet.add(Number(k.split('|')[1]));
  const hoursActive = hoursSet.size ? Array.from(hoursSet).sort((a, b) => a - b) : [9, 10, 11, 12, 13, 14, 15, 16, 17];
  const hourDayCells = hoursActive.map((h) => {
    const days: Record<string, { count: number; fin_n: number; net: number | null; avg: number | null } | null> = {};
    for (const dw of DAYS_PT) {
      const c = hmMatrix.get(`${dw}|${String(h).padStart(2, '0')}`);
      days[dw] = c && c.count > 0
        ? {
            count: c.count,
            fin_n: c.fin_n,
            net: c.fin_n ? c.net : null,
            avg: c.fin_n ? roundHalfUp(c.net / c.fin_n, 2) : null,
          }
        : null;
    }
    return { hour: `${String(h).padStart(2, '0')}h`, days };
  });

  // Rules broken
  let vLossD = 0;
  let vLossN = 0;
  let vOpsD = 0;
  let vOpsN = 0;
  let vGoalO = 0;
  let vGoalN = 0;
  for (const [, g] of dayGroups.entries()) {
    const gf = g.filter((x) => x.pnl != null);
    const daySum = gf.reduce((a, b) => a + (b.pnl as number), 0);
    if (maxLossDay > 0 && gf.length && daySum < -Math.abs(maxLossDay)) {
      vLossD++;
      vLossN += daySum;
    }
    const eg = g.filter((x) => ['EXECUTADA', 'IMPULSO', 'CORREU_ATRAS'].includes(x.op.kind));
    if (maxOpsDay > 0 && eg.length > maxOpsDay) {
      vOpsD++;
      vOpsN += eg.slice(maxOpsDay).reduce((a, b) => a + (b.pnl ?? 0), 0);
    }
    if (stopOnGoal && goalDay > 0 && gf.length) {
      let run = 0;
      let hit = false;
      for (const x of gf) {
        if (hit) {
          vGoalO++;
          vGoalN += x.pnl as number;
        }
        run += x.pnl as number;
        if (run >= goalDay) hit = true;
      }
    }
  }

  const jpRanges = (ws.janelas_proibidas ?? [])
    .map((j) => {
      if (!String(j).includes('-')) return null;
      const [a, b] = String(j).split('-', 2);
      const ma = parseHhmm(a);
      const mb = parseHhmm(b);
      return ma != null && mb != null ? ([ma, mb] as const) : null;
    })
    .filter((x): x is readonly [number, number] => x != null);

  const badHrRecs = recs.filter((r) => {
    if (boolLabel(r.ficha.respeitou_horarios) === 'Não') return true;
    if (r.dt && jpRanges.length) {
      const mm = r.dt.getHours() * 60 + r.dt.getMinutes();
      return jpRanges.some(([ma, mb]) => mm >= ma && mm <= mb);
    }
    return false;
  });

  const cmin = Number(ws.confluencia_min_pct ?? 0);
  const lowConf = cmin > 0
    ? recs.filter((r) => r.op.analysis?.aderencia_obrigatorios_pct != null && (r.op.analysis.aderencia_obrigatorios_pct ?? 100) < cmin)
    : [];

  const impG = recs.filter((r) => r.op.kind === 'IMPULSO');
  const corG = recs.filter((r) => r.op.kind === 'CORREU_ATRAS');
  const divG = recs.filter((r) => r.op.lado_bateu === false);

  const sumPnl = (arr: NormalizedRecord[]) => {
    const s = arr.reduce((acc, x) => acc + (x.pnl ?? 0), 0);
    return s !== 0 ? roundHalfUp(s, 2) : null;
  };

  const rulesBroken: RuleBrokenRow[] = [
    { regra: 'Perda máxima do dia', ocorrencias: vLossD, unidade: 'dia(s)', impacto: vLossN !== 0 ? roundHalfUp(vLossN, 2) : null, configurada: maxLossDay > 0 },
    { regra: 'Limite de operações/dia', ocorrencias: vOpsD, unidade: 'dia(s)', impacto: vOpsN !== 0 ? roundHalfUp(vOpsN, 2) : null, configurada: maxOpsDay > 0 },
    { regra: 'Operou após bater meta', ocorrencias: vGoalO, unidade: 'op(s)', impacto: vGoalN !== 0 ? roundHalfUp(vGoalN, 2) : null, configurada: stopOnGoal && goalDay > 0 },
    { regra: 'Operou em janela/horário proibido', ocorrencias: badHrRecs.length, unidade: 'op(s)', impacto: sumPnl(badHrRecs), configurada: jpRanges.length > 0 || badHrRecs.length > 0 },
    ...(cmin > 0
      ? [{ regra: `Confluência abaixo do mínimo (${Math.round(cmin)}%)`, ocorrencias: lowConf.length, unidade: 'op(s)', impacto: sumPnl(lowConf), configurada: true }]
      : []),
    { regra: 'Entrada sem protocolo verbal (IMPULSO)', ocorrencias: impG.length, unidade: 'op(s)', impacto: sumPnl(impG), configurada: true },
    { regra: 'Correu atrás após NA_PEDRA', ocorrencias: corG.length, unidade: 'op(s)', impacto: sumPnl(corG), configurada: true },
    { regra: 'Divergência de lado (Fala != Tela)', ocorrencias: divG.length, unidade: 'op(s)', impacto: sumPnl(divG), configurada: true },
  ];

  // Pattern miner
  const pairMap = new Map<string, NormalizedRecord[]>();
  const addPair = (k: string, r: NormalizedRecord) => {
    const arr = pairMap.get(k) ?? [];
    arr.push(r);
    pairMap.set(k, arr);
  };
  for (const r of recs) {
    const opK = r.op.operacional || 'SEM_OP';
    const kndK = r.op.kind || 'EXECUTADA';
    const h = r.dt ? r.dt.getHours() : -1;
    const hb = h >= 9 && h < 10 ? '09h-10h' : h >= 10 && h < 12 ? '10h-12h' : h >= 12 && h < 14 ? '12h-14h' : h >= 14 && h < 18 ? '14h-18h' : 'Outro';
    addPair(`${opK} · ${hb}`, r);
    addPair(`${opK} · ${kndK}`, r);
    for (const s of r.sents) addPair(`${opK} · ${s}`, r);
    for (const poi of r.ficha.ponto_interesse ?? []) addPair(`${opK} · ${poi}`, r);
  }
  const pAll = buildGroupRows(pairMap, minSample, risk1r).filter((p) => p.total >= 2);
  const pBest = pAll.filter((p) => (p.net ?? 0) > 0).slice(0, 6);
  const pWorst = pAll.filter((p) => (p.net ?? 0) < 0).sort((a, b) => (a.net ?? 0) - (b.net ?? 0)).slice(0, 6);
  const pBeh = !pBest.length && !pWorst.length ? [...pAll].sort((a, b) => b.total - a.total).slice(0, 8) : [];

  const byKindRows = buildGroupRows(buckets.get('kind')!, minSample, risk1r);
  const topTraps = Array.from(trapsCounter.entries())
    .map(([armadilha, ocorrencias]) => ({ armadilha, ocorrencias }))
    .sort((a, b) => b.ocorrencias - a.ocorrencias)
    .slice(0, 12);

  let missao = 'Continue registrando operações para identificar seu principal padrão de melhoria.';
  if (mq.gain_ruim.count > 0) {
    missao = `Alerta crítico: ${mq.gain_ruim.count} Gain(s) Ruim(ns) (${symbol} ${mq.gain_ruim.net.toFixed(2)}) — não normalize ganho fora da regra!`;
  } else {
    const bks = byKindRows.filter((g) => (g.key === 'IMPULSO' || g.key === 'CORREU_ATRAS') && g.total > 0);
    if (bks.length && bks.some((b) => (b.net ?? 0) < 0)) {
      const w = [...bks].sort((a, b) => (a.net ?? 0) - (b.net ?? 0))[0];
      missao = `Prioridade: eliminar ${w.key} (${w.total}x · ${symbol} ${(w.net ?? 0).toFixed(2)}).`;
    } else if (topTraps.length) {
      missao = `Prioridade: reduzir '${topTraps[0].armadilha}' (${topTraps[0].ocorrencias}x nas análises).`;
    } else if (bks.length) {
      const tb = [...bks].sort((a, b) => b.total - a.total)[0];
      missao = `Prioridade comportamental: zerar entradas de ${tb.key} (${tb.total}x registradas).`;
    }
  }

  const recortes: Record<string, GroupRow[]> = {};
  for (const bk of bucketKeys) {
    recortes[bk] = buildGroupRows(buckets.get(bk)!, minSample, risk1r);
  }

  // Executive Summary Cards
  const nowKey = dateKey(nowRef);
  const gHoje = allRecs.filter((r) => r.dt && dateKey(r.dt) === nowKey);
  const cardHoje = calcMini(gHoje);

  const mon = new Date(nowRef.getFullYear(), nowRef.getMonth(), nowRef.getDate() - weekdayPtIndex(nowRef));
  const fri = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 4);
  const sun = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + 6);
  const gSem = allRecs.filter((r) => r.dt && r.dt >= mon && r.dt <= new Date(sun.getFullYear(), sun.getMonth(), sun.getDate(), 23, 59, 59));
  const semDays = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex'].map((dn, idx) => {
    const dd = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + idx);
    const dk = dateKey(dd);
    const gd = gSem.filter((r) => r.dt && dateKey(r.dt) === dk);
    const gdp = gd.map((x) => x.pnl).filter((v): v is number => v != null);
    return {
      day: dn,
      count: gd.length,
      net: gdp.length ? roundHalfUp(gdp.reduce((a, b) => a + b, 0), 2) : 0,
      has_fin: gdp.length > 0,
    };
  });
  const fmtDm = (d: Date) => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
  const cardSemana = { ...calcMini(gSem), label: `${fmtDm(mon)} a ${fmtDm(fri)}`, days: semDays };

  const allFin = allRecs.filter((r) => r.pnl != null);
  const u10 = allFin.length ? allFin.slice(-10) : allRecs.slice(-10);
  const cardU10 = calcMini(u10);

  const mesesPt = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const gMes = allRecs.filter((r) => r.dt && r.dt.getFullYear() === nowRef.getFullYear() && r.dt.getMonth() === nowRef.getMonth());
  const cardMes = { ...calcMini(gMes), label: mesesPt[nowRef.getMonth()] };

  const d30 = new Date(nowRef.getFullYear(), nowRef.getMonth(), nowRef.getDate() - 29);
  const g30d = allRecs.filter((r) => r.dt && r.dt >= d30 && r.op.operacional && r.pnl != null);
  const op30Map = new Map<string, NormalizedRecord[]>();
  for (const r of g30d) {
    const k = r.op.operacional!;
    const a = op30Map.get(k) ?? [];
    a.push(r);
    op30Map.set(k, a);
  }
  let best30: ({ key: string } & MiniSummary) | null = null;
  const min30 = Math.min(3, minSample);
  for (const [k, og] of op30Map.entries()) {
    if (og.length >= min30) {
      const cm = calcMini(og);
      if (!best30 || cm.net > best30.net) best30 = { key: k, ...cm };
    }
  }

  let maxWStr = 0;
  let maxLStr = 0;
  let curW = 0;
  let curL = 0;
  for (const v of pnls) {
    if (v > 0) {
      curW++;
      curL = 0;
      maxWStr = Math.max(maxWStr, curW);
    } else if (v < 0) {
      curL++;
      curW = 0;
      maxLStr = Math.max(maxLStr, curL);
    } else {
      curW = 0;
      curL = 0;
    }
  }

  const nDays = dayGroups.size;
  const daysFin = dailyBars.filter((d) => d.com_fin > 0);
  const daysPos = daysFin.filter((d) => (d.net ?? 0) > 0).length;
  const daysPosPct = daysFin.length ? roundHalfUp((daysPos / daysFin.length) * 100, 1) : 0;
  const opsPerDay = nDays ? roundHalfUp(totalOpps / nDays, 1) : 0;

  const u20 = dailyBars.slice(-20);
  const u20FinOps = u20.reduce((a, d) => a + d.com_fin, 0);
  const u20Net = u20.reduce((a, d) => a + (d.com_fin > 0 ? d.net ?? 0 : 0), 0);
  const avgOp20 = u20FinOps ? roundHalfUp(u20Net / u20FinOps, 2) : null;

  const durs: number[] = [];
  for (const r of recs) {
    const ds = parseDateLocal(r.op.started_at);
    const de = parseDateLocal(r.op.ended_at);
    if (ds && de) {
      const sec = (de.getTime() - ds.getTime()) / 1000;
      if (sec > 0 && sec < 86400) durs.push(sec);
    }
  }
  const durMediaSeg = durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : null;

  return {
    resumo_cards: {
      hoje: cardHoje,
      semana: cardSemana,
      ultimas_10: cardU10,
      mes: cardMes,
      onde_ganha_30d: best30,
      dias_operados: nDays,
      ops_per_day: opsPerDay,
      dias_positivos_pct: daysPosPct,
      ultimos_20_pregoes: u20,
      avg_op_20_pregoes: avgOp20,
      maior_ganho: wins.length ? roundHalfUp(Math.max(...wins), 2) : 0,
      maior_perda: losses.length ? roundHalfUp(Math.min(...losses), 2) : 0,
      max_win_streak: maxWStr,
      max_loss_streak: maxLStr,
      duracao_media_seg: durMediaSeg,
    },
    facets: {
      operacionais: facetOps,
      kinds: facetKinds,
      sentimentos: facetSents,
    },
    kpis: {
      total_oportunidades: totalOpps,
      total_sem_filtro: allRecs.length,
      com_financeiro: finRecs.length,
      com_ia: nWithAi,
      executadas: kindCounts['EXECUTADA'] ?? 0,
      impulso: kindCounts['IMPULSO'] ?? 0,
      na_pedra: kindCounts['NA_PEDRA'] ?? 0,
      correu_atras: kindCounts['CORREU_ATRAS'] ?? 0,
      desistencia: kindCounts['DESISTENCIA'] ?? 0,
      protocolo_pct: totalOpps ? roundHalfUp((nProtocolo / totalOpps) * 100, 1) : null,
      divergencias_lado: nDivLado,
      net_total: netTotal,
      gross_total: grossTotal,
      costs_total: costsTotal,
      cost_pct_gross: costPctGross,
      ret_cap_pct: retCapPct,
      wins: wins.length,
      losses: losses.length,
      breakevens: bevens.length,
      win_rate: winRate,
      avg_win: avgWin,
      avg_loss: avgLoss,
      payoff,
      profit_factor: profitFactor,
      expectancy,
      expectancy_r: expectancyR,
      max_drawdown: finRecs.length ? roundHalfUp(maxDd, 2) : null,
      max_drawdown_r: finRecs.length && risk1r > 0 ? roundHalfUp(maxDdR, 2) : null,
      max_drawdown_pct: maxDdPct,
      amostra_pequena: (finRecs.length || totalOpps) < minSample,
    },
    matriz_qualidade: { ...mq, total_classificados: mqTotal, nao_classificados: naoClassificados },
    excursoes: {
      n_mep: meps.length,
      n_men: mens.length,
      avg_mep: avgOf(meps),
      avg_men: avgOf(mens),
      avg_mep_wins: avgOf(mepW),
      avg_men_wins: avgOf(menW),
      avg_mep_losses: avgOf(mepL),
      avg_men_losses: avgOf(menL),
      eficiencia_saida_pct: efList.length ? roundHalfUp(efList.reduce((a, b) => a + b, 0) / efList.length, 1) : null,
    },
    verificacao: {
      registros_no_workspace: allRecs.length,
      registros_apos_filtro: totalOpps,
      trades_com_financeiro: finRecs.length,
      soma_bruto_menos_custos: grossTotal != null && costsTotal != null ? roundHalfUp(grossTotal - costsTotal, 2) : null,
      liquido_apurado: netTotal,
      dias_operados: nDays,
    },
    missao_semana: missao,
    equity_curve: equityCurve,
    daily_bars: dailyBars,
    calendar_months: calendarMonths,
    hour_day_matrix: { hours: hourDayCells, days: DAYS_PT },
    rules_broken: rulesBroken,
    patterns: { best: pBest, worst: pWorst, behavioral: pBeh },
    motivadores: motivadoresCmp,
    top_traps: topTraps,
    recortes,
  };
}

export function localStressChecks(op: Partial<Operacional>): StressAlert[] {
  const alerts: StressAlert[] = [];
  const mots = op.motivadores ?? [];
  const obrs = mots.filter((m) => m.obrigatorio);
  const dur = Number(op.duracao_esperada_seg ?? 180);
  const ritmo = op.ritmo_voz_gestao ?? 'cirurgico';
  const nome = (op.nome ?? '').toLowerCase();

  if (obrs.length === 0) {
    alerts.push({ nivel: 'erro', msg: 'Nenhum motivador obrigatório! Sem critérios claros, qualquer clique parece válido.' });
  } else if (obrs.length > 4) {
    alerts.push({
      nivel: 'aviso',
      msg: `${obrs.length} motivadores obrigatórios é demais para checar ao vivo. Reduza para 2 ou 3 principais e mova o resto para Extra.`,
    });
  }
  if (dur <= 90 && obrs.length > 3) {
    alerts.push({
      nivel: 'aviso',
      msg: `Trade rápido (${dur}s) com ${obrs.length} obrigatórios tende a atrasar sua entrada. Simplifique para 2-3 gatilhos instantâneos.`,
    });
  }
  if (dur <= 90 && ritmo !== 'mudo') {
    alerts.push({
      nivel: 'dica',
      msg: `Para operações rápidas (${dur}s), recomenda-se ritmo "Mudo na entrada" no Modo Gestão.`,
    });
  }
  if ((nome.includes('contra') || nome.includes('revers')) && op.permite_adicao) {
    alerts.push({
      nivel: 'erro',
      msg: 'PERIGO: Operacional contra a tendência permitindo adição (médio contra) é causa clássica de dia de fúria.',
    });
  }
  if (!(op.vetos ?? []).length) {
    alerts.push({ nivel: 'aviso', msg: 'Nenhum Veto ("quando NÃO operar") cadastrado. Definir bloqueios evita overtrading.' });
  }
  if (!op.perguntas?.entrada_tecnica) {
    alerts.push({ nivel: 'dica', msg: 'Falta uma pergunta técnica de entrada para o Modo Gestão.' });
  }
  if (!alerts.length) {
    alerts.push({ nivel: 'ok', msg: 'Estrutura coerente! Motivadores enxutos, vetos definidos e ritmo alinhado à duração.' });
  }
  return alerts;
}

export function runFormulaVerification(ws: Partial<Workspace> | null | undefined) {
  const tests: Array<{ teste: string; esperado: string; obtido: string; passou: boolean }> = [];
  const check = (teste: string, expected: unknown, got: unknown, tol = 1e-6) => {
    const ok =
      typeof expected === 'number' && typeof got === 'number'
        ? Math.abs(expected - got) <= tol
        : JSON.stringify(expected) === JSON.stringify(got);
    tests.push({
      teste,
      esperado: typeof expected === 'object' ? JSON.stringify(expected) : String(expected),
      obtido: typeof got === 'object' ? JSON.stringify(got) : String(got),
      passou: ok,
    });
  };

  const pnls = [200, -100, 150, -50, -100];
  const brutos = [205, -95, 155, -45, -95];
  const custos = [5, 5, 5, 5, 5];
  const wins = pnls.filter((x) => x > 0);
  const losses = pnls.filter((x) => x < 0);
  const net = roundHalfUp(pnls.reduce((a, b) => a + b, 0), 2);
  check('Apuração líquida (Bruto - Custos)', 100, roundHalfUp(brutos.reduce((a, b) => a + b, 0) - custos.reduce((a, b) => a + b, 0), 2));
  check('Taxa de acerto (2 ganhos / 5 ops)', 40, roundHalfUp((wins.length / pnls.length) * 100, 1));
  const avgW = wins.reduce((a, b) => a + b, 0) / wins.length;
  const avgL = losses.reduce((a, b) => a + b, 0) / losses.length;
  check('Payoff (ganho médio / perda média)', 2.1, roundHalfUp(avgW / Math.abs(avgL), 2));
  check('Fator de lucro (ganhos / perdas)', 1.4, roundHalfUp(wins.reduce((a, b) => a + b, 0) / Math.abs(losses.reduce((a, b) => a + b, 0)), 2));
  check('Expectativa em R (1R = 100)', 0.2, roundHalfUp(net / pnls.length / 100, 2));

  let c = 0;
  let pk = 0;
  let mdd = 0;
  for (const v of pnls) {
    c += v;
    pk = Math.max(pk, c);
    mdd = Math.min(mdd, c - pk);
  }
  check('Drawdown máximo (pico 250 → vale 100)', -150, roundHalfUp(mdd, 2));

  const wsT: Partial<Workspace> = {
    ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
  };
  check('WDO Gain bruto +100 (2 cts → líq +95)', 95, applyCostRule('WDOF27', 2, 100, 0, null, wsT).net);
  check('WDO Loss bruto -100 (2 cts → líq -105)', -105, applyCostRule('WDOF27', 2, -100, 0, -100, wsT).net);
  check('WDO Zero bruto 0 (1 ct → líq -2.50)', -2.5, applyCostRule('WDOF27', 1, 0, 0, 0, wsT).net);
  check('Sem duplo desconto (100 - 2.50 = 97.50)', 97.5, applyCostRule('WDOF27', 1, 100, 2.5, 97.5, wsT).net);

  const rMep = enforceMepMenInvariant({ mep: 12, men: -0.32, mep_men_origem: 'OCR_TEMPO_REAL' }, 13.6, 'WDO');
  check('Gain +13.6 corrige MEP 12 → 13.6 e limpa MEN sub-tick', { mep: 13.6, men: null }, { mep: rMep.mep, men: rMep.men });
  const rMen = enforceMepMenInvariant({ mep: 0.08, men: -0.32, mep_men_origem: 'OCR_TEMPO_REAL' }, -1.5, 'WDO');
  check('Loss -1.5 corrige MEN -0.32 → -1.5 e limpa MEP sub-tick', { mep: null, men: -1.5 }, { mep: rMen.mep, men: rMen.men });

  const badOcos = (ws?.ocos ?? [])
    .filter((o) => (o.pernas ?? []).reduce((a, p) => a + Number(p.pct || 0), 0) > 100.001)
    .map((o) => o.nome);
  check('Ordens OCO do workspace (soma % <= 100%)', [], badOcos);

  const passou = tests.filter((t) => t.passou).length;
  return { total: tests.length, passou, falhou: tests.length - passou, ok: passou === tests.length, detalhes: tests };
}
