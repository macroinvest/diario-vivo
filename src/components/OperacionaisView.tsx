import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Compass,
  Mic,
  Plus,
  Save,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import {
  PLAYBOOK_LIBRARY,
  type Motivador,
  type Operacional,
  type Operation,
  type RitmoVoz,
  type StressAlert,
  type Workspace,
} from '../types/diario.ts';
import { localStressChecks } from '../utils/analyticsEngine.ts';
import { makeSafeId } from '../utils/tradingMath.ts';
import { getFirebaseAuthHeaders } from '../firebase.ts';

function slugKey(raw: string): string {
  return (
    raw
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24) || 'NOVO_OP'
  );
}

function emptyOperacional(nome = 'Novo Operacional'): Operacional {
  return {
    nome,
    duracao_esperada_seg: 180,
    permite_adicao: false,
    ritmo_voz_gestao: 'cirurgico',
    motivadores: [
      { id: makeSafeId('mot'), texto: 'Região técnica clara e contexto alinhado', obrigatorio: true },
      { id: makeSafeId('mot'), texto: 'Stop técnico definido antes do clique', obrigatorio: true },
    ],
    vetos: ['Não operar fora do plano ou no meio de consolidação'],
    perguntas: {
      entrada_tecnica: 'Todos os motivadores obrigatórios estão presentes?',
      tempo_estourado: 'Passou do tempo esperado sem andar. A tese ainda vive?',
      mudanca_lado: 'Alterou lado ou lote — foi regra ou reação?',
      pos_trade_comportamento: 'Respeitou o plano de entrada e saída?',
      pos_trade_sentimento: 'Como você está se sentindo após fechar?',
    },
    armadilhas: ['impulso', 'stop_largo'],
  };
}

interface AiStressReview {
  nota_clareza_0_10?: number;
  pontos_fortes?: string[];
  furos_ou_riscos?: string[];
  sugestao_pergunta_gestao?: string;
  versao_refinada?: Operacional;
}

type ArchitectDoor = 'wizard' | 'dictate' | 'library' | 'discover';

