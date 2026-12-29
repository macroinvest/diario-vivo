import { useMemo, useState } from 'react';
import { SlidersHorizontal, Sparkles } from 'lucide-react';
import type { Operation, Workspace } from '../types/diario.ts';
import { computeStats, DAYS_PT, type AnalyticsFilters, type GroupRow } from '../utils/analyticsEngine.ts';
import { formatDuration, formatMoney, formatMoneyPlain } from '../utils/tradingMath.ts';

type SubTab = 'resumo' | 'curva' | 'padroes' | 'pordia' | 'disciplina' | 'fatores' | 'recortes';
type TriState = 0 | 1 | -1; // 0 ignore, 1 require, -1 exclude

function LineChartSvg({
  values,
  stroke,
  fill,
  height = 180,
  zeroLine = true,
}: {
  values: number[];
  stroke: string;
  fill: string;
  height?: number;
  zeroLine?: boolean;
}) {
  if (!values.length) {
    return <div className="flex items-center justify-center text-xs text-slate-500" style={{ height }}>Sem dados financeiros</div>;
  }
  const w = 640;
  const pad = 12;
  const all = zeroLine ? [...values, 0] : values;
  const minV = Math.min(...all);
  const maxV = Math.max(...all);
  const span = maxV - minV || 1;
  const xAt = (i: number) => (values.length === 1 ? w / 2 : pad + (i / (values.length - 1)) * (w - pad * 2));
  const yAt = (v: number) => pad + ((maxV - v) / span) * (height - pad * 2);

  const pts = values.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
  const y0 = yAt(0);
  const area = `${xAt(0).toFixed(1)},${y0.toFixed(1)} ${pts} ${xAt(values.length - 1).toFixed(1)},${y0.toFixed(1)}`;

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full h-full overflow-visible">
      {zeroLine && (
        <line x1={pad} y1={y0} x2={w - pad} y2={y0} stroke="currentColor" className="text-slate-300 dark:text-slate-700" strokeDasharray="3 3" strokeWidth="1" />
      )}
      <polygon points={area} fill={fill} />
      <polyline points={pts} fill="none" stroke={stroke} strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />
      {values.map((v, i) => (
        <circle key={i} cx={xAt(i)} cy={yAt(v)} r={values.length <= 25 ? 2.8 : 0} fill={stroke} />
      ))}
    </svg>
  );
}

