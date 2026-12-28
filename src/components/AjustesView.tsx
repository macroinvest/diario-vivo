import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FolderOpen, Monitor, Plus, RefreshCw, Save, ShieldCheck, Trash2, Upload, XCircle } from 'lucide-react';
import type {
  AssetConfig,
  CostMode,
  ImportTemplate,
  OcoPreset,
  Operation,
  SymbolRule,
  Workspace,
} from '../types/diario.ts';
import { runFormulaVerification } from '../utils/analyticsEngine.ts';
import { makeSafeId, resolveBaseTicker } from '../utils/tradingMath.ts';
import {
  getDesktopApi,
  getDesktopDownloadUrl,
  isDesktopApp,
  type DesktopAppInfo,
  type DesktopConnectorStatus,
  type DesktopUpdateState,
} from '../utils/desktopBridge.ts';

type AjustesTab = 'cadastros' | 'matrizes' | 'ocos' | 'disciplina' | 'modelos' | 'verificacao' | 'desktop';

export function AjustesView({
  workspace,
  operations,
  onUpdateWorkspace,
  onRestoreBackupOps,
  notify,
}: {
  workspace: Workspace;
  operations: Operation[];
  onUpdateWorkspace: (wsId: string, patch: Partial<Workspace>) => Promise<void>;
  onRestoreBackupOps: (ops: Operation[]) => Promise<number>;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}) {
  const [sub, setSub] = useState<AjustesTab>('cadastros');
  const [saving, setSaving] = useState(false);

  const [modoCusto, setModoCusto] = useState<CostMode>(workspace.modo_custo ?? 'auto');
  const [taxaSim, setTaxaSim] = useState(String(workspace.profit_taxa_sim_ct ?? 0));
  const [ativos, setAtivos] = useState<AssetConfig[]>(() => JSON.parse(JSON.stringify(workspace.ativos ?? [])));
  const [fatores, setFatores] = useState<string[]>(() => [...(workspace.fatores ?? [])]);
  const [newFator, setNewFator] = useState('');
  const [rules, setRules] = useState<SymbolRule[]>(() => JSON.parse(JSON.stringify(workspace.symbol_rules ?? [])));
  const [regexSample, setRegexSample] = useState('WDOF27');

  const [matOpFator, setMatOpFator] = useState<Record<string, Record<string, string>>>(() =>
    JSON.parse(JSON.stringify(workspace.matriz_op_fator ?? {}))
  );
  const [matAtivoFator, setMatAtivoFator] = useState<Record<string, Record<string, string>>>(() =>
    JSON.parse(JSON.stringify(workspace.matriz_ativo_fator ?? {}))
  );

  const [ocos, setOcos] = useState<OcoPreset[]>(() => JSON.parse(JSON.stringify(workspace.ocos ?? [])));

  const [maxLoss, setMaxLoss] = useState(String(workspace.max_loss_day ?? 300));
  const [goalDay, setGoalDay] = useState(String(workspace.goal_day ?? 500));
  const [maxOps, setMaxOps] = useState(String(workspace.max_ops_day ?? 6));
  const [stopOnGoal, setStopOnGoal] = useState(Boolean(workspace.stop_on_goal));
  const [confMin, setConfMin] = useState(String(workspace.confluencia_min_pct ?? 70));
  const [exigirStop, setExigirStop] = useState(Boolean(workspace.exigir_stop ?? true));
  const [naoContraVies, setNaoContraVies] = useState(Boolean(workspace.nao_contra_vies));
  const [exigirProt, setExigirProt] = useState(Boolean(workspace.exigir_protocolo_verbal ?? true));
  const [janelasTxt, setJanelasTxt] = useState((workspace.janelas_proibidas ?? []).join('\n'));

  const [templates, setTemplates] = useState<ImportTemplate[]>(() =>
    JSON.parse(JSON.stringify(workspace.import_templates ?? []))
  );

  const [verif, setVerif] = useState<ReturnType<typeof runFormulaVerification> | null>(null);
  const [syncedWsId, setSyncedWsId] = useState(workspace.id);
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const desktopMode = isDesktopApp();
  const [desktopInfo, setDesktopInfo] = useState<DesktopAppInfo | null>(null);
  const [connectorStatus, setConnectorStatus] = useState<DesktopConnectorStatus | null>(null);
  const [restartingConnector, setRestartingConnector] = useState(false);
  const [updateState, setUpdateState] = useState<DesktopUpdateState | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  useEffect(() => {
    const api = getDesktopApi();
    if (!api) return;
    let active = true;
    void api.getInfo().then((info) => {
      if (active) setDesktopInfo(info);
    }).catch(() => undefined);
    void api.getUpdateStatus().then((st) => {
      if (active) setUpdateState(st);
    }).catch(() => undefined);
    if (api.getConnectorStatus) {
      void api.getConnectorStatus().then((st) => {
        if (active) setConnectorStatus(st);
      }).catch(() => undefined);
    }
    const unsub = api.onUpdateStatus((st) => {
      if (active) setUpdateState(st);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  if (syncedWsId !== workspace.id) {
    setSyncedWsId(workspace.id);
    setModoCusto(workspace.modo_custo ?? 'auto');
    setTaxaSim(String(workspace.profit_taxa_sim_ct ?? 0));
    setAtivos(JSON.parse(JSON.stringify(workspace.ativos ?? [])));
    setFatores([...(workspace.fatores ?? [])]);
    setRules(JSON.parse(JSON.stringify(workspace.symbol_rules ?? [])));
    setMatOpFator(JSON.parse(JSON.stringify(workspace.matriz_op_fator ?? {})));
    setMatAtivoFator(JSON.parse(JSON.stringify(workspace.matriz_ativo_fator ?? {})));
    setOcos(JSON.parse(JSON.stringify(workspace.ocos ?? [])));
    setMaxLoss(String(workspace.max_loss_day ?? 300));
    setGoalDay(String(workspace.goal_day ?? 500));
    setMaxOps(String(workspace.max_ops_day ?? 6));
    setStopOnGoal(Boolean(workspace.stop_on_goal));
    setConfMin(String(workspace.confluencia_min_pct ?? 70));
    setExigirStop(Boolean(workspace.exigir_stop ?? true));
    setNaoContraVies(Boolean(workspace.nao_contra_vies));
    setExigirProt(Boolean(workspace.exigir_protocolo_verbal ?? true));
    setJanelasTxt((workspace.janelas_proibidas ?? []).join('\n'));
    setTemplates(JSON.parse(JSON.stringify(workspace.import_templates ?? [])));
    setVerif(null);
  }

  const saveAll = async (patch: Partial<Workspace>, okMsg = 'Ajustes salvos no workspace.') => {
    setSaving(true);
    try {
      await onUpdateWorkspace(workspace.id, patch);
      notify(okMsg, 'ok');
    } finally {
      setSaving(false);
    }
  };

  const regexResolved = resolveBaseTicker({ symbol_rules: rules }, regexSample);
  const opKeys = Object.keys(workspace.operacionais ?? {});

  const cycleOpFator = (opKey: string, fator: string) => {
    const order = ['', 'OBRIG', 'EXTRA'];
    setMatOpFator((prev) => {
      const cur = prev[opKey]?.[fator] ?? '';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      return { ...prev, [opKey]: { ...(prev[opKey] ?? {}), [fator]: next } };
    });
  };

  const cycleAtivoFator = (ticker: string, fator: string) => {
    const order = ['', 'DIRETO', 'INVERSO'];
    setMatAtivoFator((prev) => {
      const cur = prev[ticker]?.[fator] ?? '';
      const next = order[(order.indexOf(cur) + 1) % order.length];
      return { ...prev, [ticker]: { ...(prev[ticker] ?? {}), [fator]: next } };
    });
  };

  const handleSaveOcos = async () => {
    for (const o of ocos) {
      const sum = o.pernas.reduce((acc, p) => acc + (Number(p.pct) || 0), 0);
      if (sum > 100.001) {
        notify(`Ordem OCO "${o.nome}" soma ${sum.toFixed(1)}% (máximo permitido: 100%).`, 'err');
        return;
      }
    }
    await saveAll({ ocos }, 'Ordens OCO salvas.');
  };

  const handleExportJson = () => {
    const payload = {
      exported_at: new Date().toISOString(),
      workspace,
      operations,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diario_vivo_backup_${workspace.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
    notify('Backup JSON baixado.', 'ok');
  };

  const handleExportCsv = () => {
    const headers = [
      'ID',
      'Data/Hora',
      'Tipo',
      'Operacional',
      'Ativo',
      'Lado',
      'Qtd',
      'Pontos',
      'Bruto',
      'Custos',
      'Liquido',
      'MEP',
      'MEN',
      'Boa_Op',
      'Emocional',
      'Nota',
    ];
    const esc = (v: unknown) => {
      const s = v == null ? '' : String(v).replace(/\r?\n/g, ' ');
      return `"${s.replace(/"/g, '""')}"`;
    };
    const lines = [headers.join(';')];
    for (const op of operations) {
      const c = op.corretora ?? {};
      const f = op.ficha ?? {};
      lines.push(
        [
          op.id,
          op.started_at,
          op.kind,
          op.operacional ?? '',
          c.ativo_base || c.ativo || '',
          c.lado || op.side_visual || '',
          c.qtd ?? '',
          c.res_pontos ?? '',
          c.res_bruto ?? '',
          c.custos ?? '',
          c.res_liquido ?? '',
          f.mep ?? '',
          f.men ?? '',
          f.boa_operacao ?? '',
          f.emocional ?? '',
          op.nota ?? '',
        ]
          .map(esc)
          .join(';')
      );
    }
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diario_vivo_operacoes_${workspace.id}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    notify('CSV para Excel exportado.', 'ok');
  };

  const handleRestoreFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result ?? '{}')) as { operations?: Operation[] };
        const opsList = Array.isArray(parsed.operations) ? parsed.operations : [];
        if (!opsList.length) {
          notify('Arquivo JSON não contém operações para restaurar.', 'warn');
          return;
        }
        const count = await onRestoreBackupOps(opsList);
        notify(`${count} operação(ões) restaurada(s) do backup.`, 'ok');
      } catch (err) {
        notify(err instanceof Error ? `Backup inválido: ${err.message}` : 'Erro ao ler backup JSON.', 'err');
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-bold tracking-tight">Ajustes do Workspace</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Ativos, regra de custos, matrizes de confluência, OCO, limites de disciplina, modelos CSV e verificação das fórmulas.
        </p>
      </div>

      <div className="flex flex-wrap gap-1 border-b border-slate-200 dark:border-slate-800">
        {(
          [
            ['cadastros', 'Cadastros & Vencimentos'],
            ['matrizes', 'Matrizes'],
            ['ocos', 'Ordens OCO'],
            ['disciplina', 'Disciplina & Risco'],
            ['modelos', 'Modelos CSV'],
            ['verificacao', 'Verificação & Backup'],
            ['desktop', 'App Windows'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSub(id)}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
              sub === id
                ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {sub === 'cadastros' && (
        <div className="space-y-5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold">Regra de Custos & Ativos</h2>
              <button
                type="button"
                onClick={() =>
                  void saveAll({
                    modo_custo: modoCusto,
                    profit_taxa_sim_ct: Number(taxaSim.replace(',', '.')) || 0,
                    ativos,
                    fatores,
                    symbol_rules: rules,
                  })
                }
                disabled={saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Salvando...' : 'Salvar Cadastros'}
              </button>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Modo de apuração de custos
                <select
                  value={modoCusto}
                  onChange={(e) => setModoCusto(e.target.value as CostMode)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                >
                  <option value="auto">Automático (usa corretora se vier; senão tabela do workspace)</option>
                  <option value="workspace">Sempre tabela do workspace (sem duplo desconto)</option>
                  <option value="profit">Somente custos reportados pela corretora / simulador</option>
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Taxa simulador Profit por contrato (opcional)
                <input
                  value={taxaSim}
                  onChange={(e) => setTaxaSim(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
                />
              </label>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Ativos</h3>
                <button
                  type="button"
                  onClick={() =>
                    setAtivos((p) => [...p, { ticker: 'NOVO', nome: 'Ativo', tick: 0.5, valor_ponto: 1, custo_contrato: 0 }])
                  }
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar ativo
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-slate-500 text-left border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 pr-2">Ticker</th>
                      <th className="py-2 pr-2">Nome</th>
                      <th className="py-2 pr-2">Tick</th>
                      <th className="py-2 pr-2">Valor/Pt</th>
                      <th className="py-2 pr-2">Custo/Ct</th>
                      <th className="py-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {ativos.map((a, idx) => (
                      <tr key={idx}>
                        <td className="py-1.5 pr-2">
                          <input
                            value={a.ticker}
                            onChange={(e) =>
                              setAtivos((p) => p.map((x, i) => (i === idx ? { ...x, ticker: e.target.value.toUpperCase() } : x)))
                            }
                            className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={a.nome}
                            onChange={(e) =>
                              setAtivos((p) => p.map((x, i) => (i === idx ? { ...x, nome: e.target.value } : x)))
                            }
                            className="w-36 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={a.tick}
                            onChange={(e) =>
                              setAtivos((p) => p.map((x, i) => (i === idx ? { ...x, tick: Number(e.target.value.replace(',', '.')) || 0 } : x)))
                            }
                            className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={a.valor_ponto}
                            onChange={(e) =>
                              setAtivos((p) =>
                                p.map((x, i) => (i === idx ? { ...x, valor_ponto: Number(e.target.value.replace(',', '.')) || 0 } : x))
                              )
                            }
                            className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="py-1.5 pr-2">
                          <input
                            value={a.custo_contrato}
                            onChange={(e) =>
                              setAtivos((p) =>
                                p.map((x, i) => (i === idx ? { ...x, custo_contrato: Number(e.target.value.replace(',', '.')) || 0 } : x))
                              )
                            }
                            className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="py-1.5">
                          <button
                            type="button"
                            onClick={() => setAtivos((p) => p.filter((_, i) => i !== idx))}
                            aria-label="Remover ativo"
                            className="p-1 text-slate-400 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-5 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="space-y-2.5">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Fatores de Confluência</h3>
                <div className="flex gap-2">
                  <input
                    value={newFator}
                    onChange={(e) => setNewFator(e.target.value)}
                    placeholder="Ex: VWAP, DXY, DI1FUT"
                    className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!newFator.trim()) return;
                      if (!fatores.includes(newFator.trim())) setFatores((p) => [...p, newFator.trim()]);
                      setNewFator('');
                    }}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold"
                  >
                    Adicionar
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {fatores.map((f) => (
                    <span
                      key={f}
                      className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 px-2 py-1 text-xs"
                    >
                      {f}
                      <button
                        type="button"
                        onClick={() => setFatores((p) => p.filter((x) => x !== f))}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Regras de Vencimento (Regex)</h3>
                  <button
                    type="button"
                    onClick={() => setRules((p) => [...p, { pattern: '', target: '' }])}
                    className="text-xs font-semibold text-emerald-600 dark:text-emerald-400"
                  >
                    + Regra
                  </button>
                </div>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {rules.map((r, idx) => (
                    <div key={idx} className="flex items-center gap-2">
                      <input
                        value={r.pattern}
                        onChange={(e) =>
                          setRules((p) => p.map((x, i) => (i === idx ? { ...x, pattern: e.target.value } : x)))
                        }
                        placeholder="^WDO[A-Z]\d{2}$"
                        className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-xs font-mono"
                      />
                      <span className="text-slate-400 text-xs">→</span>
                      <input
                        value={r.target}
                        onChange={(e) =>
                          setRules((p) => p.map((x, i) => (i === idx ? { ...x, target: e.target.value.toUpperCase() } : x)))
                        }
                        placeholder="WDO"
                        className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setRules((p) => p.filter((_, i) => i !== idx))}
                        className="text-slate-400 hover:text-rose-500 px-1"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex items-center gap-2 pt-1 text-xs">
                  <span className="text-slate-500">Testar:</span>
                  <input
                    value={regexSample}
                    onChange={(e) => setRegexSample(e.target.value.toUpperCase())}
                    className="w-28 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono"
                  />
                  <span className="text-slate-500">→</span>
                  <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">{regexResolved}</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {sub === 'matrizes' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-xs text-slate-500">
              Clique nas células para alternar o peso de cada fator por operacional ou a correlação por ativo.
            </p>
            <button
              type="button"
              onClick={() => void saveAll({ matriz_op_fator: matOpFator, matriz_ativo_fator: matAtivoFator }, 'Matrizes salvas.')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar Matrizes
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 overflow-x-auto space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Operacional × Fator (— / OBRIG / EXTRA)</h3>
            {opKeys.length === 0 || fatores.length === 0 ? (
              <div className="text-xs text-slate-500 py-2">Cadastre ao menos um operacional e um fator.</div>
            ) : (
              <table className="w-full text-xs">
                <thead>
                  <tr>
                    <th className="text-left p-2 text-slate-500">Fator</th>
                    {opKeys.map((k) => (
                      <th key={k} className="p-2 font-mono text-center text-slate-500">{k}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {fatores.map((f) => (
                    <tr key={f}>
                      <td className="p-2 font-medium whitespace-nowrap">{f}</td>
                      {opKeys.map((k) => {
                        const val = matOpFator[k]?.[f] ?? '';
                        return (
                          <td key={k} className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => cycleOpFator(k, f)}
                              className={`min-w-16 rounded px-2 py-1 font-mono text-[11px] font-semibold transition ${
                                val === 'OBRIG'
                                  ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                  : val === 'EXTRA'
                                    ? 'bg-sky-500/20 text-sky-700 dark:text-sky-300'
                                    : 'bg-slate-100 dark:bg-slate-800/60 text-slate-500'
                              }`}
                            >
                              {val || '—'}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 overflow-x-auto space-y-2">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Ativo × Fator (— / DIRETO / INVERSO)</h3>
            <table className="w-full text-xs">
              <thead>
                <tr>
                  <th className="text-left p-2 text-slate-500">Fator</th>
                  {ativos.map((a) => (
                    <th key={a.ticker} className="p-2 font-mono text-center text-slate-500">{a.ticker}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {fatores.map((f) => (
                  <tr key={f}>
                    <td className="p-2 font-medium whitespace-nowrap">{f}</td>
                    {ativos.map((a) => {
                      const val = matAtivoFator[a.ticker]?.[f] ?? '';
                      return (
                        <td key={a.ticker} className="p-1.5 text-center">
                          <button
                            type="button"
                            onClick={() => cycleAtivoFator(a.ticker, f)}
                            className={`min-w-20 rounded px-2 py-1 font-mono text-[11px] font-semibold transition ${
                              val === 'DIRETO'
                                ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                                : val === 'INVERSO'
                                  ? 'bg-rose-500/20 text-rose-700 dark:text-rose-300'
                                  : 'bg-slate-100 dark:bg-slate-800/60 text-slate-500'
                            }`}
                          >
                            {val || '—'}
                          </button>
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

      {sub === 'ocos' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                setOcos((p) => [
                  ...p,
                  {
                    id: makeSafeId('oco'),
                    nome: 'Nova OCO',
                    ativo: ativos[0]?.ticker || 'WDO',
                    tick: ativos[0]?.tick || 0.5,
                    pernas: [{ pct: 100, gain_ticks: 6, loss_ticks: 6 }],
                  },
                ])
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" />
              Adicionar OCO
            </button>
            <button
              type="button"
              onClick={() => void handleSaveOcos()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar OCOs
            </button>
          </div>
          {ocos.map((o, oi) => {
            const sumPct = o.pernas.reduce((acc, p) => acc + (Number(p.pct) || 0), 0);
            const over = sumPct > 100.001;
            return (
              <div
                key={o.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center gap-2 justify-between">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      value={o.nome}
                      onChange={(e) => setOcos((p) => p.map((x, i) => (i === oi ? { ...x, nome: e.target.value } : x)))}
                      className="rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1 text-sm font-bold"
                    />
                    <input
                      value={o.ativo}
                      onChange={(e) =>
                        setOcos((p) => p.map((x, i) => (i === oi ? { ...x, ativo: e.target.value.toUpperCase() } : x)))
                      }
                      className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-xs font-mono"
                    />
                  </div>
                  <div className="flex items-center gap-3 text-xs">
                    <span className={`font-mono font-bold tabular-nums ${over ? 'text-rose-500' : 'text-emerald-600 dark:text-emerald-400'}`}>
                      Soma: {sumPct.toFixed(0)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setOcos((p) => p.filter((_, i) => i !== oi))}
                      className="text-slate-400 hover:text-rose-500"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <div className="space-y-1.5">
                  {o.pernas.map((leg, li) => (
                    <div key={li} className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="text-slate-500 w-16">Perna {li + 1}</span>
                      <label className="flex items-center gap-1">
                        %
                        <input
                          type="number"
                          value={leg.pct}
                          onChange={(e) =>
                            setOcos((p) =>
                              p.map((x, i) =>
                                i === oi
                                  ? { ...x, pernas: x.pernas.map((l, j) => (j === li ? { ...l, pct: Number(e.target.value) || 0 } : l)) }
                                  : x
                              )
                            )
                          }
                          className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1">
                        Gain (ticks)
                        <input
                          type="number"
                          value={leg.gain_ticks}
                          onChange={(e) =>
                            setOcos((p) =>
                              p.map((x, i) =>
                                i === oi
                                  ? {
                                      ...x,
                                      pernas: x.pernas.map((l, j) => (j === li ? { ...l, gain_ticks: Number(e.target.value) || 0 } : l)),
                                    }
                                  : x
                              )
                            )
                          }
                          className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                        />
                      </label>
                      <label className="flex items-center gap-1">
                        Loss (ticks)
                        <input
                          type="number"
                          value={leg.loss_ticks}
                          onChange={(e) =>
                            setOcos((p) =>
                              p.map((x, i) =>
                                i === oi
                                  ? {
                                      ...x,
                                      pernas: x.pernas.map((l, j) => (j === li ? { ...l, loss_ticks: Number(e.target.value) || 0 } : l)),
                                    }
                                  : x
                              )
                            )
                          }
                          className="w-16 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-mono tabular-nums"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setOcos((p) =>
                            p.map((x, i) => (i === oi ? { ...x, pernas: x.pernas.filter((_, j) => j !== li) } : x))
                          )
                        }
                        className="text-slate-400 hover:text-rose-500 px-1"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <button
                    type="button"
                    onClick={() =>
                      setOcos((p) =>
                        p.map((x, i) => (i === oi ? { ...x, pernas: [...x.pernas, { pct: 0, gain_ticks: 8, loss_ticks: 8 }] } : x))
                      )
                    }
                    className="text-xs font-semibold text-emerald-600 dark:text-emerald-400"
                  >
                    + Adicionar perna
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {sub === 'disciplina' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">Limites de Disciplina & Risco</h2>
            <button
              type="button"
              onClick={() =>
                void saveAll(
                  {
                    max_loss_day: Number(maxLoss.replace(',', '.')) || 0,
                    goal_day: Number(goalDay.replace(',', '.')) || 0,
                    max_ops_day: Math.max(0, Number(maxOps) || 0),
                    stop_on_goal: stopOnGoal,
                    confluencia_min_pct: Math.min(100, Math.max(0, Number(confMin) || 0)),
                    exigir_stop: exigirStop,
                    nao_contra_vies: naoContraVies,
                    exigir_protocolo_verbal: exigirProt,
                    janelas_proibidas: janelasTxt
                      .split('\n')
                      .map((s) => s.trim())
                      .filter(Boolean),
                  },
                  'Limites de disciplina salvos.'
                )
              }
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar Regras
            </button>
          </div>

          <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Perda máx./dia ({workspace.currency_symbol})
              <input
                value={maxLoss}
                onChange={(e) => setMaxLoss(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Meta diária ({workspace.currency_symbol})
              <input
                value={goalDay}
                onChange={(e) => setGoalDay(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Máximo de ops/dia
              <input
                type="number"
                value={maxOps}
                onChange={(e) => setMaxOps(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Confluência mínima (%)
              <input
                type="number"
                min={0}
                max={100}
                value={confMin}
                onChange={(e) => setConfMin(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
          </div>

          <div className="grid sm:grid-cols-2 gap-2.5 text-xs">
            {[
              [stopOnGoal, setStopOnGoal, 'Parar de operar ao bater a meta diária'],
              [exigirStop, setExigirStop, 'Exigir stop técnico definido antes de entrar'],
              [naoContraVies, setNaoContraVies, 'Alertar quando operar contra o viés macro'],
              [exigirProt, setExigirProt, 'Exigir protocolo verbal/anotação antes do clique'],
            ].map(([val, setter, label]) => (
              <label key={label as string} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={val as boolean}
                  onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)}
                  className="accent-emerald-500"
                />
                {label as string}
              </label>
            ))}
          </div>

          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Janelas proibidas (HH:MM-HH:MM, 1 por linha)
            <textarea
              value={janelasTxt}
              onChange={(e) => setJanelasTxt(e.target.value)}
              rows={3}
              placeholder="09:00-09:05&#10;13:00-13:10"
              className="mt-1 w-full max-w-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2.5 text-sm font-mono"
            />
          </label>
        </div>
      )}

      {sub === 'modelos' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold">Modelos de Importação CSV</h2>
            <button
              type="button"
              onClick={() => void saveAll({ import_templates: templates }, 'Modelos CSV salvos.')}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Salvar Modelos
            </button>
          </div>
          {templates.map((tpl, idx) => (
            <div key={tpl.id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <input
                  value={tpl.nome}
                  onChange={(e) =>
                    setTemplates((p) => p.map((x, i) => (i === idx ? { ...x, nome: e.target.value } : x)))
                  }
                  className="flex-1 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 font-bold"
                />
                <span className="text-slate-500">Delimitador:</span>
                <input
                  value={tpl.delim}
                  onChange={(e) =>
                    setTemplates((p) => p.map((x, i) => (i === idx ? { ...x, delim: e.target.value } : x)))
                  }
                  className="w-10 text-center rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1 py-1 font-mono"
                />
              </div>
              <div className="grid sm:grid-cols-4 gap-2">
                {Object.entries(tpl.cols).map(([colKey, colLabel]) => (
                  <label key={colKey} className="block text-[11px] text-slate-500">
                    {colKey}
                    <input
                      value={colLabel}
                      onChange={(e) =>
                        setTemplates((p) =>
                          p.map((x, i) =>
                            i === idx ? { ...x, cols: { ...x.cols, [colKey]: e.target.value } } : x
                          )
                        )
                      }
                      className="mt-0.5 w-full rounded border border-slate-300 dark:border-slate-700 bg-transparent px-2 py-1 text-xs text-slate-900 dark:text-slate-100"
                    />
                  </label>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {sub === 'verificacao' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold">Verificação Matemática das Fórmulas</h2>
                <p className="text-xs text-slate-500">
                  Executa a bateria de auditoria de PnL, custos sem duplo desconto, MEP/MEN e soma OCO diretamente no navegador.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setVerif(runFormulaVerification({ ...workspace, ocos }))}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold"
              >
                <ShieldCheck className="w-4 h-4" />
                Executar Verificação
              </button>
            </div>

            {verif && (
              <div className="space-y-2">
                <div
                  className={`text-xs font-bold px-3 py-2 rounded-lg ${
                    verif.ok
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  }`}
                >
                  {verif.passou} de {verif.total} verificações passaram ({verif.falhou} falha(s)).
                </div>
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 text-left">
                      <tr>
                        <th className="p-2">Teste</th>
                        <th className="p-2">Esperado</th>
                        <th className="p-2">Obtido</th>
                        <th className="p-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                      {verif.detalhes.map((d, idx) => (
                        <tr key={idx}>
                          <td className="p-2 font-medium">{d.teste}</td>
                          <td className="p-2 font-mono">{d.esperado}</td>
                          <td className="p-2 font-mono">{d.obtido}</td>
                          <td className="p-2">
                            {d.passou ? (
                              <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold">
                                <CheckCircle2 className="w-3.5 h-3.5" /> OK
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 font-semibold">
                                <XCircle className="w-3.5 h-3.5" /> Falha
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-3">
            <h2 className="text-sm font-bold">Exportação & Backup</h2>
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Baixar Backup JSON
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar CSV (Excel)
              </button>
              <button
                type="button"
                onClick={() => restoreInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Upload className="w-3.5 h-3.5" />
                Restaurar Backup JSON
              </button>
              <input
                ref={restoreInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={(e) => handleRestoreFile(e.target.files?.[0])}
              />
            </div>
          </div>
        </div>
      )}

      {sub === 'desktop' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <Monitor className="w-4 h-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold">Diário Vivo Desktop (Windows)</h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {desktopMode
                      ? `Executando no App Desktop · versão v${desktopInfo?.appVersion ?? getDesktopApi()?.appVersion ?? '1.0.0'}`
                      : 'Conexão automática dos 4 monitores por workspace, replays locais automáticos e atualização automática.'}
                  </p>
                </div>
              </div>
              {desktopMode && (
                <button
                  type="button"
                  disabled={checkingUpdate || updateState?.phase === 'checking' || updateState?.phase === 'downloading'}
                  onClick={async () => {
                    const api = getDesktopApi();
                    if (!api) return;
                    setCheckingUpdate(true);
                    try {
                      const st = await api.checkForUpdates();
                      setUpdateState(st);
                      if (st.phase === 'not-available') {
                        notify(`Você já está na última versão (v${st.currentVersion}).`, 'ok');
                      } else if (st.phase === 'error') {
                        notify(st.error || 'Não foi possível verificar atualizações agora.', 'warn');
                      }
                    } finally {
                      setCheckingUpdate(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${checkingUpdate || updateState?.phase === 'checking' ? 'animate-spin' : ''}`} />
                  Verificar atualizações
                </button>
              )}
            </div>

            {desktopMode ? (
              <div className="grid sm:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3.5 space-y-2">
                  <div className="font-semibold text-slate-800 dark:text-slate-100">Atualização Automática</div>
                  <div className="text-slate-600 dark:text-slate-300">
                    {updateState?.phase === 'downloaded'
                      ? `Nova versão v${updateState.latestVersion} pronta para instalar.`
                      : updateState?.phase === 'downloading'
                        ? `Baixando v${updateState.latestVersion} (${Math.round(updateState.percent ?? 0)}%)...`
                        : updateState?.phase === 'available'
                          ? `Nova versão v${updateState.latestVersion} encontrada.`
                          : updateState?.phase === 'error'
                            ? `Aviso: ${updateState.error || 'Falha ao consultar servidor de updates.'}`
                            : `Ativada (verificação automática ao iniciar). Versão atual: v${desktopInfo?.appVersion ?? '1.0.0'}.`}
                  </div>
                  {updateState?.phase === 'downloaded' && (
                    <button
                      type="button"
                      onClick={() => void getDesktopApi()?.installUpdateNow()}
                      className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 text-white px-3 py-1.5 text-xs font-bold hover:bg-emerald-500"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Reiniciar e atualizar agora
                    </button>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3.5 space-y-2">
                  <div className="font-semibold text-slate-800 dark:text-slate-100">Pasta Automática de Replays</div>
                  <div className="font-mono text-[11px] text-slate-600 dark:text-slate-300 break-all">
                    {desktopInfo?.replaysRootDir || 'Documentos\\DiarioVivo\\Replays'}
                  </div>
                  <button
                    type="button"
                    onClick={() => void getDesktopApi()?.openReplaysFolder(workspace.id)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-500" />
                    Abrir pasta no Windows
                  </button>
                </div>

                <div className="sm:col-span-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-1">
                    <div className="font-semibold text-slate-800 dark:text-slate-100">
                      Conector Nativo (30/90 Hz)
                    </div>
                    <div className="text-slate-600 dark:text-slate-300">
                      {connectorStatus?.running
                        ? `Ativo na porta ${connectorStatus.port}${
                            connectorStatus.connectorVersion
                              ? ` · versão v${connectorStatus.connectorVersion}`
                              : ' · versão anterior detectada (reinicie para atualizar)'
                          }`
                        : connectorStatus?.error || 'Offline — clique em reiniciar conector.'}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={restartingConnector}
                    onClick={async () => {
                      const api = getDesktopApi();
                      if (!api?.restartConnector) return;
                      setRestartingConnector(true);
                      try {
                        const st = await api.restartConnector();
                        setConnectorStatus(st);
                        notify(st.running ? 'Conector nativo reiniciado!' : st.error || 'Falha ao iniciar conector.', st.running ? 'ok' : 'warn');
                      } finally {
                        setRestartingConnector(false);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${restartingConnector ? 'animate-spin' : ''}`} />
                    {restartingConnector ? 'Reiniciando...' : 'Reiniciar Conector'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 text-xs text-slate-600 dark:text-slate-300">
                <div className="grid sm:grid-cols-3 gap-2.5">
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-3">
                    <div className="font-bold text-slate-800 dark:text-slate-100 mb-1">1. Zero cliques em "Conectar"</div>
                    <p>Configure os 4 monitores 1 única vez por workspace. Ao abrir ou trocar de workspace, todas as telas conectam sozinhas.</p>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-3">
                    <div className="font-bold text-slate-800 dark:text-slate-100 mb-1">2. Replays Locais Automáticos</div>
                    <p>Os vídeos gravam direto em Documentos\DiarioVivo\Replays e aparecem prontos na aba Replays sem vincular pasta.</p>
                  </div>
                  <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/40 p-3">
                    <div className="font-bold text-slate-800 dark:text-slate-100 mb-1">3. Auto-Update Silencioso</div>
                    <p>Sempre que uma nova versão do app Windows for publicada, ele baixa e atualiza sozinho mantendo todos os seus dados na nuvem.</p>
                  </div>
                </div>
                {getDesktopDownloadUrl(desktopInfo?.releasesUrl) ? (
                  <a
                    href={getDesktopDownloadUrl(desktopInfo?.releasesUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Baixar Instalador Windows (.exe)
                  </a>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Para gerar o instalador <span className="font-mono">DiarioVivo-Setup.exe</span> com auto-update via GitHub Releases, sincronize este projeto com o GitHub e dispare a tag <span className="font-mono">v1.0.0</span> (instruções completas em <span className="font-mono">desktop/README.md</span>).
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