export function OperacionaisView({
  workspace,
  operations,
  onSaveOperacionais,
  notify,
}: {
  workspace: Workspace;
  operations: Operation[];
  onSaveOperacionais: (nextOps: Record<string, Operacional>) => Promise<void>;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}) {
  const opsMap = workspace.operacionais ?? {};
  const opKeys = Object.keys(opsMap);
  const [selectedKey, setSelectedKey] = useState<string>(opKeys[0] ?? '');
  const [draftKey, setDraftKey] = useState<string>(opKeys[0] ?? '');
  const [draft, setDraft] = useState<Operacional>(() =>
    opKeys[0] ? JSON.parse(JSON.stringify(opsMap[opKeys[0]])) : emptyOperacional()
  );
  const [vetosText, setVetosText] = useState('');
  const [armadilhasText, setArmadilhasText] = useState('');
  const [saving, setSaving] = useState(false);

  const [stressAlerts, setStressAlerts] = useState<StressAlert[]>([]);
  const [stressLoading, setStressLoading] = useState(false);
  const [aiReview, setAiReview] = useState<AiStressReview | null>(null);

  const [archOpen, setArchOpen] = useState(false);
  const [archDoor, setArchDoor] = useState<ArchitectDoor>('wizard');

  const [wizStep, setWizStep] = useState(0);
  const [wizNome, setWizNome] = useState('');
  const [wizDur, setWizDur] = useState(180);
  const [wizRitmo, setWizRitmo] = useState<RitmoVoz>('cirurgico');
  const [wizAdicao, setWizAdicao] = useState(false);
  const [wizMotObr, setWizMotObr] = useState('');
  const [wizMotExt, setWizMotExt] = useState('');
  const [wizVetos, setWizVetos] = useState('');
  const [wizArmadilhas, setWizArmadilhas] = useState('');
  const [wizPergEnt, setWizPergEnt] = useState('');

  const [dictText, setDictText] = useState('');
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [audioDataUrl, setAudioDataUrl] = useState<string | null>(null);
  const [dictLoading, setDictLoading] = useState(false);
  const [dictResult, setDictResult] = useState<{
    codigo: string;
    transcricao: string;
    operacional: Operacional;
    observacoes_mentor: string[];
  } | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recTimerRef = useRef<number | null>(null);

  const [discLoading, setDiscLoading] = useState(false);
  const [discResult, setDiscResult] = useState<{
    insuficiente?: boolean;
    mensagem?: string;
    diagnostico?: string;
    aviso_amostra?: string;
    codigo?: string;
    operacional?: Operacional;
  } | null>(null);

  const syncFromKey = (k: string, map: Record<string, Operacional>) => {
    const src = map[k];
    if (!src) return;
    const copy: Operacional = JSON.parse(JSON.stringify(src));
    setSelectedKey(k);
    setDraftKey(k);
    setDraft(copy);
    setVetosText((copy.vetos ?? []).join('\n'));
    setArmadilhasText((copy.armadilhas ?? []).join(', '));
    setStressAlerts(localStressChecks(copy));
    setAiReview(null);
  };

  useEffect(() => {
    const keys = Object.keys(workspace.operacionais ?? {});
    if (keys.length && !keys.includes(selectedKey)) {
      syncFromKey(keys[0], workspace.operacionais ?? {});
    } else if (keys.length && selectedKey) {
      syncFromKey(selectedKey, workspace.operacionais ?? {});
    } else if (!keys.length) {
      setSelectedKey('');
      setDraftKey('');
      setDraft(emptyOperacional());
      setVetosText('Não operar fora do plano ou no meio de consolidação');
      setArmadilhasText('impulso, stop_largo');
      setStressAlerts([]);
      setAiReview(null);
    }
  }, [workspace.id]);

  useEffect(() => {
    return () => {
      if (recTimerRef.current) window.clearInterval(recTimerRef.current);
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        mediaRecRef.current.stop();
      }
    };
  }, []);

  const buildCurrentDraft = (): Operacional => ({
    ...draft,
    nome: draft.nome.trim() || 'Operacional sem nome',
    duracao_esperada_seg: Math.max(15, Number(draft.duracao_esperada_seg) || 180),
    vetos: vetosText
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean),
    armadilhas: armadilhasText
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  });

  const handleSaveCurrent = async () => {
    const key = slugKey(draftKey || draft.nome);
    const cleaned = buildCurrentDraft();
    setSaving(true);
    try {
      const next: Record<string, Operacional> = { ...(workspace.operacionais ?? {}) };
      if (selectedKey && selectedKey !== key && next[selectedKey]) {
        delete next[selectedKey];
      }
      next[key] = cleaned;
      await onSaveOperacionais(next);
      setSelectedKey(key);
      setDraftKey(key);
      setDraft(cleaned);
      setStressAlerts(localStressChecks(cleaned));
      notify(`Operacional ${key} salvo.`, 'ok');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrent = async () => {
    if (!selectedKey) return;
    const next: Record<string, Operacional> = { ...(workspace.operacionais ?? {}) };
    delete next[selectedKey];
    setSaving(true);
    try {
      await onSaveOperacionais(next);
      const rem = Object.keys(next);
      if (rem.length) {
        syncFromKey(rem[0], next);
      } else {
        setSelectedKey('');
        setDraftKey('');
        setDraft(emptyOperacional());
        setVetosText('');
        setArmadilhasText('');
      }
      notify(`Operacional ${selectedKey} removido.`, 'ok');
    } finally {
      setSaving(false);
    }
  };

  const handleNewBlank = () => {
    const fresh = emptyOperacional('Novo Operacional');
    setSelectedKey('');
    setDraftKey('NOVO_OP');
    setDraft(fresh);
    setVetosText(fresh.vetos.join('\n'));
    setArmadilhasText(fresh.armadilhas.join(', '));
    setStressAlerts(localStressChecks(fresh));
    setAiReview(null);
  };

  const handleUpdateMotivador = (idx: number, patch: Partial<Motivador>) => {
    setDraft((prev) => ({
      ...prev,
      motivadores: prev.motivadores.map((m, i) => (i === idx ? { ...m, ...patch } : m)),
    }));
  };

  const handleAddMotivador = () => {
    setDraft((prev) => ({
      ...prev,
      motivadores: [...prev.motivadores, { id: makeSafeId('mot'), texto: '', obrigatorio: false }],
    }));
  };

  const handleRemoveMotivador = (idx: number) => {
    setDraft((prev) => ({
      ...prev,
      motivadores: prev.motivadores.filter((_, i) => i !== idx),
    }));
  };

  const handleRunStressTest = async () => {
    const current = buildCurrentDraft();
    setStressAlerts(localStressChecks(current));
    setStressLoading(true);
    setAiReview(null);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/ai/architect/stress-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ opDraft: current, workspace }),
      });
      const data = (await resp.json()) as { error?: string; review?: AiStressReview };
      if (!resp.ok) throw new Error(data.error || 'Falha no teste de estresse com IA.');
      setAiReview(data.review ?? null);
      notify('Teste de estresse concluído.', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao executar teste de estresse.', 'err');
    } finally {
      setStressLoading(false);
    }
  };

  const applyPlaybookToWorkspace = async (rawKey: string, opData: Operacional) => {
    const key = slugKey(rawKey || opData.nome);
    const next: Record<string, Operacional> = { ...(workspace.operacionais ?? {}), [key]: opData };
    setSaving(true);
    try {
      await onSaveOperacionais(next);
      syncFromKey(key, next);
      setArchOpen(false);
      notify(`Playbook ${key} adicionado ao workspace.`, 'ok');
    } finally {
      setSaving(false);
    }
  };

  const handleFinishWizard = async () => {
    const obr = wizMotObr
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((texto) => ({ id: makeSafeId('mot'), texto, obrigatorio: true }));
    const ext = wizMotExt
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((texto) => ({ id: makeSafeId('mot'), texto, obrigatorio: false }));
    const op: Operacional = {
      nome: wizNome.trim() || 'Operacional Guiado',
      duracao_esperada_seg: Math.max(15, Number(wizDur) || 180),
      permite_adicao: wizAdicao,
      ritmo_voz_gestao: wizRitmo,
      motivadores: [...obr, ...ext],
      vetos: wizVetos
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      perguntas: {
        entrada_tecnica: wizPergEnt.trim() || 'Todos os critérios obrigatórios estão confirmados?',
        tempo_estourado: `Passou de ${Math.round((Number(wizDur) || 180) / 60 * 10) / 10} min sem evolução. A tese ainda existe?`,
        mudanca_lado: 'Houve alteração de mão — prevista na regra?',
        pos_trade_comportamento: 'Respeitou entrada, stop e vetos?',
        pos_trade_sentimento: 'Como você está se sentindo após sair?',
      },
      armadilhas: wizArmadilhas
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    await applyPlaybookToWorkspace(op.nome, op);
    setWizStep(0);
    setWizNome('');
    setWizMotObr('');
    setWizMotExt('');
    setWizVetos('');
    setWizArmadilhas('');
    setWizPergEnt('');
  };

  const startVoiceRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        const reader = new FileReader();
        reader.onload = () => setAudioDataUrl(String(reader.result));
        reader.readAsDataURL(blob);
      };
      mediaRecRef.current = rec;
      rec.start();
      setRecording(true);
      setRecSeconds(0);
      setAudioDataUrl(null);
      recTimerRef.current = window.setInterval(() => {
        setRecSeconds((s) => {
          if (s + 1 >= 60) {
            stopVoiceRecording();
            return 60;
          }
          return s + 1;
        });
      }, 1000);
    } catch (err) {
      notify(err instanceof Error ? `Microfone indisponível: ${err.message}` : 'Não foi possível acessar o microfone.', 'err');
    }
  };

  const stopVoiceRecording = () => {
    if (recTimerRef.current) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = null;
    }
    if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
      mediaRecRef.current.stop();
    }
    setRecording(false);
  };

  const handleRunDictate = async () => {
    if (!audioDataUrl && !dictText.trim()) {
      notify('Grave um áudio ou descreva o operacional em texto.', 'warn');
      return;
    }
    setDictLoading(true);
    setDictResult(null);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/ai/architect/dictate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ audioDataUrl, textInput: dictText, workspace }),
      });
      const data = (await resp.json()) as {
        error?: string;
        codigo?: string;
        transcricao?: string;
        operacional?: Operacional;
        observacoes_mentor?: string[];
      };
      if (!resp.ok) throw new Error(data.error || 'Falha ao estruturar operacional.');
      if (data.operacional) {
        setDictResult({
          codigo: data.codigo || 'NOVO_OP',
          transcricao: data.transcricao || '',
          operacional: data.operacional,
          observacoes_mentor: data.observacoes_mentor ?? [],
        });
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao processar ditado.', 'err');
    } finally {
      setDictLoading(false);
    }
  };

  const handleRunDiscover = async () => {
    setDiscLoading(true);
    setDiscResult(null);
    try {
      const summary = operations.slice(0, 40).map((op) => ({
        data: op.started_at,
        kind: op.kind,
        operacional: op.operacional,
        lado: op.corretora?.lado || op.side_visual,
        res_liquido: op.corretora?.res_liquido ?? null,
        res_pontos: op.corretora?.res_pontos ?? null,
        boa_operacao: op.ficha?.boa_operacao ?? null,
        emocional: op.ficha?.emocional ?? null,
        sentimentos: op.ficha?.sentimentos ?? [],
        poi: op.ficha?.ponto_interesse ?? [],
        nota: (op.nota || '').slice(0, 140),
      }));
      const authHeaders = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/ai/architect/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ tradesSummary: summary, workspace }),
      });
      const data = (await resp.json()) as typeof discResult & { error?: string };
      if (!resp.ok) throw new Error(data?.error || 'Falha na descoberta de padrão.');
      setDiscResult(data);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao analisar histórico.', 'err');
    } finally {
      setDiscLoading(false);
    }
  };

  const openArchitect = (door: ArchitectDoor) => {
    setArchDoor(door);
    setArchOpen(true);
  };

  const wizTitles = [
    '1. Nome e ritmo do trade',
    '2. Motivadores obrigatórios (máx. 3)',
    '3. Critérios extras (opcional)',
    '4. Vetos (quando NÃO operar)',
    '5. Armadilhas comportamentais',
    '6. Pergunta cirúrgica de entrada',
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold tracking-tight">Operacionais & Arquiteto</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Cadastre seus playbooks com motivadores, vetos e perguntas de gestão, ou use o Arquiteto com IA.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openArchitect('wizard')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3.5 py-2 text-xs font-bold hover:opacity-90 transition"
          >
            <Wand2 className="w-3.5 h-3.5" />
            Abrir Arquiteto (4 modos)
          </button>
          <button
            type="button"
            onClick={handleNewBlank}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#11161E] px-3 py-2 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 transition"
          >
            <Plus className="w-3.5 h-3.5" />
            Novo em Branco
          </button>
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Sidebar list */}
        <aside className="lg:col-span-4 xl:col-span-3 space-y-2.5">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-3 space-y-1.5">
            <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Cadastrados ({opKeys.length})
            </div>
            {opKeys.length === 0 ? (
              <div className="px-2 py-4 text-xs text-slate-500">
                Nenhum operacional cadastrado ainda. Importe da biblioteca ou crie pelo Arquiteto.
              </div>
            ) : (
              opKeys.map((k) => {
                const op = opsMap[k];
                const obrCount = (op.motivadores ?? []).filter((m) => m.obrigatorio).length;
                const active = selectedKey === k;
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => syncFromKey(k, opsMap)}
                    className={`w-full text-left rounded-lg px-3 py-2.5 transition border ${
                      active
                        ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-transparent hover:bg-slate-100 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <div className="text-xs font-bold truncate">{op.nome}</div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 tabular-nums">
                      <span className="truncate">{k}</span>
                      <span>{obrCount} obr · {op.duracao_esperada_seg}s</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-3 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 px-1">
              Atalhos do Arquiteto
            </div>
            {[
              { id: 'library' as ArchitectDoor, icon: BookOpen, label: 'Biblioteca (E-book WDO / CME)' },
              { id: 'dictate' as ArchitectDoor, icon: Mic, label: 'Ditar por Voz (60s) ou Texto' },
              { id: 'discover' as ArchitectDoor, icon: Compass, label: 'Descobrir pelo Meu Histórico' },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openArchitect(item.id)}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition text-left"
                >
                  <Icon className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </aside>

        {/* Editor */}
        <section className="lg:col-span-8 xl:col-span-9 space-y-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-slate-800">
              <div className="text-sm font-bold">
                {selectedKey ? `Editando: ${selectedKey}` : 'Novo Operacional'}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleRunStressTest()}
                  disabled={stressLoading}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300 px-3 py-1.5 text-xs font-semibold hover:bg-amber-500/20 disabled:opacity-50 transition"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {stressLoading ? 'Testando com IA...' : 'Teste de Estresse (IA)'}
                </button>
                {selectedKey && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteCurrent()}
                    disabled={saving}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 text-rose-600 dark:text-rose-400 px-3 py-1.5 text-xs font-semibold hover:bg-rose-500/10 transition"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Excluir
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSaveCurrent()}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-1.5 text-xs font-bold hover:opacity-90 disabled:opacity-50 transition"
                >
                  <Save className="w-3.5 h-3.5" />
                  {saving ? 'Salvando...' : 'Salvar Operacional'}
                </button>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Código (ID)
                <input
                  value={draftKey}
                  onChange={(e) => setDraftKey(e.target.value.toUpperCase())}
                  placeholder="ex: PULLBACK"
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block sm:col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
                Nome do Operacional
                <input
                  value={draft.nome}
                  onChange={(e) => setDraft((p) => ({ ...p, nome: e.target.value }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                />
              </label>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Duração esperada (s)
                <input
                  type="number"
                  min={15}
                  value={draft.duracao_esperada_seg}
                  onChange={(e) => setDraft((p) => ({ ...p, duracao_esperada_seg: Number(e.target.value) || 60 }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </label>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Ritmo de voz no Modo Gestão
                <select
                  value={draft.ritmo_voz_gestao}
                  onChange={(e) => setDraft((p) => ({ ...p, ritmo_voz_gestao: e.target.value as RitmoVoz }))}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
                >
                  <option value="mudo">Mudo na entrada (scalp rápido)</option>
                  <option value="cirurgico">Cirúrgico (uma pergunta curta)</option>
                  <option value="ativo">Ativo (acompanhamento maior)</option>
                </select>
              </label>
              <label className="flex items-center gap-2.5 pt-5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.permite_adicao}
                  onChange={(e) => setDraft((p) => ({ ...p, permite_adicao: e.target.checked }))}
                  className="rounded border-slate-400 accent-emerald-500"
                />
                Permite adição de lote a favor do movimento
              </label>
            </div>

            {/* Motivadores */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Motivadores ({draft.motivadores.filter((m) => m.obrigatorio).length} obrigatórios)
                </h3>
                <button
                  type="button"
                  onClick={handleAddMotivador}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar motivador
                </button>
              </div>
              <div className="space-y-2">
                {draft.motivadores.map((mot, idx) => (
                  <div key={mot.id} className="flex items-center gap-2">
                    <input
                      value={mot.texto}
                      onChange={(e) => handleUpdateMotivador(idx, { texto: e.target.value })}
                      placeholder="Descreva um critério objetivo..."
                      className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm"
                    />
                    <label className="inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap cursor-pointer">
                      <input
                        type="checkbox"
                        checked={mot.obrigatorio}
                        onChange={(e) => handleUpdateMotivador(idx, { obrigatorio: e.target.checked })}
                        className="accent-emerald-500"
                      />
                      Obrig.
                    </label>
                    <button
                      type="button"
                      onClick={() => handleRemoveMotivador(idx)}
                      aria-label="Remover motivador"
                      className="p-1.5 text-slate-400 hover:text-rose-500"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Vetos — quando NÃO operar (1 por linha)
                <textarea
                  value={vetosText}
                  onChange={(e) => setVetosText(e.target.value)}
                  rows={4}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2.5 text-sm"
                />
              </label>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                Armadilhas típicas (separadas por vírgula)
                <textarea
                  value={armadilhasText}
                  onChange={(e) => setArmadilhasText(e.target.value)}
                  rows={4}
                  placeholder="impulso, antecipacao, medio_contra"
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2.5 text-sm font-mono"
                />
              </label>
            </div>

            {/* Perguntas de gestão */}
            <div className="space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">Perguntas de Gestão</h3>
              <div className="grid sm:grid-cols-2 gap-3">
                {(
                  [
                    ['entrada_tecnica', 'Na entrada técnica'],
                    ['tempo_estourado', 'Quando estoura o tempo'],
                    ['mudanca_lado', 'Se mudar lado / lote'],
                    ['pos_trade_comportamento', 'Pós-trade (comportamento)'],
                    ['pos_trade_sentimento', 'Pós-trade (sentimento)'],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className={`block text-xs font-medium text-slate-600 dark:text-slate-400 ${field === 'pos_trade_sentimento' ? 'sm:col-span-2' : ''}`}>
                    {label}
                    <input
                      value={draft.perguntas?.[field] ?? ''}
                      onChange={(e) =>
                        setDraft((p) => ({
                          ...p,
                          perguntas: { ...p.perguntas, [field]: e.target.value },
                        }))
                      }
                      className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>

          {/* Stress test results */}
          {(stressAlerts.length > 0 || aiReview) && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Diagnóstico de Estrutura & Teste de Estresse
              </div>
              <div className="space-y-1.5">
                {stressAlerts.map((a, i) => (
                  <div
                    key={i}
                    className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${
                      a.nivel === 'erro'
                        ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                        : a.nivel === 'aviso'
                          ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300'
                          : a.nivel === 'ok'
                            ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : 'bg-slate-100 dark:bg-slate-800/80 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {a.nivel === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : a.nivel === 'erro' ? (
                      <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{a.msg}</span>
                  </div>
                ))}
              </div>

              {aiReview && (
                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-bold">
                      Parecer do Mentor IA · Nota de clareza:{' '}
                      <span className="font-mono text-emerald-600 dark:text-emerald-400">
                        {aiReview.nota_clareza_0_10 ?? '—'}/10
                      </span>
                    </div>
                    {aiReview.versao_refinada && (
                      <button
                        type="button"
                        onClick={() => {
                          const ref = aiReview.versao_refinada!;
                          setDraft(ref);
                          setVetosText((ref.vetos ?? []).join('\n'));
                          setArmadilhasText((ref.armadilhas ?? []).join(', '));
                          notify('Versão refinada carregada no editor. Clique em Salvar para confirmar.', 'ok');
                        }}
                        className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3 py-1.5 text-xs font-bold hover:opacity-90"
                      >
                        Aplicar Versão Refinada
                      </button>
                    )}
                  </div>
                  <div className="grid sm:grid-cols-2 gap-3 text-xs">
                    <div className="rounded-lg bg-emerald-500/5 border border-emerald-500/20 p-3 space-y-1">
                      <div className="font-bold text-emerald-700 dark:text-emerald-300">Pontos fortes</div>
                      {(aiReview.pontos_fortes ?? []).map((p, i) => (
                        <div key={i}>• {p}</div>
                      ))}
                    </div>
                    <div className="rounded-lg bg-rose-500/5 border border-rose-500/20 p-3 space-y-1">
                      <div className="font-bold text-rose-700 dark:text-rose-300">Furos ou riscos</div>
                      {(aiReview.furos_ou_riscos ?? []).map((p, i) => (
                        <div key={i}>• {p}</div>
                      ))}
                    </div>
                  </div>
                  {aiReview.sugestao_pergunta_gestao && (
                    <div className="text-xs text-slate-600 dark:text-slate-400">
                      <span className="font-semibold text-slate-900 dark:text-slate-200">Pergunta sugerida:</span>{' '}
                      “{aiReview.sugestao_pergunta_gestao}”
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* 4-door Architect modal */}
      {archOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
          <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#11161E] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="text-sm font-bold flex items-center gap-2">
                <Wand2 className="w-4 h-4 text-emerald-500" />
                Arquiteto de Operacionais
              </div>
              <button
                type="button"
                onClick={() => setArchOpen(false)}
                aria-label="Fechar arquiteto"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 pt-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-1">
              {(
                [
                  ['wizard', '1. Assistente (6 passos)'],
                  ['dictate', '2. Ditado por Voz / Texto'],
                  ['library', '3. Biblioteca Pronta'],
                  ['discover', '4. Descobrir pelo Histórico'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setArchDoor(id)}
                  className={`px-3 py-2 text-xs font-semibold border-b-2 transition ${
                    archDoor === id
                      ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="p-5 overflow-y-auto space-y-4">
              {archDoor === 'wizard' && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">{wizTitles[wizStep]}</span>
                    <span className="font-mono tabular-nums">Passo {wizStep + 1} / 6</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-emerald-500 transition-all"
                      style={{ width: `${((wizStep + 1) / 6) * 100}%` }}
                    />
                  </div>

                  {wizStep === 0 && (
                    <div className="grid sm:grid-cols-2 gap-3">
                      <label className="block sm:col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
                        Nome do operacional
                        <input
                          value={wizNome}
                          onChange={(e) => setWizNome(e.target.value)}
                          placeholder="Ex: Pullback na VWAP com Absorção"
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                        />
                      </label>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                        Duração média esperada (segundos)
                        <input
                          type="number"
                          min={15}
                          value={wizDur}
                          onChange={(e) => setWizDur(Number(e.target.value) || 180)}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
                        />
                      </label>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                        Ritmo de gestão ao vivo
                        <select
                          value={wizRitmo}
                          onChange={(e) => setWizRitmo(e.target.value as RitmoVoz)}
                          className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 py-2 text-sm"
                        >
                          <option value="mudo">Mudo na entrada</option>
                          <option value="cirurgico">Cirúrgico</option>
                          <option value="ativo">Ativo</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-2 text-xs font-medium sm:col-span-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wizAdicao}
                          onChange={(e) => setWizAdicao(e.target.checked)}
                          className="accent-emerald-500"
                        />
                        Permite adição de contratos a favor da posição
                      </label>
                    </div>
                  )}
                  {wizStep === 1 && (
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                      Liste de 2 a 3 critérios obrigatórios para o clique ser válido (1 por linha)
                      <textarea
                        value={wizMotObr}
                        onChange={(e) => setWizMotObr(e.target.value)}
                        rows={5}
                        placeholder="Tendência clara no diário&#10;Retorno até VWAP ou POC&#10;Absorção clara no book/VAP"
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-3 text-sm"
                      />
                    </label>
                  )}
                  {wizStep === 2 && (
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                      Confluências extras que aumentam a convicção, mas não são obrigatórias (1 por linha)
                      <textarea
                        value={wizMotExt}
                        onChange={(e) => setWizMotExt(e.target.value)}
                        rows={4}
                        placeholder="DXY alinhado&#10;DI1FUT virando a favor"
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-3 text-sm"
                      />
                    </label>
                  )}
                  {wizStep === 3 && (
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                      Regras de bloqueio — quando está proibido clicar (1 por linha)
                      <textarea
                        value={wizVetos}
                        onChange={(e) => setWizVetos(e.target.value)}
                        rows={4}
                        placeholder="Não operar contra o macro&#10;Não entrar no meio do caixote"
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-3 text-sm"
                      />
                    </label>
                  )}
                  {wizStep === 4 && (
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                      Armadilhas comportamentais comuns neste setup (separadas por vírgula)
                      <input
                        value={wizArmadilhas}
                        onChange={(e) => setWizArmadilhas(e.target.value)}
                        placeholder="antecipacao, impulso, medalha_de_prata"
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm font-mono"
                      />
                    </label>
                  )}
                  {wizStep === 5 && (
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                      Pergunta curta para validar sua entrada em 2 segundos
                      <input
                        value={wizPergEnt}
                        onChange={(e) => setWizPergEnt(e.target.value)}
                        placeholder="Absorção confirmou ou você está antecipando?"
                        className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-sm"
                      />
                    </label>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={() => setWizStep((s) => Math.max(0, s - 1))}
                      disabled={wizStep === 0}
                      className="rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                    >
                      Voltar
                    </button>
                    {wizStep < 5 ? (
                      <button
                        type="button"
                        onClick={() => setWizStep((s) => Math.min(5, s + 1))}
                        className="rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold"
                      >
                        Próximo Passo
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleFinishWizard()}
                        disabled={saving}
                        className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold disabled:opacity-50"
                      >
                        Criar Operacional
                      </button>
                    )}
                  </div>
                </div>
              )}

              {archDoor === 'dictate' && (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Explique seu operacional como se falasse com um mentor (até 60s de áudio pelo navegador e/ou texto).
                    A IA estrutura no máximo 3 motivadores obrigatórios, vetos e perguntas.
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    {!recording ? (
                      <button
                        type="button"
                        onClick={() => void startVoiceRecording()}
                        className="inline-flex items-center gap-2 rounded-lg bg-rose-600 text-white px-4 py-2 text-xs font-bold hover:opacity-90"
                      >
                        <Mic className="w-4 h-4" />
                        Gravar Áudio (até 60s)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={stopVoiceRecording}
                        className="inline-flex items-center gap-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold"
                      >
                        <Square className="w-3.5 h-3.5" />
                        Parar gravação ({recSeconds}s / 60s)
                      </button>
                    )}
                    {audioDataUrl && (
                      <span className="text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
                        Áudio gravado pronto para envio ({recSeconds}s)
                      </span>
                    )}
                  </div>
                  <textarea
                    value={dictText}
                    onChange={(e) => setDictText(e.target.value)}
                    rows={4}
                    placeholder="Ou escreva aqui: Eu só entro no WDO quando o preço retorna na VWAP com DXY alinhado e absorção no VAP..."
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-3 text-sm"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => void handleRunDictate()}
                      disabled={dictLoading}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold disabled:opacity-50"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      {dictLoading ? 'Estruturando com IA...' : 'Estruturar Operacional'}
                    </button>
                  </div>
                  {dictResult && (
                    <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold">{dictResult.operacional.nome}</div>
                          <div className="text-xs font-mono text-slate-500">{dictResult.codigo}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void applyPlaybookToWorkspace(dictResult.codigo, dictResult.operacional)}
                          className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3.5 py-1.5 text-xs font-bold"
                        >
                          Salvar no Workspace
                        </button>
                      </div>
                      {dictResult.transcricao && (
                        <p className="text-xs text-slate-600 dark:text-slate-400 italic">“{dictResult.transcricao}”</p>
                      )}
                      {dictResult.observacoes_mentor.length > 0 && (
                        <div className="text-xs text-amber-700 dark:text-amber-300 space-y-0.5">
                          {dictResult.observacoes_mentor.map((obs, i) => (
                            <div key={i}>• {obs}</div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {archDoor === 'library' && (
                <div className="grid sm:grid-cols-2 gap-3">
                  {PLAYBOOK_LIBRARY.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                          {item.market} · {item.key}
                        </div>
                        <div className="text-sm font-bold mt-0.5">{item.op.nome}</div>
                        <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">{item.desc}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void applyPlaybookToWorkspace(item.key, JSON.parse(JSON.stringify(item.op)))}
                        disabled={saving}
                        className="self-start rounded-lg bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950 px-3 py-1.5 text-xs font-bold hover:opacity-90 disabled:opacity-50"
                      >
                        Importar para o Workspace
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {archDoor === 'discover' && (
                <div className="space-y-4">
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Analisa suas últimas 40 operações registradas neste workspace ({operations.length} no total) para propor
                    o operacional com maior vantagem estatística e comportamental.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleRunDiscover()}
                    disabled={discLoading}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold disabled:opacity-50"
                  >
                    <Compass className="w-4 h-4" />
                    {discLoading ? 'Analisando histórico...' : 'Descobrir Meu Padrão com IA'}
                  </button>
                  {discResult && (
                    <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-4 space-y-2.5 text-xs">
                      {discResult.insuficiente ? (
                        <p className="text-amber-700 dark:text-amber-300 font-medium">{discResult.mensagem}</p>
                      ) : (
                        <>
                          <div className="font-bold text-sm">{discResult.operacional?.nome}</div>
                          <p className="text-slate-600 dark:text-slate-300">{discResult.diagnostico}</p>
                          {discResult.aviso_amostra && (
                            <p className="text-amber-700 dark:text-amber-300">{discResult.aviso_amostra}</p>
                          )}
                          {discResult.operacional && (
                            <button
                              type="button"
                              onClick={() =>
                                void applyPlaybookToWorkspace(discResult.codigo || 'DESCOBERTO', discResult.operacional!)
                              }
                              className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3.5 py-1.5 text-xs font-bold"
                            >
                              Adicionar ao Workspace
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