function BarsChartSvg({
  items,
  height = 140,
}: {
  items: Array<{ label: string; value: number }>;
  height?: number;
}) {
  if (!items.length) {
    return <div className="flex items-center justify-center text-xs text-slate-500" style={{ height }}>Sem pregões registrados</div>;
  }
  const w = 640;
  const pad = 16;
  const maxAbs = Math.max(...items.map((x) => Math.abs(x.value)), 1);
  const bw = Math.max(6, Math.min(28, (w - pad * 2) / items.length - 6));
  const step = (w - pad * 2) / items.length;
  const midY = height / 2;

  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full h-full">
      <line x1={pad} y1={midY} x2={w - pad} y2={midY} stroke="currentColor" className="text-slate-300 dark:text-slate-700" strokeWidth="1" />
      {items.map((it, i) => {
        const barH = Math.max(2, (Math.abs(it.value) / maxAbs) * (midY - 18));
        const x = pad + i * step + (step - bw) / 2;
        const y = it.value >= 0 ? midY - barH : midY;
        const color = it.value >= 0 ? '#10B981' : '#F43F5E';
        return (
          <g key={`${it.label}_${i}`}>
            <rect x={x} y={y} width={bw} height={barH} rx={3} fill={color} fillOpacity={0.85} />
            {items.length <= 16 && (
              <text x={x + bw / 2} y={height - 3} textAnchor="middle" fontSize="9" className="fill-slate-400">
                {it.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function GroupTable({ rows, symbol }: { rows: GroupRow[]; symbol: string }) {
  if (!rows.length) return <div className="text-xs text-slate-500 py-4 text-center">Sem registros neste recorte.</div>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800 text-left">
          <tr>
            <th className="py-2 pr-3 font-semibold">Grupo</th>
            <th className="py-2 px-2 text-right font-semibold">Ops</th>
            <th className="py-2 px-2 text-right font-semibold">Acerto</th>
            <th className="py-2 px-2 text-right font-semibold">Payoff</th>
            <th className="py-2 pl-2 text-right font-semibold">Líquido</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
          {rows.map((r) => (
            <tr key={r.key} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
              <td className="py-2 pr-3 font-medium">
                <span>{r.key}</span>
                {r.amostra_pequena && <span className="ml-1.5 text-[10px] text-amber-500" title="Amostra pequena">*</span>}
              </td>
              <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-500">{r.total}</td>
              <td className="py-2 px-2 text-right font-mono tabular-nums">{r.win_rate != null ? `${r.win_rate}%` : '—'}</td>
              <td className="py-2 px-2 text-right font-mono tabular-nums">{r.payoff != null ? r.payoff.toFixed(2) : '—'}</td>
              <td
                className={`py-2 pl-2 text-right font-mono tabular-nums font-semibold ${
                  (r.net ?? 0) > 0 ? 'text-emerald-600 dark:text-emerald-400' : (r.net ?? 0) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'
                }`}
              >
                {formatMoney(r.net, symbol)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const RECORTE_LABELS: Record<string, string> = {
  operacional: 'Por Operacional',
  kind: 'Por Tipo / Comportamento',
  emocional_palavra: 'Por Emocional (1 palavra)',
  sentimento: 'Por Sentimento',
  emocional: 'Por Estado Emocional',
  ativo: 'Por Ativo',
  lado: 'Por Lado (Compra/Venda)',
  modo: 'Por Modo do Copiloto',
  dia_semana: 'Por Dia da Semana',
  tipo_mercado: 'Por Tipo de Mercado',
  saldo_agressao: 'Por Saldo de Agressão',
  ponto_interesse: 'Por Ponto de Interesse (POI)',
  motivador_entrada: 'Motivador da Entrada',
  defesa_book: 'Por Defesa no Book',
  absorcao_clara: 'Por Absorção Clara',
  stop_atras_de: 'Stop Atrás de',
  alvo_em: 'Onde estava o Alvo',
  saida_por: 'Saída por',
  parcial: 'Fez Parcial?',
  alvo: 'Buscou Alvo?',
  respeitou_horarios: 'Respeitou Horários?',
  alinhamento_interno: 'Alinhamento Interno',
  alinhamento_externo: 'Alinhamento Externo',
  como_saiu: 'Como Saiu',
  nota_execucao: 'Nota de Execução',
  leitura_fluxo: 'Leitura de Fluxo',
};

export function AnalyticsView({
  workspace,
  operations,
  onSeedDemo,
  seedingDemo,
}: {
  workspace: Workspace;
  operations: Operation[];
  onSeedDemo: () => Promise<void>;
  seedingDemo: boolean;
}) {
  const [subTab, setSubTab] = useState<SubTab>('resumo');
  const [period, setPeriod] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [side, setSide] = useState('all');
  const [hourFrom, setHourFrom] = useState('');
  const [hourTo, setHourTo] = useState('');
  const [minSample, setMinSample] = useState(workspace.min_sample ?? 10);
  const [curveUnit, setCurveUnit] = useState<'money' | 'r'>('money');
  const [triOpen, setTriOpen] = useState(false);
  const [triOps, setTriOps] = useState<Record<string, TriState>>({});
  const [triKinds, setTriKinds] = useState<Record<string, TriState>>({});
  const [triSents, setTriSents] = useState<Record<string, TriState>>({});
  const [selectedYm, setSelectedYm] = useState<string>('');

  const filters: AnalyticsFilters = useMemo(
    () => ({
      period,
      dateFrom,
      dateTo,
      side,
      hourFrom,
      hourTo,
      minSample,
      reqOps: Object.keys(triOps).filter((k) => triOps[k] === 1),
      excOps: Object.keys(triOps).filter((k) => triOps[k] === -1),
      reqKinds: Object.keys(triKinds).filter((k) => triKinds[k] === 1),
      excKinds: Object.keys(triKinds).filter((k) => triKinds[k] === -1),
      reqSents: Object.keys(triSents).filter((k) => triSents[k] === 1),
      excSents: Object.keys(triSents).filter((k) => triSents[k] === -1),
    }),
    [period, dateFrom, dateTo, side, hourFrom, hourTo, minSample, triOps, triKinds, triSents]
  );

  const stats = useMemo(() => computeStats(workspace, operations, filters), [workspace, operations, filters]);
  const sym = workspace.currency_symbol || 'R$';

  const cycleTri = (
    setter: React.Dispatch<React.SetStateAction<Record<string, TriState>>>,
    key: string
  ) => {
    setter((prev) => {
      const cur: TriState = prev[key] ?? 0;
      const next: TriState = cur === 0 ? 1 : cur === 1 ? -1 : 0;
      return { ...prev, [key]: next };
    });
  };

  const clearFilters = () => {
    setPeriod('all');
    setDateFrom('');
    setDateTo('');
    setSide('all');
    setHourFrom('');
    setHourTo('');
    setTriOps({});
    setTriKinds({});
    setTriSents({});
  };

  const activeCal =
    stats.calendar_months.find((m) => m.ym === selectedYm) ?? stats.calendar_months[0] ?? null;

  if (operations.length === 0) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-12 text-center space-y-4">
        <div className="text-lg font-bold">Ainda não há operações neste workspace</div>
        <p className="text-sm text-slate-500 max-w-md mx-auto">
          Registre sua primeira operação no Cockpit Ao Vivo, importe um print/CSV do Profit ou carregue 10 operações de exemplo para testar o painel completo agora.
        </p>
        <button
          type="button"
          onClick={() => void onSeedDemo()}
          disabled={seedingDemo}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-5 py-2.5 text-sm font-bold hover:opacity-90 disabled:opacity-50"
        >
          <Sparkles className="w-4 h-4" />
          {seedingDemo ? 'Carregando...' : 'Carregar 10 exemplos para teste'}
        </button>
      </div>
    );
  }

  const wrPct = stats.kpis.win_rate ?? 0;
  const donutDash = `${(wrPct / 100) * 188.5} 188.5`;
  const eqValues = stats.equity_curve.map((p) => (curveUnit === 'r' ? p.equity_r : p.equity));
  const ddValues = stats.equity_curve.map((p) => (curveUnit === 'r' ? p.dd_r : p.dd));

  const subTabs: Array<{ id: SubTab; label: string }> = [
    { id: 'resumo', label: 'Resumo' },
    { id: 'curva', label: 'Curva & Drawdown' },
    { id: 'padroes', label: 'Padrões' },
    { id: 'pordia', label: 'Por dia' },
    { id: 'disciplina', label: 'Disciplina & Regras' },
    { id: 'fatores', label: 'Fatores' },
    { id: 'recortes', label: 'Recortes' },
  ];

  return (
    <div className="space-y-4">
      {/* Mission banner */}
      <div className="rounded-xl border border-sky-500/30 bg-sky-500/8 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-sky-600 dark:text-sky-400">
            Missão Única da Semana
          </div>
          <div className="text-sm font-semibold mt-0.5">{stats.missao_semana}</div>
        </div>
        <div className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
          {stats.kpis.total_oportunidades} / {stats.kpis.total_sem_filtro} ops
        </div>
      </div>

      {/* Filters strip */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
            >
              <option value="all">Todo o período</option>
              <option value="7d">Últimos 7 dias</option>
              <option value="30d">Últimos 30 dias</option>
              <option value="60d">Últimos 60 dias</option>
              <option value="90d">Últimos 90 dias</option>
              <option value="month">Este mês</option>
              <option value="year">Este ano</option>
              <option value="custom">Personalizado</option>
            </select>
            {period === 'custom' && (
              <>
                <input type="date" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1" />
                <input type="date" value={dateTo} onChange={(e) => setDateTo(e.target.value)} className="rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1" />
              </>
            )}
            <select
              value={side}
              onChange={(e) => setSide(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5"
            >
              <option value="all">Compra e venda</option>
              <option value="COMPRA">Só compras</option>
              <option value="VENDA">Só vendas</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-slate-500">
              Hora
              <input type="time" value={hourFrom} onChange={(e) => setHourFrom(e.target.value)} className="rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 text-slate-900 dark:text-slate-100" />
              a
              <input type="time" value={hourTo} onChange={(e) => setHourTo(e.target.value)} className="rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 text-slate-900 dark:text-slate-100" />
            </label>
            <label className="inline-flex items-center gap-1.5 text-slate-500">
              Mín.
              <input type="number" min={1} max={200} value={minSample} onChange={(e) => setMinSample(Math.max(1, Number(e.target.value) || 1))} className="w-14 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono tabular-nums text-slate-900 dark:text-slate-100" />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setTriOpen((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Filtros Tri-State
            </button>
            <button type="button" onClick={clearFilters} className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white px-2 py-1">
              Limpar
            </button>
          </div>
        </div>

        {triOpen && (
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5 text-xs">
            {[
              { label: 'Operacional', items: stats.facets.operacionais, state: triOps, setter: setTriOps },
              { label: 'Tipo', items: stats.facets.kinds, state: triKinds, setter: setTriKinds },
              { label: 'Sentimento', items: stats.facets.sentimentos, state: triSents, setter: setTriSents },
            ]
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <div key={g.label} className="flex flex-wrap items-center gap-2">
                  <span className="w-24 text-slate-500 font-semibold">{g.label}</span>
                  {g.items.map((item) => {
                    const st = g.state[item] ?? 0;
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => cycleTri(g.setter, item)}
                        className={`rounded-md border px-2 py-1 font-medium transition ${
                          st === 1
                            ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : st === -1
                              ? 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300 line-through'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        {st === 1 ? '✓ ' : st === -1 ? '✗ ' : ''}
                        {item}
                      </button>
                    );
                  })}
                </div>
              ))}
            <div className="text-[11px] text-slate-500">1 clique exige · 2 cliques exclui · 3 cliques ignora.</div>
          </div>
        )}
      </div>

      {/* Subtabs */}
      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800 pb-2">
        {subTabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setSubTab(t.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
              subTab === t.id
                ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* SUBTAB: RESUMO */}
      {subTab === 'resumo' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {[
              { label: 'Hoje', card: stats.resumo_cards.hoje, sub: `${stats.resumo_cards.hoje.total} op(s)` },
              { label: `Semana (${stats.resumo_cards.semana.label})`, card: stats.resumo_cards.semana, sub: `${stats.resumo_cards.semana.wins}W · ${stats.resumo_cards.semana.losses}L` },
              { label: 'Últimas 10', card: stats.resumo_cards.ultimas_10, sub: stats.resumo_cards.ultimas_10.win_rate != null ? `Acerto ${stats.resumo_cards.ultimas_10.win_rate}%` : '—' },
              { label: `Mês (${stats.resumo_cards.mes.label})`, card: stats.resumo_cards.mes, sub: `${stats.resumo_cards.mes.total} op(s)` },
            ].map((item) => (
              <div key={item.label} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4">
                <div className="text-[11px] font-semibold text-slate-500">{item.label}</div>
                <div
                  className={`mt-1 text-lg font-bold font-mono tabular-nums ${
                    item.card.has_fin
                      ? item.card.net > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : item.card.net < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : ''
                      : 'text-slate-400'
                  }`}
                >
                  {item.card.has_fin ? formatMoney(item.card.net, sym) : '—'}
                </div>
                <div className="text-[11px] text-slate-500 mt-1 tabular-nums">{item.sub}</div>
              </div>
            ))}

            <div className="col-span-2 lg:col-span-1 rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-4">
              <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">Onde você ganha (30d)</div>
              {stats.resumo_cards.onde_ganha_30d ? (
                <>
                  <div className="mt-1 text-base font-bold truncate">{stats.resumo_cards.onde_ganha_30d.key}</div>
                  <div className="text-xs font-mono tabular-nums text-emerald-700 dark:text-emerald-300 mt-1">
                    {formatMoney(stats.resumo_cards.onde_ganha_30d.net, sym)} · {stats.resumo_cards.onde_ganha_30d.win_rate}%
                  </div>
                </>
              ) : (
                <div className="text-xs text-slate-500 mt-2">Acumule 3+ ops com financeiro</div>
              )}
            </div>
          </div>

          <div className="grid lg:grid-cols-12 gap-4">
            <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Resultado dos últimos 20 pregões</h3>
                <span className="text-xs text-slate-500 font-mono tabular-nums">
                  {stats.resumo_cards.dias_operados} dia(s) · {stats.resumo_cards.dias_positivos_pct}% pos. · {stats.resumo_cards.ops_per_day} ops/dia
                </span>
              </div>
              <div className="h-36">
                <BarsChartSvg items={stats.resumo_cards.ultimos_20_pregoes.map((d) => ({ label: d.label, value: d.net ?? 0 }))} height={144} />
              </div>
            </div>

            <div className="lg:col-span-4 grid grid-cols-2 lg:grid-cols-1 gap-3">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 flex items-center justify-between">
                <div>
                  <div className="text-xs text-slate-500">Taxa de Acerto</div>
                  <div className="text-xl font-bold font-mono tabular-nums mt-0.5">{stats.kpis.win_rate != null ? `${stats.kpis.win_rate}%` : '—'}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">{stats.kpis.wins}W · {stats.kpis.losses}L · {stats.kpis.breakevens}BE</div>
                </div>
                <svg viewBox="0 0 80 80" className="w-16 h-16 -rotate-90 shrink-0">
                  <circle cx="40" cy="40" r="30" fill="none" stroke="currentColor" strokeWidth="8" className="text-slate-200 dark:text-slate-800" />
                  <circle cx="40" cy="40" r="30" fill="none" stroke="#10B981" strokeWidth="8" strokeDasharray={donutDash} strokeLinecap="round" />
                </svg>
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 grid grid-cols-2 gap-3">
                <div>
                  <div className="text-[11px] text-slate-500">Payoff</div>
                  <div className="text-lg font-bold font-mono tabular-nums">{stats.kpis.payoff != null ? stats.kpis.payoff.toFixed(2) : '—'}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Fator Lucro</div>
                  <div className="text-lg font-bold font-mono tabular-nums">{stats.kpis.profit_factor != null ? stats.kpis.profit_factor.toFixed(2) : '—'}</div>
                </div>
              </div>
            </div>
          </div>

          <div className="grid lg:grid-cols-12 gap-4">
            <div className="lg:col-span-8 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Curva de Capital & Drawdown</h3>
                <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setCurveUnit('money')}
                    className={`px-2 py-0.5 rounded font-semibold ${curveUnit === 'money' ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500'}`}
                  >
                    Moeda
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurveUnit('r')}
                    className={`px-2 py-0.5 rounded font-semibold ${curveUnit === 'r' ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500'}`}
                  >
                    R
                  </button>
                </div>
              </div>
              <div className="h-44">
                <LineChartSvg values={eqValues} stroke="#10B981" fill="rgba(16,185,129,0.12)" height={176} />
              </div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Drawdown</div>
              <div className="h-16">
                <LineChartSvg values={ddValues} stroke="#F43F5E" fill="rgba(244,63,94,0.12)" height={64} />
              </div>
            </div>

            <div className="lg:col-span-4 grid grid-cols-2 gap-3 content-start">
              {[
                { l: 'Líquido Total', v: formatMoney(stats.kpis.net_total, sym), cls: (stats.kpis.net_total ?? 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400' },
                { l: 'Drawdown Máx.', v: curveUnit === 'r' && stats.kpis.max_drawdown_r != null ? `${stats.kpis.max_drawdown_r}R` : formatMoney(stats.kpis.max_drawdown, sym), cls: 'text-rose-600 dark:text-rose-400' },
                { l: 'Custos Totais', v: formatMoneyPlain(stats.kpis.costs_total, sym), cls: 'text-amber-600 dark:text-amber-400' },
                { l: 'Expectativa / Op', v: curveUnit === 'r' && stats.kpis.expectancy_r != null ? `${stats.kpis.expectancy_r}R` : formatMoney(stats.kpis.expectancy, sym), cls: '' },
                { l: 'Maior Gain', v: formatMoney(stats.resumo_cards.maior_ganho, sym), cls: 'text-emerald-600 dark:text-emerald-400' },
                { l: 'Maior Loss', v: formatMoney(stats.resumo_cards.maior_perda, sym), cls: 'text-rose-600 dark:text-rose-400' },
                { l: 'Seq. Ganhos / Perdas', v: `${stats.resumo_cards.max_win_streak} / ${stats.resumo_cards.max_loss_streak}`, cls: '' },
                { l: 'Duração Média', v: formatDuration(stats.resumo_cards.duracao_media_seg), cls: '' },
              ].map((m) => (
                <div key={m.l} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-3.5">
                  <div className="text-[11px] text-slate-500">{m.l}</div>
                  <div className={`text-sm font-bold font-mono tabular-nums mt-1 ${m.cls}`}>{m.v}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            {/* Matriz 2x2 */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Matriz 2x2: Boa Operação × Resultado</h3>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                {[
                  { key: 'gain_bom', title: 'Gain Bom', desc: 'No plano + lucro', cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' },
                  { key: 'gain_ruim', title: 'Gain Ruim', desc: 'Sorte / fora da regra', cls: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300' },
                  { key: 'loss_bom', title: 'Loss Bom', desc: 'Stop aceito no plano', cls: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300' },
                  { key: 'loss_ruim', title: 'Loss Ruim', desc: 'Fora do plano + perda', cls: 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300' },
                ].map((q) => {
                  const slot = stats.matriz_qualidade[q.key as 'gain_bom' | 'gain_ruim' | 'loss_bom' | 'loss_ruim'];
                  return (
                    <div key={q.key} className={`rounded-lg border p-3 ${q.cls}`}>
                      <div className="font-bold flex items-center justify-between">
                        <span>{q.title}</span>
                        <span className="font-mono tabular-nums">{slot.count} ({slot.pct}%)</span>
                      </div>
                      <div className="text-[11px] opacity-80 mt-0.5">{q.desc}</div>
                      <div className="font-mono tabular-nums font-semibold mt-1.5">{formatMoney(slot.net, sym)}</div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* MEP / MEN */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">MEP / MEN (Excursão Máxima em pontos)</h3>
              <div className="grid grid-cols-3 gap-3 text-xs">
                {[
                  { l: 'MEP Médio', v: stats.excursoes.avg_mep != null ? `+${stats.excursoes.avg_mep}` : '—', cls: 'text-emerald-600 dark:text-emerald-400' },
                  { l: 'MEN Médio', v: stats.excursoes.avg_men != null ? `${stats.excursoes.avg_men}` : '—', cls: 'text-rose-600 dark:text-rose-400' },
                  { l: 'Eficiência Saída', v: stats.excursoes.eficiencia_saida_pct != null ? `${stats.excursoes.eficiencia_saida_pct}%` : '—', cls: 'text-sky-600 dark:text-sky-400' },
                  { l: 'MEP (Gains)', v: stats.excursoes.avg_mep_wins != null ? `+${stats.excursoes.avg_mep_wins}` : '—', cls: '' },
                  { l: 'MEN (Gains)', v: stats.excursoes.avg_men_wins != null ? `${stats.excursoes.avg_men_wins}` : '—', cls: '' },
                  { l: 'MEN (Losses)', v: stats.excursoes.avg_men_losses != null ? `${stats.excursoes.avg_men_losses}` : '—', cls: '' },
                ].map((c) => (
                  <div key={c.l} className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="text-[11px] text-slate-500">{c.l}</div>
                    <div className={`text-sm font-bold font-mono tabular-nums mt-1 ${c.cls}`}>{c.v}</div>
                  </div>
                ))}
              </div>
              <div className="text-[11px] text-slate-500 border-t border-slate-200 dark:border-slate-800 pt-2.5 flex justify-between font-mono tabular-nums">
                <span>Bruto - Custos = {formatMoney(stats.verificacao.soma_bruto_menos_custos, sym)}</span>
                <span>Líquido = {formatMoney(stats.verificacao.liquido_apurado, sym)}</span>
              </div>
            </div>
          </div>

          {(() => {
            const voiceOps = operations
              .map((op) => {
                const traderLines = (op.live_transcript ?? []).filter((t) => t.role === 'trader' && t.text.trim());
                return { op, traderLines };
              })
              .filter((x) => x.traderLines.length > 0)
              .slice(0, 6);
            if (voiceOps.length === 0) return null;
            return (
              <div
                data-testid="analytics-voice-reports-card"
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Falas Captadas em Operação (Alimentando Relatórios &amp; Ficha IA)
                  </h3>
                  <span className="text-[11px] font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                    {voiceOps.length} operação(ões) narrada(s)
                  </span>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800/70 text-xs">
                  {voiceOps.map(({ op, traderLines }) => (
                    <div key={op.id} className="py-2 flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3">
                      <div className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                        {op.started_at.slice(0, 16).replace('T', ' ')} ·{' '}
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {op.corretora?.ativo_base || op.corretora?.ativo || '—'}
                        </span>
                        {op.ficha?.emocional_palavra ? ` · ${op.ficha.emocional_palavra}` : ''}
                      </div>
                      <p className="text-slate-700 dark:text-slate-300 line-clamp-2">
                        “{traderLines.map((l) => l.text.trim()).join(' · ')}”
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* SUBTAB: CURVA */}
      {subTab === 'curva' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Curva de Capital Detalhada</h3>
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 text-xs">
                <button type="button" onClick={() => setCurveUnit('money')} className={`px-2.5 py-1 rounded font-semibold ${curveUnit === 'money' ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500'}`}>Moeda ({sym})</button>
                <button type="button" onClick={() => setCurveUnit('r')} className={`px-2.5 py-1 rounded font-semibold ${curveUnit === 'r' ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900' : 'text-slate-500'}`}>R-múltiplos</button>
              </div>
            </div>
            <div className="h-64">
              <LineChartSvg values={eqValues} stroke="#10B981" fill="rgba(16,185,129,0.14)" height={256} />
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Drawdown Submerso</h3>
              <span className="text-xs font-mono tabular-nums text-rose-500">
                Máx.: {curveUnit === 'r' && stats.kpis.max_drawdown_r != null ? `${stats.kpis.max_drawdown_r}R` : formatMoney(stats.kpis.max_drawdown, sym)}
              </span>
            </div>
            <div className="h-36">
              <LineChartSvg values={ddValues} stroke="#F43F5E" fill="rgba(244,63,94,0.16)" height={144} />
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB: PADROES */}
      {subTab === 'padroes' && (
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4">
            <h3 className="text-sm font-bold text-emerald-600 dark:text-emerald-400 mb-3">Melhores Combinações</h3>
            <GroupTable rows={stats.patterns.best} symbol={sym} />
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4">
            <h3 className="text-sm font-bold text-rose-600 dark:text-rose-400 mb-3">Piores Combinações (Onde Vazou)</h3>
            <GroupTable rows={stats.patterns.worst} symbol={sym} />
          </div>
        </div>
      )}

      {/* SUBTAB: POR DIA */}
      {subTab === 'pordia' && (
        <div className="space-y-4">
          <div className="grid lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">Calendário do Resultado</h3>
                <select
                  value={activeCal?.ym ?? ''}
                  onChange={(e) => setSelectedYm(e.target.value)}
                  className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-xs"
                >
                  {stats.calendar_months.map((m) => (
                    <option key={m.ym} value={m.ym}>{m.ym}</option>
                  ))}
                </select>
              </div>
              {activeCal ? (
                <div className="grid grid-cols-7 gap-1.5 text-center text-[11px]">
                  {DAYS_PT.map((d) => (
                    <div key={d} className="text-slate-500 font-semibold pb-1">{d}</div>
                  ))}
                  {Array.from({ length: activeCal.first_weekday }).map((_, i) => (
                    <div key={`pad_${i}`} />
                  ))}
                  {Array.from({ length: activeCal.num_days }).map((_, idx) => {
                    const day = idx + 1;
                    const info = activeCal.days[day];
                    const cls = !info
                      ? 'bg-slate-100/60 dark:bg-slate-900/40 text-slate-400'
                      : (info.net ?? 0) > 0
                        ? 'bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 border border-emerald-500/30'
                        : (info.net ?? 0) < 0
                          ? 'bg-rose-500/20 text-rose-800 dark:text-rose-200 border border-rose-500/30'
                          : 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
                    return (
                      <div key={day} className={`rounded-md p-1.5 min-h-[44px] flex flex-col justify-between ${cls}`}>
                        <span className="font-mono text-[10px] opacity-80">{day}</span>
                        {info && (
                          <span className="font-mono text-[9.5px] font-bold tabular-nums leading-none">
                            {info.has_fin && info.net != null ? Math.round(info.net) : `${info.total}x`}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs text-slate-500 py-8 text-center">Sem dados de calendário.</div>
              )}
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <h3 className="text-sm font-bold">Resultado por Dia</h3>
              <div className="h-56">
                <BarsChartSvg items={stats.daily_bars.map((d) => ({ label: d.label, value: d.net ?? 0 }))} height={224} />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3 overflow-x-auto">
            <h3 className="text-sm font-bold">Matriz Hora × Dia da Semana</h3>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-500">
                  <th className="py-1.5 px-2 text-left">Hora</th>
                  {stats.hour_day_matrix.days.map((d) => (
                    <th key={d} className="py-1.5 px-2 text-center">{d}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {stats.hour_day_matrix.hours.map((row) => (
                  <tr key={row.hour}>
                    <td className="py-1.5 px-2 font-mono text-slate-500">{row.hour}</td>
                    {stats.hour_day_matrix.days.map((d) => {
                      const cell = row.days[d];
                      if (!cell) return <td key={d} className="py-1.5 px-2 text-center text-slate-300 dark:text-slate-700">·</td>;
                      const pos = (cell.net ?? 0) > 0;
                      const neg = (cell.net ?? 0) < 0;
                      return (
                        <td
                          key={d}
                          className={`py-1.5 px-2 text-center font-mono tabular-nums rounded ${
                            pos ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold' : neg ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 font-semibold' : 'text-slate-500'
                          }`}
                        >
                          {cell.net != null ? formatMoney(cell.net, sym) : `${cell.count}x`}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBTAB: DISCIPLINA */}
      {subTab === 'disciplina' && (
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
            <h3 className="text-sm font-bold">Regras Quebradas</h3>
            <table className="w-full text-xs">
              <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800 text-left">
                <tr>
                  <th className="py-2 pr-2">Regra</th>
                  <th className="py-2 px-2 text-right">Ocorrências</th>
                  <th className="py-2 pl-2 text-right">Impacto</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {stats.rules_broken.map((rb) => (
                  <tr key={rb.regra}>
                    <td className="py-2 pr-2">{rb.regra}</td>
                    <td className={`py-2 px-2 text-right font-mono tabular-nums ${rb.ocorrencias > 0 ? 'text-rose-600 dark:text-rose-400 font-bold' : 'text-slate-500'}`}>
                      {rb.ocorrencias} {rb.unidade}
                    </td>
                    <td className="py-2 pl-2 text-right font-mono tabular-nums">{rb.impacto != null ? formatMoney(rb.impacto, sym) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4">
              <h3 className="text-sm font-bold mb-2">Execução contra o Plano</h3>
              <GroupTable rows={stats.recortes.kind ?? []} symbol={sym} />
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4">
              <h3 className="text-sm font-bold mb-2">Top Armadilhas Detectadas pela IA</h3>
              {stats.top_traps.length === 0 ? (
                <div className="text-xs text-slate-500 py-3">Nenhuma armadilha registrada ainda.</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {stats.top_traps.map((t) => (
                    <div key={t.armadilha} className="flex items-center justify-between py-1 border-b border-slate-100 dark:border-slate-800/60">
                      <span className="font-mono">{t.armadilha}</span>
                      <span className="font-mono font-bold text-amber-600 dark:text-amber-400 tabular-nums">{t.ocorrencias}x</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB: FATORES */}
      {subTab === 'fatores' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
          <h3 className="text-sm font-bold">Motivadores: Com (Atendido) vs Sem (Faltou)</h3>
          {stats.motivadores.length === 0 ? (
            <div className="text-xs text-slate-500 py-6 text-center">Rode análises de IA ou registre motivadores para comparar o impacto médio.</div>
          ) : (
            <table className="w-full text-xs">
              <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800 text-left">
                <tr>
                  <th className="py-2 pr-3">Motivador</th>
                  <th className="py-2 px-2 text-right">Atendido (n · méd)</th>
                  <th className="py-2 px-2 text-right">Faltou (n · méd)</th>
                  <th className="py-2 pl-2 text-right">Delta médio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
                {stats.motivadores.map((m) => (
                  <tr key={m.motivador}>
                    <td className="py-2 pr-3 font-medium">{m.motivador}</td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                      {m.atendido_n}x · {formatMoney(m.atendido_avg, sym)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono tabular-nums text-rose-600 dark:text-rose-400">
                      {m.faltou_n}x · {formatMoney(m.faltou_avg, sym)}
                    </td>
                    <td className={`py-2 pl-2 text-right font-mono tabular-nums font-bold ${(m.delta_avg ?? 0) >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {formatMoney(m.delta_avg, sym)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* SUBTAB: RECORTES */}
      {subTab === 'recortes' && (
        <div className="grid lg:grid-cols-2 gap-4">
          {Object.entries(RECORTE_LABELS)
            .filter(([key]) => (stats.recortes[key] ?? []).length > 0)
            .map(([key, label]) => (
              <div key={key} className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2">
                <h3 className="text-sm font-bold">{label}</h3>
                <GroupTable rows={stats.recortes[key]} symbol={sym} />
              </div>
            ))}
        </div>
      )}
    </div>
  );
}
