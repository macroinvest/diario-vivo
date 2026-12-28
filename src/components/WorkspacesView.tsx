import { useState } from 'react';
import { Check, Layers, Plus, Save, Trash2 } from 'lucide-react';
import { WORKSPACE_TEMPLATES, type SessionMode, type Workspace } from '../types/diario.ts';

export function WorkspacesView({
  workspaces,
  activeWorkspace,
  onSwitchWorkspace,
  onCreateWorkspace,
  onUpdateWorkspace,
  onDeleteWorkspace,
  notify,
}: {
  workspaces: Workspace[];
  activeWorkspace: Workspace;
  onSwitchWorkspace: (wsId: string) => void;
  onCreateWorkspace: (name: string, templateId: string) => Promise<void>;
  onUpdateWorkspace: (wsId: string, patch: Partial<Workspace>) => Promise<void>;
  onDeleteWorkspace: (wsId: string) => Promise<void>;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}) {
  const [newName, setNewName] = useState('');
  const [newTpl, setNewTpl] = useState('b3_futuros');
  const [creating, setCreating] = useState(false);

  const [editName, setEditName] = useState(activeWorkspace.name);
  const [editMarket, setEditMarket] = useState(activeWorkspace.market);
  const [editPlatform, setEditPlatform] = useState(activeWorkspace.platform ?? '');
  const [editCurrency, setEditCurrency] = useState(activeWorkspace.currency);
  const [editSymbol, setEditSymbol] = useState(activeWorkspace.currency_symbol);
  const [editTimezone, setEditTimezone] = useState(activeWorkspace.timezone ?? 'America/Sao_Paulo');
  const [editRisk, setEditRisk] = useState(String(activeWorkspace.risk_per_r ?? 100));
  const [editCapital, setEditCapital] = useState(String(activeWorkspace.capital_ref ?? 5000));
  const [editMinSample, setEditMinSample] = useState(String(activeWorkspace.min_sample ?? 10));
  const [editMode, setEditMode] = useState<SessionMode>(activeWorkspace.default_mode || 'GESTAO');
  const [saving, setSaving] = useState(false);
  const [syncedWsId, setSyncedWsId] = useState(activeWorkspace.id);

  if (syncedWsId !== activeWorkspace.id) {
    setSyncedWsId(activeWorkspace.id);
    setEditName(activeWorkspace.name);
    setEditMarket(activeWorkspace.market);
    setEditPlatform(activeWorkspace.platform ?? '');
    setEditCurrency(activeWorkspace.currency);
    setEditSymbol(activeWorkspace.currency_symbol);
    setEditTimezone(activeWorkspace.timezone ?? 'America/Sao_Paulo');
    setEditRisk(String(activeWorkspace.risk_per_r ?? 100));
    setEditCapital(String(activeWorkspace.capital_ref ?? 5000));
    setEditMinSample(String(activeWorkspace.min_sample ?? 10));
    setEditMode(activeWorkspace.default_mode || 'GESTAO');
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      notify('Informe um nome para o novo workspace.', 'warn');
      return;
    }
    setCreating(true);
    try {
      await onCreateWorkspace(newName.trim(), newTpl);
      setNewName('');
    } finally {
      setCreating(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onUpdateWorkspace(activeWorkspace.id, {
        name: editName.trim() || activeWorkspace.name,
        market: editMarket.trim() || 'B3',
        platform: editPlatform.trim(),
        currency: editCurrency.trim() || 'BRL',
        currency_symbol: editSymbol.trim() || 'R$',
        timezone: editTimezone.trim() || 'America/Sao_Paulo',
        risk_per_r: Math.max(0, Number(editRisk.replace(',', '.')) || 0),
        capital_ref: Math.max(0, Number(editCapital.replace(',', '.')) || 0),
        min_sample: Math.max(1, Number(editMinSample) || 10),
        default_mode: editMode,
      });
      notify('Configurações do workspace atualizadas.', 'ok');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-bold tracking-tight">Workspaces Multimercado</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Separe B3 (WDO/WIN), Futuros EUA (NQ/ES), Forex ou contas de estudo/real com moedas, riscos e playbooks independentes.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Existing list + Create form */}
        <div className="lg:col-span-5 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2.5">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Seus Workspaces ({workspaces.length})
            </div>
            {workspaces.map((ws) => {
              const isActive = ws.id === activeWorkspace.id;
              return (
                <div
                  key={ws.id}
                  className={`rounded-lg border p-3 flex items-center justify-between gap-2 transition ${
                    isActive
                      ? 'border-emerald-500/50 bg-emerald-500/10'
                      : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-900/60'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSwitchWorkspace(ws.id)}
                    className="flex-1 text-left min-w-0"
                  >
                    <div className="flex items-center gap-2">
                      <Layers className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                      <span className="text-sm font-bold truncate">{ws.name}</span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 mt-1 tabular-nums">
                      {ws.market} · {ws.currency} ({ws.currency_symbol}) · 1R = {ws.risk_per_r ?? 0} ·{' '}
                      {Object.keys(ws.operacionais ?? {}).length} op(s)
                    </div>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    {isActive && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 px-2">
                        <Check className="w-3.5 h-3.5" />
                        Ativo
                      </span>
                    )}
                    {workspaces.length > 1 && (
                      <button
                        type="button"
                        onClick={() => void onDeleteWorkspace(ws.id)}
                        aria-label={`Excluir workspace ${ws.name}`}
                        className="p-1.5 rounded text-slate-400 hover:text-rose-500 hover:bg-rose-500/10 transition"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <form
            onSubmit={(e) => void handleCreate(e)}
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3"
          >
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Criar Novo Workspace</div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Nome
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Ex: Conta Real B3 ou Nasdaq Prop"
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                required
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Modelo inicial
              <select
                value={newTpl}
                onChange={(e) => setNewTpl(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
              >
                {Object.entries(WORKSPACE_TEMPLATES).map(([id, tpl]) => (
                  <option key={id} value={id}>
                    {tpl.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="submit"
              disabled={creating}
              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              {creating ? 'Criando...' : 'Criar e Ativar'}
            </button>
          </form>
        </div>

        {/* Active Workspace Editor */}
        <form
          onSubmit={(e) => void handleSave(e)}
          className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-sm font-bold">Parâmetros do Workspace Ativo</h2>
              <div className="text-[11px] font-mono text-slate-500">{activeWorkspace.id}</div>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold hover:opacity-90 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? 'Salvando...' : 'Salvar'}
            </button>
          </div>

          <div className="grid sm:grid-cols-2 gap-3.5">
            <label className="block sm:col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
              Nome
              <input
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Mercado
              <input
                value={editMarket}
                onChange={(e) => setEditMarket(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Plataforma
              <input
                value={editPlatform}
                onChange={(e) => setEditPlatform(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Moeda (ISO)
              <input
                value={editCurrency}
                onChange={(e) => setEditCurrency(e.target.value.toUpperCase())}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Símbolo monetário
              <input
                value={editSymbol}
                onChange={(e) => setEditSymbol(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Fuso horário
              <input
                value={editTimezone}
                onChange={(e) => setEditTimezone(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Modo padrão ao vivo
              <select
                value={editMode}
                onChange={(e) => setEditMode(e.target.value as SessionMode)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
              >
                <option value="GESTAO">GESTAO (disciplina & perguntas)</option>
                <option value="TREINO">TREINO (feedback didático)</option>
                <option value="REGISTRO">REGISTRO (mínima fricção)</option>
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Valor de 1R ({editSymbol || 'R$'})
              <input
                value={editRisk}
                onChange={(e) => setEditRisk(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Capital de referência ({editSymbol || 'R$'})
              <input
                value={editCapital}
                onChange={(e) => setEditCapital(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
              Amostra mínima (estatísticas)
              <input
                type="number"
                min={1}
                value={editMinSample}
                onChange={(e) => setEditMinSample(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono tabular-nums"
              />
            </label>
          </div>
        </form>
      </div>
    </div>
  );
}
