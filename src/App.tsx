import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  BookOpenCheck,
  Download,
  Film,
  Layers,
  ListChecks,
  LogOut,
  Moon,
  Plus,
  Radio,
  RefreshCw,
  Settings,
  Sun,
  UploadCloud,
} from 'lucide-react';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { db, ensureFirestoreOnline, formatFirestoreErrorForUser, getFirebaseAuthHeaders } from './firebase.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { AuthProvider, useAuth } from './contexts/AuthContext.tsx';
import { LoginScreen } from './components/LoginScreen.tsx';
import { DesktopAuthHandoff } from './components/DesktopAuthHandoff.tsx';
import { AoVivoView } from './components/AoVivoView.tsx';
import { AnalyticsView } from './components/AnalyticsView.tsx';
import { OperationsView } from './components/OperationsView.tsx';
import { ReplaysView } from './components/ReplaysView.tsx';
import { OperacionaisView } from './components/OperacionaisView.tsx';
import { WorkspacesView } from './components/WorkspacesView.tsx';
import { AjustesView } from './components/AjustesView.tsx';
import { EditOpModal, ImportModal, ManualOpModal } from './components/Modals.tsx';
import { deleteTradeKeyframes, getTradeKeyframes } from './services/keyframeStore.ts';
import { deleteTradeVideo } from './services/videoStore.ts';
import { mergeAiIntoFicha } from './utils/postTradeWorkflow.ts';
import {
  buildWorkspaceFromTemplate,
  createCheckin,
  createOperation,
  deleteOperation,
  deleteOperationsBatch,
  deleteWorkspaceDoc,
  listCheckins,
  listOperations,
  listWorkspaces,
  saveExecution,
  saveNewWorkspace,
  seedDemoOperationsForWorkspace,
  setActiveWorkspacePref,
  updateOperation,
  updateWorkspaceDoc,
} from './services/firestoreService.ts';
import type {
  Checkin,
  ExecutionRow,
  Operacional,
  Operation,
  TabId,
  ThemeMode,
  Workspace,
} from './types/diario.ts';
import { makeSafeId, reconcileExecutions } from './utils/tradingMath.ts';
import { canUpgradeAuditSource, type ProfitAuditSource } from './utils/profitAudit.ts';
import { getDesktopApi, isDesktopApp, parseDesktopAuthHandoffParams, type DesktopUpdateState } from './utils/desktopBridge.ts';

const NAV_TABS: Array<{ id: TabId; label: string; icon: typeof Radio; shortcut: string }> = [
  { id: 'live', label: 'Ao Vivo', icon: Radio, shortcut: 'Alt+1' },
  { id: 'analytics', label: 'Painel', icon: BarChart3, shortcut: 'Alt+2' },
  { id: 'operations', label: 'Operações', icon: ListChecks, shortcut: 'Alt+3' },
  { id: 'replays', label: 'Replays', icon: Film, shortcut: 'Alt+4' },
  { id: 'ops', label: 'Operacionais', icon: BookOpenCheck, shortcut: 'Alt+5' },
  { id: 'ws', label: 'Workspaces', icon: Layers, shortcut: 'Alt+6' },
  { id: 'ajustes', label: 'Ajustes', icon: Settings, shortcut: 'Alt+7' },
];

