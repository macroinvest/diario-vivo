import { useMemo, useState } from 'react';
import { ClipboardPaste, Pencil, PlayCircle, Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import type { Operation, Workspace } from '../types/diario.ts';
import { formatDuration, formatMoney } from '../utils/tradingMath.ts';
import { formatAuditSourceBadge } from '../utils/profitAudit.ts';

type QuickFilter = 'ALL' | 'GANHOS' | 'PERDAS' | 'SEM_OP' | 'SO_CORRETORA' | 'FORA_PLANO' | 'FORA_REGRAS' | 'NA_PEDRA';

const QUICK_CHIPS: Array<{ id: QuickFilter; label: string }> = [
  { id: 'ALL', label: 'Todas' },
  { id: 'GANHOS', label: 'Ganhos' },
  { id: 'PERDAS', label: 'Perdas' },
  { id: 'SEM_OP', label: 'Sem operacional' },
  { id: 'SO_CORRETORA', label: 'Só corretora' },
  { id: 'FORA_PLANO', label: 'Fora do plano' },
  { id: 'FORA_REGRAS', label: 'Fora das regras' },
  { id: 'NA_PEDRA', label: 'Na pedra' },
];

export function OperationsView({
  workspace,
  operations,
  onOpenManual,
  onOpenProfitPaste,
  onEdit,
  onDelete,
  onOpenReplay,
  onAnalyzeWithAi,
  analyzingId,
  onSeedDemo,
  seedingDemo,
  onClearDemo,
  clearingDemo = false,
}: {
  workspace: Workspace;
  operations: Operation[];
  onOpenManual: () => void;
  onOpenProfitPaste?: () => void;
  onEdit: (op: Operation) => void;
  onDelete: (opId: string) => Promise<void>;
  onOpenReplay: (opId: string) => void;
  onAnalyzeWithAi: (op: Operation) => Promise<void>;
  analyzingId: string | null;
  onSeedDemo: () => Promise<void>;
  seedingDemo: boolean;
  onClearDemo?: () => Promise<void>;
  clearingDemo?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState('all');
  const [qf, setQf] = useState<QuickFilter>('ALL');
  const [limitCount, setLimitCount] = useState(30);
  const sym = workspace.currency_symbol || 'R$';
  const demoCount = useMemo(() => operations.filter((o) => o.origem === 'DEMO').length, [operations]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    return operations.filter((op) => {
      if (period !== 'all') {
        const ts = Date.parse(op.started_at);
        if (Number.isFinite(ts)) {
          const days = (now - ts) / 86400000;
          if (period === '7d' && days > 7) return false;
          if (period === '30d' && days > 30) return false;
          if (period === '90d' && days > 90) return false;
        }
      }
      const net = op.corretora?.res_liquido;
      if (qf === 'GANHOS' && !(net != null && net > 0)) return false;
      if (qf === 'PERDAS' && !(net != null && net < 0)) return false;
      if (qf === 'SEM_OP' && op.operacional) return false;
      if (qf === 'SO_CORRETORA' && op.origem !== 'CSV_IMPORT' && op.origem !== 'PRINT_OCR') return false;
      if (qf === 'FORA_PLANO' && op.ficha?.boa_operacao !== false) return false;
      if (qf === 'FORA_REGRAS' && !['IMPULSO', 'CORREU_ATRAS'].includes(op.kind)) return false;
      if (qf === 'NA_PEDRA' && op.kind !== 'NA_PEDRA') return false;

      if (q) {
        const hay = `${op.corretora?.ativo ?? ''} ${op.operacional ?? ''} ${op.kind} ${op.nota ?? ''} ${op.ficha?.emocional_palavra ?? ''} ${op.ficha?.emocional ?? ''} ${(op.ficha?.sentimentos ?? []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [operations, period, qf, search]);

  const shown = filtered.slice(0, limitCount);

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
            >
              <option value="all">Todo o período</option>
              <option value="7d">7 dias</option>
              <option value="30d">30 dias</option>
              <option value="90d">90 dias</option>
            </select>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar ativo, operacional, nota..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent text-xs w-60"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-mono tabular-nums text-slate-500">{filtered.length} ops</span>
            {demoCount > 0 && onClearDemo && (
              <button
                type="button"
                disabled={clearingDemo}
                onClick={() => void onClearDemo()}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 px-2.5 py-1.5 text-xs font-semibold hover:bg-amber-500/20 disabled:opacity-50"
              >
                <Trash2 className="w-3 h-3" />
                {clearingDemo ? 'Limpando...' : `Limpar demos (${demoCount})`}
              </button>
            )}
            {onOpenProfitPaste && (
              <button
                type="button"
                onClick={onOpenProfitPaste}
                title="Copie a Lista de Operações do Relatório de Performance do Profit Pro (Ctrl+C) e cole aqui para conciliar MEP/MEN 100% exatos"
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-500/10 text-sky-700 dark:text-sky-300 px-3 py-1.5 text-xs font-bold hover:bg-sky-500/20"
              >
                <ClipboardPaste className="w-3.5 h-3.5" />
                Colar do Profit (Ctrl+V)
              </button>
            )}
            <button
              type="button"
              onClick={onOpenManual}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3 py-1.5 text-xs font-bold hover:opacity-90"
            >
              <Plus className="w-3.5 h-3.5" />
              Lançar manual
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_CHIPS.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setQf(c.id)}
              className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                qf === c.id
                  ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:border-slate-400'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {operations.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-10 text-center space-y-3">
          <div className="text-sm font-semibold">Nenhuma operação registrada ainda</div>
          <button
            type="button"
            onClick={() => void onSeedDemo()}
            disabled={seedingDemo}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-4 py-2 text-xs font-bold"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {seedingDemo ? 'Carregando...' : 'Carregar 10 exemplos para teste'}
          </button>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-[11px] sm:text-xs">
              <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800 text-left">
                <tr>
                  <th className="px-2 py-2 font-semibold whitespace-nowrap">Data/Hora</th>
                  <th className="px-2 py-2 font-semibold">Ativo</th>
                  <th className="px-2 py-2 font-semibold">Operacional</th>
                  <th className="px-2 py-2 font-semibold hidden xl:table-cell">Tipo</th>
                  <th className="px-2 py-2 font-semibold whitespace-nowrap">Tempo</th>
                  <th className="px-2 py-2 text-right font-semibold">Qtd</th>
                  <th className="px-2 py-2 text-right font-semibold">Pts</th>
                  <th className="px-2 py-2 text-right font-semibold">Bruto</th>
                  <th className="px-2 py-2 text-right font-semibold">Líquido</th>
                  <th className="px-2 py-2 text-right font-semibold whitespace-nowrap">MEP/MEN</th>
                  <th className="px-2 py-2 font-semibold whitespace-nowrap">Emocional</th>
                  <th className="px-2 py-2 text-right font-semibold">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {shown.map((op) => {
                  const cor = op.corretora ?? {};
                  const f = op.ficha ?? {};
                  const dur =
                    op.started_at && op.ended_at
                      ? Math.max(0, (Date.parse(op.ended_at) - Date.parse(op.started_at)) / 1000)
                      : null;
                  const gross = cor.res_bruto;
                  const net = cor.res_liquido;
                  const emo = f.emocional ?? op.analysis?.emocional ?? null;
                  const emoWord = f.emocional_palavra ?? op.analysis?.emocional_palavra ?? null;
                  const emoTitle =
                    f.sentimentos && f.sentimentos.length > 0 ? f.sentimentos.join(', ') : emoWord ?? emo ?? '';
                  const emoBadgeClass = (() => {
                    if (emoWord === 'Tranquilo' || emoWord === 'Confiante' || (!emoWord && emo === 'BOM')) {
                      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
                    }
                    if (
                      emoWord === 'Ansioso' ||
                      emoWord === 'Acelerado' ||
                      emoWord === 'Impaciente'
                    ) {
                      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
                    }
                    if (
                      emoWord === 'Ganancioso' ||
                      emoWord === 'Medo' ||
                      emoWord === 'Frustrado' ||
                      (!emoWord && emo === 'RUIM')
                    ) {
                      return 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
                    }
                    return 'bg-slate-500/15 text-slate-600 dark:text-slate-300';
                  })();
                  const emoLabel = emoWord
                    ? emoWord
                    : emo === 'BOM'
                      ? 'Bom'
                      : emo === 'NEUTRO'
                        ? 'Neutro'
                        : emo === 'RUIM'
                          ? 'Ruim'
                          : null;
                  const shortDate = op.started_at
                    ? `${op.started_at.slice(8, 10)}/${op.started_at.slice(5, 7)} ${op.started_at.slice(11, 16)}`
                    : '—';
                  return (
                    <tr key={op.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td
                        className="px-2 py-2 font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300"
                        title={op.started_at ? op.started_at.replace('T', ' ').slice(0, 19) : ''}
                      >
                        <span className="xl:hidden">{shortDate}</span>
                        <span className="hidden xl:inline">
                          {op.started_at ? op.started_at.replace('T', ' ').slice(0, 16) : '—'}
                        </span>
                        {op.origem === 'DEMO' && (
                          <span className="ml-1 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 px-1 py-0.5 text-[9px] font-bold">
                            DEMO
                          </span>
                        )}
                      </td>
                      <td className="px-2 py-2 font-mono font-semibold whitespace-nowrap">
                        {cor.ativo_base || cor.ativo || '—'}
                      </td>
                      <td className="px-2 py-2 whitespace-nowrap">{op.operacional || <span className="text-slate-400">—</span>}</td>
                      <td className="px-2 py-2 text-slate-500 hidden xl:table-cell whitespace-nowrap">{op.kind}</td>
                      <td className="px-2 py-2 font-mono tabular-nums text-slate-500 whitespace-nowrap">{formatDuration(dur)}</td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                        {cor.qtd ?? '—'}
                        {(cor.lado || op.side_visual) ? (
                          <span
                            className={`ml-1 text-[10px] font-bold ${
                              (cor.lado || op.side_visual) === 'COMPRA'
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : (cor.lado || op.side_visual) === 'VENDA'
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-400'
                            }`}
                          >
                            {(cor.lado || op.side_visual || '').slice(0, 1)}
                          </span>
                        ) : null}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                        {cor.res_pontos != null ? (cor.res_pontos > 0 ? `+${cor.res_pontos}` : cor.res_pontos) : '—'}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                          (gross ?? 0) > 0
                            ? 'text-emerald-600/85 dark:text-emerald-400/85'
                            : (gross ?? 0) < 0
                              ? 'text-rose-600/85 dark:text-rose-400/85'
                              : 'text-slate-400'
                        }`}
                      >
                        {formatMoney(gross, sym)}
                      </td>
                      <td
                        className={`px-2 py-2 text-right font-mono tabular-nums font-bold whitespace-nowrap ${
                          (net ?? 0) > 0 ? 'text-emerald-600 dark:text-emerald-400' : (net ?? 0) < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'
                        }`}
                      >
                        {formatMoney(net, sym)}
                      </td>
                      {(() => {
                        const auditBadge = formatAuditSourceBadge(f.mep_men_origem);
                        return (
                          <td
                            className={`px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap ${
                              auditBadge.isOfficial
                                ? 'text-emerald-700 dark:text-emerald-300 font-semibold'
                                : 'text-slate-500'
                            }`}
                            title={auditBadge.title}
                          >
                            {f.mep != null ? `+${f.mep}` : '—'} / {f.men != null ? f.men : '—'}
                            {auditBadge.isOfficial && (
                              <span className="ml-1 text-[9px] font-sans font-bold text-emerald-600 dark:text-emerald-400">
                                ✓
                              </span>
                            )}
                          </td>
                        );
                      })()}
                      <td className="px-2 py-2 whitespace-nowrap" title={emoTitle}>
                        {emoLabel ? (
                          <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${emoBadgeClass}`}>
                            {emoLabel}
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onOpenReplay(op.id)}
                            title={op.video_url ? 'Assistir Replay salvo' : 'Abrir Replay & Ficha'}
                            className={`p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 ${
                              op.video_url
                                ? 'text-emerald-600 dark:text-emerald-400 hover:text-emerald-500'
                                : 'text-slate-500 hover:text-sky-500'
                            }`}
                          >
                            <PlayCircle className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onAnalyzeWithAi(op)}
                            disabled={analyzingId === op.id}
                            title="Auditar com IA"
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 hover:text-amber-500 disabled:opacity-40"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onEdit(op)}
                            title="Editar"
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-white"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onDelete(op.id)}
                            title="Excluir"
                            className="p-1.5 rounded hover:bg-rose-500/15 text-slate-500 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {filtered.length > limitCount && (
            <div className="p-3 text-center border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setLimitCount((c) => c + 30)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-1.5 text-xs font-semibold"
              >
                Mostrar mais ({filtered.length - limitCount} restantes)
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