function DiarioVivoShell() {
  const { user, authReady, logout } = useAuth();
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem('diariovivo:theme');
    return saved === 'light' ? 'light' : 'dark';
  });

  const desktopMode = isDesktopApp();
  const visibleTabs = desktopMode ? NAV_TABS : NAV_TABS.filter((t) => t.id !== 'live');
  const [tab, setTab] = useState<TabId>('analytics');
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWsId, setActiveWsId] = useState<string>('');
  const [operations, setOperations] = useState<Operation[]>([]);
  const [checkins, setCheckins] = useState<Checkin[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const [importOpen, setImportOpen] = useState(false);
  const [importInitialTab, setImportInitialTab] = useState<'print' | 'csv'>('print');
  const [manualOpen, setManualOpen] = useState(false);
  const [editingOp, setEditingOp] = useState<Operation | null>(null);
  const [selectedReplayId, setSelectedReplayId] = useState<string | null>(null);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const [clearingDemo, setClearingDemo] = useState(false);

  const [toast, setToast] = useState<{ msg: string; tone: 'ok' | 'err' | 'warn' } | null>(null);
  const [desktopUpdate, setDesktopUpdate] = useState<DesktopUpdateState | null>(null);
  const [dismissedUpdateVer, setDismissedUpdateVer] = useState<string>('');

  const notify = useCallback((msg: string, tone: 'ok' | 'err' | 'warn' = 'ok') => {
    setToast({ msg, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.msg === msg ? null : curr));
    }, 4200);
  }, []);

  useEffect(() => {
    const desktopApi = getDesktopApi();
    if (!desktopApi) return;
    let active = true;
    void desktopApi
      .getUpdateStatus()
      .then((st) => {
        if (active && st) setDesktopUpdate(st);
      })
      .catch(() => undefined);
    const unsub = desktopApi.onUpdateStatus((st) => {
      if (active) setDesktopUpdate(st);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    localStorage.setItem('diariovivo:theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!desktopMode && tab === 'live') {
      setTab('analytics');
    }
  }, [desktopMode, tab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key >= '1' && e.key <= '7') {
        const idx = Number(e.key) - 1;
        if (visibleTabs[idx]) {
          e.preventDefault();
          setTab(visibleTabs[idx].id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleTabs]);

  const toggleTheme = async () => {
    const next: ThemeMode = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (user) {
      try {
        const ref = doc(db, 'users', user.uid);
        const snap = await getDoc(ref);
        if (!snap.exists()) {
          await setDoc(ref, {
            ownerId: user.uid,
            displayName: (user.displayName || user.email?.split('@')[0] || 'Trader').slice(0, 120),
            email: (user.email || '').slice(0, 200),
            activeWorkspaceId: activeWsId || null,
            theme: next,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          await updateDoc(ref, {
            theme: next,
            updatedAt: serverTimestamp(),
          });
        }
      } catch {
        // Non-blocking theme preference sync
      }
    }
  };

  const [loadingStalled, setLoadingStalled] = useState(false);

  const loadWorkspaceData = useCallback(async (uid: string, wsId: string) => {
    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const t = window.setTimeout(() => reject(new Error(`Tempo esgotado ao carregar ${label}. Verifique sua internet e tente novamente.`)), ms);
        p.then(
          (val) => {
            window.clearTimeout(t);
            resolve(val);
          },
          (err) => {
            window.clearTimeout(t);
            reject(err);
          }
        );
      });
    const [ops, chks] = await withTimeout(
      Promise.all([listOperations(uid, wsId), listCheckins(uid, wsId)]),
      14_000,
      'operações do workspace'
    );
    setOperations(ops);
    setCheckins(chks);
    setSelectedReplayId((prev) => (prev && ops.some((o) => o.id === prev) ? prev : ops[0]?.id ?? null));
  }, []);

  useEffect(() => {
    const onOnline = () => {
      if (connectionError) {
        void ensureFirestoreOnline().then(() => setRetryNonce((n) => n + 1));
      }
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [connectionError]);

  useEffect(() => {
    if (!authReady) return;
    if (!user) {
      setWorkspaces([]);
      setActiveWsId('');
      setOperations([]);
      setCheckins([]);
      setWorkspaceReady(false);
      setConnectionError(null);
      setLoadingStalled(false);
      return;
    }

    let cancelled = false;
    const stallTimer = window.setTimeout(() => {
      if (!cancelled) setLoadingStalled(true);
    }, 6000);

    const withTimeout = <T,>(p: Promise<T>, ms: number, label: string): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const t = window.setTimeout(
          () => reject(new Error(`Tempo esgotado ao carregar ${label}. Clique em "Tentar novamente".`)),
          ms
        );
        p.then(
          (val) => {
            window.clearTimeout(t);
            resolve(val);
          },
          (err) => {
            window.clearTimeout(t);
            reject(err);
          }
        );
      });

    const bootstrap = async () => {
      setLoadingData(true);
      setWorkspaceReady(false);
      setConnectionError(null);
      setLoadingStalled(false);
      try {
        let wsList = await withTimeout(listWorkspaces(user.uid), 12_000, 'workspaces');
        if (wsList.length === 0) {
          const defaultWs = buildWorkspaceFromTemplate(user.uid, 'B3 Futuros (WDO/WIN)', 'b3_futuros', 'ws_b3_principal');
          const saved = await withTimeout(saveNewWorkspace(user.uid, defaultWs), 12_000, 'workspace padrão');
          wsList = [saved];
          await setActiveWorkspacePref(user.uid, saved.id).catch(() => undefined);
        }
        if (cancelled) return;
        const savedWsPref = localStorage.getItem(`diariovivo:ws:${user.uid}`);
        const initialWs = wsList.find((w) => w.id === savedWsPref)?.id ?? wsList[0].id;
        const [ops, chks] = await withTimeout(
          Promise.all([listOperations(user.uid, initialWs), listCheckins(user.uid, initialWs)]),
          14_000,
          'operações'
        );
        if (cancelled) return;
        setWorkspaces(wsList);
        setActiveWsId(initialWs);
        setOperations(ops);
        setCheckins(chks);
        setSelectedReplayId(ops[0]?.id ?? null);
        setWorkspaceReady(true);
        setLoadingStalled(false);
      } catch (err) {
        if (!cancelled) {
          const msg =
            err instanceof Error && err.message.startsWith('Tempo esgotado')
              ? err.message
              : formatFirestoreErrorForUser(err);
          setConnectionError(msg);
          notify(msg, 'err');
        }
      } finally {
        window.clearTimeout(stallTimer);
        if (!cancelled) setLoadingData(false);
      }
    };
    void bootstrap();
    return () => {
      cancelled = true;
      window.clearTimeout(stallTimer);
    };
  }, [authReady, user, notify, retryNonce]);

  const activeWorkspace = workspaces.find((w) => w.id === activeWsId) ?? workspaces[0];

  const handleSwitchWorkspace = async (wsId: string) => {
    if (!user || wsId === activeWsId) return;
    setActiveWsId(wsId);
    localStorage.setItem(`diariovivo:ws:${user.uid}`, wsId);
    setLoadingData(true);
    setWorkspaceReady(false);
    setConnectionError(null);
    setLoadingStalled(false);
    try {
      await loadWorkspaceData(user.uid, wsId);
      await setActiveWorkspacePref(user.uid, wsId).catch(() => undefined);
      setWorkspaceReady(true);
    } catch (err) {
      const msg =
        err instanceof Error && err.message.startsWith('Tempo esgotado')
          ? err.message
          : formatFirestoreErrorForUser(err);
      setConnectionError(msg);
      notify(msg, 'err');
    } finally {
      setLoadingData(false);
    }
  };

  const handleCreateWorkspace = async (name: string, templateId: string) => {
    if (!user) return;
    const draft = buildWorkspaceFromTemplate(user.uid, name, templateId);
    const saved = await saveNewWorkspace(user.uid, draft);
    setWorkspaces((prev) => [...prev, saved]);
    await handleSwitchWorkspace(saved.id);
    notify(`Workspace "${saved.name}" criado.`, 'ok');
  };

  const handleUpdateWorkspace = async (wsId: string, patch: Partial<Workspace>) => {
    if (!user) return;
    await updateWorkspaceDoc(user.uid, wsId, patch);
    setWorkspaces((prev) => prev.map((w) => (w.id === wsId ? { ...w, ...patch } : w)));
  };

  const handleDeleteWorkspace = async (wsId: string) => {
    if (!user || workspaces.length <= 1) return;
    await deleteWorkspaceDoc(user.uid, wsId);
    const rem = workspaces.filter((w) => w.id !== wsId);
    setWorkspaces(rem);
    if (activeWsId === wsId) {
      await handleSwitchWorkspace(rem[0].id);
    }
    notify('Workspace excluído.', 'ok');
  };

  const handleSaveOperacionais = async (nextOps: Record<string, Operacional>) => {
    if (!activeWorkspace) return;
    await handleUpdateWorkspace(activeWorkspace.id, { operacionais: nextOps });
  };

  const handleCreateOperation = async (
    op: Omit<Operation, 'ownerId' | 'createdAt' | 'updatedAt'>
  ): Promise<Operation | undefined> => {
    if (!user) return undefined;
    const optimisticOp: Operation = {
      ...op,
      id: op.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || makeSafeId('op'),
      ownerId: user.uid,
    };
    setOperations((prev) =>
      [optimisticOp, ...prev.filter((o) => o.id !== optimisticOp.id)].sort((a, b) =>
        (b.started_at || '').localeCompare(a.started_at || '')
      )
    );
    try {
      const created = await createOperation(user.uid, { ...op, id: optimisticOp.id });
      setOperations((prev) =>
        [created, ...prev.filter((o) => o.id !== optimisticOp.id && o.id !== created.id)].sort((a, b) =>
          (b.started_at || '').localeCompare(a.started_at || '')
        )
      );
      notify('Operação salva.', 'ok');
      return created;
    } catch (err) {
      setOperations((prev) => prev.filter((o) => o.id !== optimisticOp.id));
      notify(formatFirestoreErrorForUser(err), 'err');
      return undefined;
    }
  };

  const handleUpdateOperation = async (opId: string, patch: Partial<Operation>) => {
    if (!user) return;
    await updateOperation(user.uid, opId, patch);
    setOperations((prev) => prev.map((o) => (o.id === opId ? { ...o, ...patch } : o)));
    notify('Alterações salvas.', 'ok');
  };

  const handleDeleteOperation = async (opId: string) => {
    if (!user) return;
    await deleteOperation(user.uid, opId);
    void deleteTradeKeyframes(opId);
    void deleteTradeVideo(opId);
    setOperations((prev) => prev.filter((o) => o.id !== opId));
    notify('Operação excluída.', 'ok');
  };

  const handleCreateCheckin = async (chk: Omit<Checkin, 'ownerId' | 'createdAt'>) => {
    if (!user) return;
    await createCheckin(user.uid, chk);
    setCheckins((prev) => [{ ...chk, ownerId: user.uid }, ...prev].sort((a, b) => (b.date || '').localeCompare(a.date || '')));
    notify('Check-in registrado.', 'ok');
  };

  const handleSeedDemo = async () => {
    if (!user || !activeWorkspace) return;
    setSeedingDemo(true);
    try {
      const count = await seedDemoOperationsForWorkspace(user.uid, activeWorkspace.id);
      await loadWorkspaceData(user.uid, activeWorkspace.id);
      notify(`${count} operações de demonstração adicionadas.`, 'ok');
    } finally {
      setSeedingDemo(false);
    }
  };

  const handleClearDemoOperations = async () => {
    if (!user) return;
    const demoIds = operations.filter((o) => o.origem === 'DEMO').map((o) => o.id);
    if (demoIds.length === 0) return;
    setClearingDemo(true);
    try {
      await deleteOperationsBatch(user.uid, demoIds);
      setOperations((prev) => prev.filter((o) => o.origem !== 'DEMO'));
      notify(`${demoIds.length} operações demo removidas.`, 'ok');
    } catch (err) {
      notify(formatFirestoreErrorForUser(err), 'err');
    } finally {
      setClearingDemo(false);
    }
  };

  const handleAnalyzeWithAi = async (
    op: Operation,
    opts?: { includeKeyframes?: boolean; silent?: boolean }
  ): Promise<boolean> => {
    if (!user || !activeWorkspace) return false;
    if (!opts?.silent) setAnalyzingId(op.id);
    try {
      const latestOp = operations.find((item) => item.id === op.id) ?? op;
      const transcriptText = [
        latestOp.nota || '',
        ...(latestOp.live_transcript ?? []).map((t) => `[${t.time}] ${t.role}: ${t.text}`),
      ]
        .filter(Boolean)
        .join('\n');

      const includeKeyframes = opts?.includeKeyframes !== false;
      const keyframes = includeKeyframes ? await getTradeKeyframes(latestOp.id) : [];

      const authHeaders = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/ai/analyze-operation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({
          operation: latestOp,
          operacionais: activeWorkspace.operacionais ?? {},
          transcriptText,
          workspace: activeWorkspace,
          keyframes: keyframes.map((kf) => ({
            moment: kf.moment,
            label: kf.label,
            elapsedSec: kf.elapsedSec,
            pontos: kf.pontos,
            resultadoAberto: kf.resultadoAberto,
            imageDataUrl: kf.imageDataUrl,
          })),
        }),
      });
      const data = (await resp.json()) as { error?: string; analysis?: Operation['analysis'] };
      if (!resp.ok) throw new Error(data.error || 'Falha ao analisar operação com IA.');
      const analysis = data.analysis;
      if (analysis) {
        const mergedFicha = mergeAiIntoFicha(
          latestOp.ficha,
          analysis,
          typeof latestOp.ficha?.parcial === 'boolean' ? latestOp.ficha.parcial : undefined
        );
        const patch: Partial<Operation> = {
          analysis,
          ficha: mergedFicha,
        };
        if (!latestOp.operacional && analysis.operacional_detectado) {
          patch.operacional = analysis.operacional_detectado;
        }
        await handleUpdateOperation(latestOp.id, patch);
        if (!opts?.silent) {
          notify(
            keyframes.length > 0
              ? `Ficha preenchida e auditoria visual (${keyframes.length} prints) salva.`
              : 'Ficha preenchida e auditoria de IA salva.',
            'ok'
          );
        }
        return true;
      }
      return false;
    } catch (err) {
      if (!opts?.silent) {
        notify(err instanceof Error ? err.message : 'Erro ao analisar com IA.', 'err');
      }
      return false;
    } finally {
      if (!opts?.silent) setAnalyzingId(null);
    }
  };

  const handleCommitExecutions = async (
    rows: ExecutionRow[],
    options?: { onlyReconcile?: boolean; auditSource?: ProfitAuditSource }
  ): Promise<{ novas: number; casadas: number; replayCasadas: number }> => {
    if (!user || !activeWorkspace) return { novas: 0, casadas: 0, replayCasadas: 0 };
    const { matches, unmatched } = reconcileExecutions(rows, operations);
    const targetAuditSource: ProfitAuditSource = options?.auditSource ?? 'CORRETORA_PROFIT';
    let novas = 0;
    let replayCasadas = 0;

    for (const m of matches) {
      if (!canUpgradeAuditSource(m.op.ficha?.mep_men_origem, targetAuditSource)) {
        continue;
      }
      if (m.matchMode === 'REPLAY_SIGNATURE') replayCasadas++;
      const execRow: ExecutionRow = {
        ...m.exec,
        matched_op_id: m.op.id,
        match_diff_seg: m.diffSec,
      };
      await saveExecution(user.uid, activeWorkspace.id, execRow);

      const hasProfitMep = m.exec.mep != null && Number.isFinite(m.exec.mep);
      const hasProfitMen = m.exec.men != null && Number.isFinite(m.exec.men);
      const mergedFicha =
        hasProfitMep || hasProfitMen
          ? {
              ...(m.op.ficha ?? {}),
              mep: hasProfitMep ? m.exec.mep : m.op.ficha?.mep ?? null,
              men: hasProfitMen ? m.exec.men : m.op.ficha?.men ?? null,
              mep_men_origem: targetAuditSource,
            }
          : m.op.ficha;

      await updateOperation(user.uid, m.op.id, {
        corretora: {
          ...(m.op.corretora ?? {}),
          exec_id: m.exec.exec_id,
          ativo: m.exec.ativo,
          ativo_base: m.exec.ativo_base,
          lado: m.exec.lado,
          qtd: m.exec.qtd,
          opened_at: m.exec.opened_at ?? m.op.corretora?.opened_at ?? null,
          closed_at: m.exec.closed_at ?? m.op.corretora?.closed_at ?? null,
          preco_entrada: m.exec.preco_entrada ?? m.op.corretora?.preco_entrada ?? null,
          preco_saida: m.exec.preco_saida ?? m.op.corretora?.preco_saida ?? null,
          res_pontos: m.exec.res_pontos ?? m.op.corretora?.res_pontos ?? null,
          res_bruto: m.exec.res_bruto ?? m.op.corretora?.res_bruto ?? null,
          custos: m.exec.custos ?? m.op.corretora?.custos ?? null,
          res_liquido: m.exec.res_liquido ?? m.op.corretora?.res_liquido ?? null,
          match_diff_seg: m.diffSec,
        },
        ...(mergedFicha ? { ficha: mergedFicha } : {}),
      });
      novas++;
    }

    if (!options?.onlyReconcile) {
      const existingByExecId = new Set(
        operations.map((o) => o.corretora?.exec_id).filter((id): id is string => Boolean(id))
      );

      for (const u of unmatched) {
        await saveExecution(user.uid, activeWorkspace.id, u);
        if (existingByExecId.has(u.exec_id)) {
          continue;
        }
        const startedAt = u.opened_at || new Date().toISOString().slice(0, 19);
        await createOperation(user.uid, {
          id: makeSafeId('op'),
          workspaceId: activeWorkspace.id,
          kind: 'EXECUTADA',
          mode: activeWorkspace.default_mode || 'GESTAO',
          operacional: null,
          started_at: startedAt,
          ended_at: u.closed_at || startedAt,
          side_visual: u.lado,
          protocolo_verbal: false,
          lado_bateu: true,
          origem: u.origem || 'CSV_IMPORT',
          nota: '',
          corretora: {
            exec_id: u.exec_id,
            ativo: u.ativo,
            ativo_base: u.ativo_base,
            lado: u.lado,
            qtd: u.qtd,
            opened_at: u.opened_at,
            closed_at: u.closed_at,
            preco_entrada: u.preco_entrada,
            preco_saida: u.preco_saida,
            res_pontos: u.res_pontos,
            res_bruto: u.res_bruto,
            custos: u.custos,
            res_liquido: u.res_liquido,
          },
          ficha: {
            mep: u.mep ?? null,
            men: u.men ?? null,
            ...(u.mep != null || u.men != null ? { mep_men_origem: 'CORRETORA_PROFIT' } : {}),
          },
        });
        novas++;
      }
    }

    await loadWorkspaceData(user.uid, activeWorkspace.id);
    return { novas, casadas: matches.length, replayCasadas };
  };

  const handleRestoreBackupOps = async (opsList: Operation[]): Promise<number> => {
    if (!user || !activeWorkspace) return 0;
    let count = 0;
    for (const raw of opsList.slice(0, 150)) {
      await createOperation(user.uid, {
        id: makeSafeId('op'),
        workspaceId: activeWorkspace.id,
        kind: raw.kind || 'EXECUTADA',
        mode: raw.mode || activeWorkspace.default_mode || 'GESTAO',
        operacional: raw.operacional ?? null,
        started_at: raw.started_at || new Date().toISOString().slice(0, 19),
        ended_at: raw.ended_at ?? null,
        side_visual: raw.side_visual ?? null,
        protocolo_verbal: raw.protocolo_verbal ?? false,
        lado_bateu: raw.lado_bateu ?? true,
        origem: raw.origem || 'RESTORE',
        nota: raw.nota ?? '',
        library_tag: raw.library_tag ?? null,
        corretora: raw.corretora,
        ficha: raw.ficha,
        analysis: raw.analysis,
        live_transcript: raw.live_transcript,
      });
      count++;
    }
    await loadWorkspaceData(user.uid, activeWorkspace.id);
    return count;
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F14] text-slate-500 flex items-center justify-center text-sm">
        Carregando Diário Vivo...
      </div>
    );
  }

  if (!user) {
    return <LoginScreen />;
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#0B0F14] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800/90 bg-white/95 dark:bg-[#0D1219]/95 backdrop-blur-xs">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
          {/* Zone 1: Brand + Workspace Selector */}
          <div className="flex items-center gap-3 min-w-0 shrink-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 font-extrabold text-xs flex items-center justify-center shrink-0">
              DV
            </div>
            <div className="hidden sm:block min-w-0">
              <div className="text-sm font-bold leading-none whitespace-nowrap">Diário Vivo</div>
              {workspaces.length > 0 && (
                <select
                  aria-label="Workspace ativo"
                  value={activeWsId}
                  onChange={(e) => void handleSwitchWorkspace(e.target.value)}
                  className="mt-0.5 text-[11px] leading-normal font-medium text-slate-500 dark:text-slate-400 bg-transparent border-0 py-0.5 px-0 focus:ring-0 cursor-pointer max-w-[190px] truncate"
                >
                  {workspaces.map((ws) => (
                    <option key={ws.id} value={ws.id} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                      {ws.name}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Zone 2: Horizontal Primary Navigation (desktop) */}
          <nav className="hidden lg:flex items-center gap-0.5 xl:gap-1 overflow-x-auto">
            {visibleTabs.map((item, idx) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  title={`${item.label} (Alt+${idx + 1})`}
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 xl:px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Quick Actions + Theme + User */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setImportOpen(true)}
              disabled={!activeWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Importar</span>
            </button>
            <button
              type="button"
              onClick={() => setManualOpen(true)}
              disabled={!activeWorkspace}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-2.5 py-1.5 text-xs font-bold hover:opacity-90 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Manual</span>
            </button>
            <button
              type="button"
              onClick={() => void toggleTheme()}
              aria-label="Alternar tema claro ou escuro"
              className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => void logout()}
              title={`Sair (${user.email ?? user.displayName ?? ''})`}
              aria-label="Sair"
              className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-500 hover:border-rose-500/40 shrink-0"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile / tablet horizontal nav strip */}
        <div className="lg:hidden border-t border-slate-200 dark:border-slate-800/80 overflow-x-auto">
          <div className="flex items-center gap-1 px-3 py-1.5 min-w-max">
            {visibleTabs.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold whitespace-nowrap ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : 'text-slate-600 dark:text-slate-400'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
      </header>

      {/* Desktop Auto-Update Banner */}
      {desktopUpdate &&
        (desktopUpdate.phase === 'available' ||
          desktopUpdate.phase === 'downloading' ||
          desktopUpdate.phase === 'downloaded') &&
        dismissedUpdateVer !== (desktopUpdate.latestVersion || desktopUpdate.phase) && (
          <div className="border-b border-emerald-500/30 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200">
            <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 text-emerald-600 dark:text-emerald-400 ${
                    desktopUpdate.phase === 'downloading' ? 'animate-spin' : ''
                  }`}
                />
                {desktopUpdate.phase === 'available' && (
                  <span>
                    Nova versão do <strong>Diário Vivo Desktop (v{desktopUpdate.latestVersion})</strong> disponível.
                  </span>
                )}
                {desktopUpdate.phase === 'downloading' && (
                  <span>
                    Baixando atualização <strong>v{desktopUpdate.latestVersion}</strong> (
                    {Math.round(desktopUpdate.percent ?? 0)}%)...
                  </span>
                )}
                {desktopUpdate.phase === 'downloaded' && (
                  <span>
                    Atualização <strong>v{desktopUpdate.latestVersion}</strong> baixada e pronta para instalar.
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {desktopUpdate.phase === 'available' && (
                  <button
                    type="button"
                    onClick={() => void getDesktopApi()?.downloadUpdate()}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-600 text-white px-2.5 py-1 text-[11px] font-bold hover:bg-emerald-500"
                  >
                    <Download className="w-3 h-3" />
                    Baixar agora
                  </button>
                )}
                {desktopUpdate.phase === 'downloaded' && (
                  <button
                    type="button"
                    onClick={() => void getDesktopApi()?.installUpdateNow()}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-600 text-white px-2.5 py-1 text-[11px] font-bold hover:bg-emerald-500"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Reiniciar e atualizar
                  </button>
                )}
                {desktopUpdate.phase !== 'downloading' && (
                  <button
                    type="button"
                    onClick={() => setDismissedUpdateVer(desktopUpdate.latestVersion || desktopUpdate.phase)}
                    className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:underline"
                  >
                    Depois
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

      {/* Main Content */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 py-5">
        {!connectionError && (loadingData || !workspaceReady) ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-10 text-center text-sm text-slate-500 space-y-3">
            <div>Carregando seu workspace e operações...</div>
            {loadingStalled && (
              <div className="space-y-2 pt-1">
                <p className="text-xs text-slate-400">
                  A conexão inicial está demorando mais que o normal.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setLoadingStalled(false);
                    void ensureFirestoreOnline().then(() => setRetryNonce((n) => n + 1));
                  }}
                  className="inline-flex items-center justify-center rounded-lg bg-emerald-500 text-slate-950 px-4 py-1.5 text-xs font-bold hover:opacity-90"
                >
                  Tentar novamente
                </button>
              </div>
            )}
          </div>
        ) : !activeWorkspace && connectionError ? (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 dark:bg-amber-500/5 p-8 text-center space-y-3 max-w-lg mx-auto my-8">
            <p className="text-sm font-semibold text-amber-800 dark:text-amber-200">{connectionError}</p>
            <button
              type="button"
              onClick={() => {
                void ensureFirestoreOnline().then(() => setRetryNonce((n) => n + 1));
              }}
              className="inline-flex items-center justify-center rounded-lg bg-emerald-500 text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90"
            >
              Tentar novamente
            </button>
          </div>
        ) : !activeWorkspace ? (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-10 text-center text-sm text-slate-500">
            Nenhum workspace encontrado.
          </div>
        ) : (
          <>
            {desktopMode && (
              <div
                aria-hidden={tab !== 'live'}
                className={
                  tab === 'live'
                    ? ''
                    : 'invisible pointer-events-none fixed left-[-10000px] top-0 w-[1280px] h-[900px] overflow-hidden'
                }
              >
                <AoVivoView
                  isActiveTab={tab === 'live'}
                  workspace={activeWorkspace}
                  workspaces={workspaces}
                  operations={operations}
                  checkins={checkins}
                  onSwitchWorkspace={(id) => void handleSwitchWorkspace(id)}
                  onCreateOperation={handleCreateOperation}
                  onUpdateOperation={handleUpdateOperation}
                  onBackgroundAnalyzeOperation={(op) => handleAnalyzeWithAi(op, { includeKeyframes: true, silent: true })}
                  onUpdateWorkspace={handleUpdateWorkspace}
                  onOpenReplay={(id) => {
                    setSelectedReplayId(id);
                    setTab('replays');
                  }}
                  onCreateCheckin={handleCreateCheckin}
                  onGoAjustes={() => setTab('ajustes')}
                  onOpenProfitPaste={() => {
                    setImportInitialTab('csv');
                    setImportOpen(true);
                  }}
                  onCommitExecutions={handleCommitExecutions}
                  notify={notify}
                />
              </div>
            )}
            {tab === 'analytics' && (
              <AnalyticsView
                workspace={activeWorkspace}
                operations={operations}
                onSeedDemo={handleSeedDemo}
                seedingDemo={seedingDemo}
              />
            )}
            {tab === 'operations' && (
              <OperationsView
                workspace={activeWorkspace}
                operations={operations}
                onOpenManual={() => setManualOpen(true)}
                onOpenProfitPaste={() => {
                  setImportInitialTab('csv');
                  setImportOpen(true);
                }}
                onEdit={(op) => setEditingOp(op)}
                onDelete={handleDeleteOperation}
                onOpenReplay={(id) => {
                  setSelectedReplayId(id);
                  setTab('replays');
                }}
                onAnalyzeWithAi={async (op) => {
                  await handleAnalyzeWithAi(op);
                }}
                analyzingId={analyzingId}
                onSeedDemo={handleSeedDemo}
                seedingDemo={seedingDemo}
                onClearDemo={handleClearDemoOperations}
                clearingDemo={clearingDemo}
              />
            )}
            {tab === 'replays' && (
              <ReplaysView
                workspace={activeWorkspace}
                operations={operations}
                selectedId={selectedReplayId}
                onSelect={setSelectedReplayId}
                onUpdateOperation={handleUpdateOperation}
                onAnalyzeWithAi={async (op, opts) => {
                  await handleAnalyzeWithAi(op, opts);
                }}
                analyzingId={analyzingId}
                onOpenImport={() => setImportOpen(true)}
                notify={notify}
              />
            )}
            {tab === 'ops' && (
              <OperacionaisView
                workspace={activeWorkspace}
                operations={operations}
                onSaveOperacionais={handleSaveOperacionais}
                notify={notify}
              />
            )}
            {tab === 'ws' && (
              <WorkspacesView
                workspaces={workspaces}
                activeWorkspace={activeWorkspace}
                onSwitchWorkspace={(id) => void handleSwitchWorkspace(id)}
                onCreateWorkspace={handleCreateWorkspace}
                onUpdateWorkspace={handleUpdateWorkspace}
                onDeleteWorkspace={handleDeleteWorkspace}
                notify={notify}
              />
            )}
            {tab === 'ajustes' && (
              <AjustesView
                workspace={activeWorkspace}
                operations={operations}
                onUpdateWorkspace={handleUpdateWorkspace}
                onRestoreBackupOps={handleRestoreBackupOps}
                notify={notify}
              />
            )}
          </>
        )}
      </main>

      {/* Modals */}
      {activeWorkspace && (
        <>
          <ImportModal
            open={importOpen}
            initialTab={importInitialTab}
            onClose={() => setImportOpen(false)}
            workspace={activeWorkspace}
            operations={operations}
            onCommitExecutions={handleCommitExecutions}
            notify={notify}
          />
          <ManualOpModal
            open={manualOpen}
            onClose={() => setManualOpen(false)}
            workspace={activeWorkspace}
            onSave={async (op) => {
              await handleCreateOperation(op);
            }}
          />
          <EditOpModal
            op={editingOp}
            workspace={activeWorkspace}
            onClose={() => setEditingOp(null)}
            onSave={handleUpdateOperation}
          />
        </>
      )}

      {/* Toast */}
      {toast && (
        <div
          role="status"
          className={`fixed bottom-5 right-5 z-50 rounded-lg border px-4 py-2.5 text-xs font-semibold shadow-lg transition ${
            toast.tone === 'err'
              ? 'border-rose-500/40 bg-rose-600 text-white'
              : toast.tone === 'warn'
                ? 'border-amber-500/40 bg-amber-500 text-slate-950'
                : 'border-emerald-500/40 bg-slate-900 dark:bg-emerald-500 text-white dark:text-slate-950'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  );
}

export default function App() {
  const handoff =
    typeof window !== 'undefined' && !getDesktopApi()
      ? parseDesktopAuthHandoffParams(window.location.search)
      : null;

  if (handoff) {
    return (
      <ErrorBoundary>
        <DesktopAuthHandoff port={handoff.port} state={handoff.state} />
      </ErrorBoundary>
    );
  }

  return (
    <ErrorBoundary>
      <AuthProvider>
        <DiarioVivoShell />
      </AuthProvider>
    </ErrorBoundary>
  );
}
