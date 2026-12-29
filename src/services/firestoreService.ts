import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import {
  auth,
  db,
  ensureFirestoreOnline,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
} from '../firebase.ts';
import {
  DEFAULT_ATIVOS_B3,
  DEFAULT_ATIVO_FATOR_B3,
  DEFAULT_FATORES_B3,
  DEFAULT_OCOS_B3,
  DEFAULT_SYMBOL_RULES,
  WORKSPACE_TEMPLATES,
  type Checkin,
  type ExecutionRow,
  type Operation,
  type Workspace,
} from '../types/diario.ts';
import { buildDemoOperations } from '../utils/demoSeed.ts';
import { makeSafeId, slugId } from '../utils/tradingMath.ts';

async function withOfflineRetry<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (!isFirestoreOfflineError(err)) throw err;
    await ensureFirestoreOnline();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    return await fn();
  }
}

function stripUndefined<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => stripUndefined(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(obj);
  if (proto !== Object.prototype && proto !== null) return obj; // preserve FieldValue / Timestamp
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (v !== undefined) {
      out[k] = stripUndefined(v);
    }
  }
  return out as T;
}

export function buildWorkspaceFromTemplate(
  ownerId: string,
  name: string,
  templateId = 'b3_futuros',
  idOverride?: string
): Omit<Workspace, 'createdAt' | 'updatedAt'> {
  const tpl = WORKSPACE_TEMPLATES[templateId] ?? WORKSPACE_TEMPLATES.custom;
  const isB3 = tpl.market.toUpperCase() === 'B3';
  const id = idOverride ?? slugId(name, 'ws');
  return {
    ownerId,
    id,
    name: name.trim().slice(0, 120) || 'Meu Workspace',
    market: tpl.market.slice(0, 32),
    platform: tpl.platform.slice(0, 80),
    currency: tpl.currency.slice(0, 12),
    currency_symbol: tpl.currency_symbol.slice(0, 8),
    timezone: tpl.timezone.slice(0, 64),
    modo_custo: 'auto',
    default_mode: 'GESTAO',
    sensor_mode: 'manual_web',
    risk_per_r: tpl.risk_per_r,
    capital_ref: isB3 ? 5000 : 10000,
    max_loss_day: isB3 ? 300 : tpl.risk_per_r * 3,
    goal_day: isB3 ? 500 : tpl.risk_per_r * 4,
    max_ops_day: isB3 ? 6 : 4,
    stop_on_goal: false,
    min_sample: tpl.min_sample,
    confluencia_min_pct: 70,
    exigir_stop: true,
    nao_contra_vies: false,
    exigir_protocolo_verbal: true,
    profit_taxa_sim_ct: 0,
    janelas_proibidas: isB3 ? ['09:00-09:05', '13:00-13:10'] : [],
    ativos: isB3
      ? JSON.parse(JSON.stringify(DEFAULT_ATIVOS_B3))
      : [{ ticker: 'NQ', nome: 'Nasdaq E-mini', tick: 0.25, valor_ponto: 20, custo_contrato: 4.5 }],
    fatores: isB3 ? [...DEFAULT_FATORES_B3] : ['VWAP', 'POC', 'Liquidity', 'DXY', 'US10Y', 'Volume'],
    symbol_rules: JSON.parse(JSON.stringify(DEFAULT_SYMBOL_RULES)),
    ocos: isB3 ? JSON.parse(JSON.stringify(DEFAULT_OCOS_B3)) : [],
    import_templates: [
      {
        id: 'tpl_profit',
        nome: 'Profit Pro / One (PT-BR)',
        delim: ';',
        cols: {
          ativo: 'Ativo',
          abertura: 'Abertura',
          fechamento: 'Fechamento',
          lado: 'Lado',
          qtd: 'Qtd Compra',
          bruto: 'Res. Operação',
          custos: 'Custos',
          liquido: 'Res. Intervalo Líquido',
        },
      },
    ],
    matriz_op_fator: {},
    matriz_ativo_fator: isB3 ? JSON.parse(JSON.stringify(DEFAULT_ATIVO_FATOR_B3)) : {},
    operacionais: JSON.parse(JSON.stringify(tpl.default_operacionais)),
  };
}

export async function listWorkspaces(uid: string): Promise<Workspace[]> {
  const path = `users/${uid}/workspaces`;
  try {
    return await withOfflineRetry(async () => {
      const q = query(collection(db, path), where('ownerId', '==', uid), limit(30));
      const snap = await getDocs(q);
      if (snap.metadata.fromCache && snap.empty) {
        throw new Error('Failed to get document because the client is offline.');
      }
      return snap.docs.map((d) => d.data() as Workspace);
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function saveNewWorkspace(
  uid: string,
  wsData: Omit<Workspace, 'createdAt' | 'updatedAt'>
): Promise<Workspace> {
  const safeId = wsData.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || makeSafeId('ws');
  const path = `users/${uid}/workspaces/${safeId}`;
  const docRef = doc(db, path);
  try {
    const existing = await withOfflineRetry(() => getDoc(docRef));
    if (existing.exists()) {
      return existing.data() as Workspace;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
  const payload = stripUndefined({
    ...wsData,
    ownerId: uid,
    id: safeId,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  try {
    await setDoc(docRef, payload);
    return { ...wsData, ownerId: uid, id: safeId };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateWorkspaceDoc(uid: string, wsId: string, patch: Partial<Workspace>): Promise<void> {
  const path = `users/${uid}/workspaces/${wsId}`;
  const { ownerId: _o, id: _i, createdAt: _c, updatedAt: _u, ...allowed } = patch as Record<string, unknown>;
  try {
    await updateDoc(doc(db, path), stripUndefined({ ...allowed, updatedAt: serverTimestamp() }));
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteWorkspaceDoc(uid: string, wsId: string): Promise<void> {
  const path = `users/${uid}/workspaces/${wsId}`;
  try {
    const childCols = ['operations', 'executions', 'checkins'] as const;
    for (const colName of childCols) {
      while (true) {
        const q = query(
          collection(db, `users/${uid}/${colName}`),
          where('ownerId', '==', uid),
          where('workspaceId', '==', wsId),
          limit(400)
        );
        const snap = await getDocs(q);
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (snap.size < 400) break;
      }
    }
    await deleteDoc(doc(db, path));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function setActiveWorkspacePref(uid: string, wsId: string): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, path);
  try {
    const snap = await withOfflineRetry(() => getDoc(ref));
    if (!snap.exists()) {
      const currentUser = auth.currentUser;
      const currentTheme =
        typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';
      await setDoc(ref, {
        ownerId: uid,
        displayName: (currentUser?.displayName || currentUser?.email?.split('@')[0] || 'Trader').slice(0, 120),
        email: (currentUser?.email || '').slice(0, 200),
        activeWorkspaceId: wsId.slice(0, 128),
        theme: currentTheme,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return;
    }
    const existing = snap.data() as { activeWorkspaceId?: string | null } | undefined;
    if (existing?.activeWorkspaceId === wsId) return;
    await updateDoc(ref, {
      activeWorkspaceId: wsId.slice(0, 128),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function listOperations(uid: string, wsId: string): Promise<Operation[]> {
  const path = `users/${uid}/operations`;
  try {
    return await withOfflineRetry(async () => {
      const q = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        orderBy('started_at', 'desc'),
        limit(300)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as Operation);
    });
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
    // Fallback without orderBy in case composite index is still building
    try {
      const q2 = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        limit(300)
      );
      const snap = await getDocs(q2);
      return snap.docs
        .map((d) => d.data() as Operation)
        .sort((a, b) => (b.started_at || '').localeCompare(a.started_at || ''));
    } catch (err2) {
      handleFirestoreError(err2, OperationType.LIST, path);
    }
  }
}

export async function createOperation(
  uid: string,
  op: Omit<Operation, 'ownerId' | 'createdAt' | 'updatedAt'>
): Promise<Operation> {
  const safeId = op.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || makeSafeId('op');
  const path = `users/${uid}/operations/${safeId}`;
  const clean: Record<string, unknown> = {
    ownerId: uid,
    id: safeId,
    workspaceId: op.workspaceId,
    kind: op.kind,
    mode: op.mode,
    started_at: op.started_at.slice(0, 40),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (op.operacional != null) clean.operacional = op.operacional.slice(0, 64);
  if (op.ended_at != null) clean.ended_at = op.ended_at.slice(0, 40);
  if (op.side_visual != null) clean.side_visual = op.side_visual.slice(0, 24);
  if (op.protocolo_verbal != null) clean.protocolo_verbal = Boolean(op.protocolo_verbal);
  if (op.lado_bateu != null) clean.lado_bateu = Boolean(op.lado_bateu);
  if (op.origem != null) clean.origem = op.origem.slice(0, 32);
  if (op.nota != null) clean.nota = op.nota.slice(0, 4000);
  if (op.library_tag != null) clean.library_tag = op.library_tag.slice(0, 32);
  if (op.video_url != null) clean.video_url = op.video_url.trim().slice(0, 1000) || null;
  if (op.video_label != null) clean.video_label = op.video_label.trim().slice(0, 160) || null;
  if (op.corretora != null) clean.corretora = stripUndefined(op.corretora);
  if (op.ficha != null) clean.ficha = stripUndefined(op.ficha);
  if (op.analysis != null) clean.analysis = stripUndefined(op.analysis);
  if (op.live_transcript != null) clean.live_transcript = stripUndefined(op.live_transcript.slice(0, 120));

  try {
    await setDoc(doc(db, path), clean);
    return { ...op, ownerId: uid, id: safeId };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateOperation(
  uid: string,
  opId: string,
  patch: Partial<Operation>
): Promise<void> {
  const path = `users/${uid}/operations/${opId}`;
  const allowedKeys = new Set([
    'kind',
    'mode',
    'operacional',
    'started_at',
    'ended_at',
    'side_visual',
    'protocolo_verbal',
    'lado_bateu',
    'origem',
    'nota',
    'library_tag',
    'video_url',
    'video_label',
    'corretora',
    'ficha',
    'analysis',
    'live_transcript',
  ]);
  const clean: Record<string, unknown> = { updatedAt: serverTimestamp() };
  for (const [k, v] of Object.entries(patch)) {
    if (!allowedKeys.has(k) || v === undefined) continue;
    if (k === 'nota' && typeof v === 'string') clean[k] = v.slice(0, 4000);
    else if (k === 'video_url') clean[k] = typeof v === 'string' && v.trim() ? v.trim().slice(0, 1000) : null;
    else if (k === 'video_label') clean[k] = typeof v === 'string' && v.trim() ? v.trim().slice(0, 160) : null;
    else if (k === 'live_transcript' && Array.isArray(v)) clean[k] = stripUndefined(v.slice(0, 120));
    else clean[k] = stripUndefined(v);
  }
  try {
    await updateDoc(doc(db, path), clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteOperation(uid: string, opId: string): Promise<void> {
  const path = `users/${uid}/operations/${opId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function deleteOperationsBatch(uid: string, opIds: string[]): Promise<void> {
  if (opIds.length === 0) return;
  const path = `users/${uid}/operations`;
  try {
    for (let i = 0; i < opIds.length; i += 400) {
      const slice = opIds.slice(i, i + 400);
      const batch = writeBatch(db);
      for (const id of slice) {
        batch.delete(doc(db, path, id));
      }
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function listExecutions(uid: string, wsId: string): Promise<ExecutionRow[]> {
  const path = `users/${uid}/executions`;
  try {
    return await withOfflineRetry(async () => {
      const q = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        orderBy('opened_at', 'desc'),
        limit(300)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as ExecutionRow);
    });
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
    try {
      const q2 = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        limit(300)
      );
      const snap = await getDocs(q2);
      return snap.docs
        .map((d) => d.data() as ExecutionRow)
        .sort((a, b) => (b.opened_at || '').localeCompare(a.opened_at || ''));
    } catch (err2) {
      handleFirestoreError(err2, OperationType.LIST, path);
    }
  }
}

export async function saveExecution(uid: string, wsId: string, row: ExecutionRow): Promise<void> {
  const safeId = row.exec_id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || makeSafeId('pf');
  const path = `users/${uid}/executions/${safeId}`;
  const docRef = doc(db, path);
  try {
    const existing = await getDoc(docRef);
    if (existing.exists()) {
      await updateDoc(docRef, {
        matched_op_id: row.matched_op_id ?? existing.data()?.matched_op_id ?? null,
        match_diff_seg: row.match_diff_seg ?? existing.data()?.match_diff_seg ?? null,
        res_bruto: row.res_bruto ?? null,
        custos: row.custos ?? 0,
        res_liquido: row.res_liquido ?? null,
        mep: row.mep ?? null,
        men: row.men ?? null,
      });
      return;
    }
    const clean: Record<string, unknown> = {
      ownerId: uid,
      exec_id: safeId,
      workspaceId: wsId,
      ativo: (row.ativo || 'ATIVO').slice(0, 32),
      ativo_base: (row.ativo_base || row.ativo || '').slice(0, 16),
      lado: row.lado ? row.lado.slice(0, 16) : null,
      qtd: row.qtd ?? null,
      opened_at: row.opened_at ? row.opened_at.slice(0, 40) : null,
      closed_at: row.closed_at ? row.closed_at.slice(0, 40) : null,
      preco_entrada: row.preco_entrada ?? null,
      preco_saida: row.preco_saida ?? null,
      res_pontos: row.res_pontos ?? null,
      mep: row.mep ?? null,
      men: row.men ?? null,
      res_bruto: row.res_bruto ?? null,
      custos: row.custos ?? 0,
      res_liquido: row.res_liquido ?? null,
      origem: (row.origem || 'CSV_IMPORT').slice(0, 32),
      matched_op_id: row.matched_op_id ?? null,
      match_diff_seg: row.match_diff_seg ?? null,
      createdAt: serverTimestamp(),
    };
    await setDoc(docRef, clean);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function listCheckins(uid: string, wsId: string): Promise<Checkin[]> {
  const path = `users/${uid}/checkins`;
  try {
    return await withOfflineRetry(async () => {
      const q = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        orderBy('date', 'desc'),
        limit(60)
      );
      const snap = await getDocs(q);
      return snap.docs.map((d) => d.data() as Checkin);
    });
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      handleFirestoreError(err, OperationType.LIST, path);
    }
    try {
      const q2 = query(
        collection(db, path),
        where('ownerId', '==', uid),
        where('workspaceId', '==', wsId),
        limit(60)
      );
      const snap = await getDocs(q2);
      return snap.docs
        .map((d) => d.data() as Checkin)
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    } catch (err2) {
      handleFirestoreError(err2, OperationType.LIST, path);
    }
  }
}

export async function createCheckin(
  uid: string,
  checkin: Omit<Checkin, 'ownerId' | 'createdAt'>
): Promise<void> {
  const safeId = checkin.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || makeSafeId('chk');
  const path = `users/${uid}/checkins/${safeId}`;
  try {
    await setDoc(doc(db, path), stripUndefined({
      ownerId: uid,
      id: safeId,
      workspaceId: checkin.workspaceId,
      date: checkin.date.slice(0, 20),
      emocional: checkin.emocional,
      dormiuBem: Boolean(checkin.dormiuBem),
      problemaRecente: Boolean(checkin.problemaRecente),
      noticiaBoaRecente: Boolean(checkin.noticiaBoaRecente),
      noticiaRuimRecente: Boolean(checkin.noticiaRuimRecente),
      nota: (checkin.nota || '').slice(0, 1000),
      createdAt: serverTimestamp(),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

/**
 * Explicit user-triggered demo seeding (strictly 10 docs in one atomic batch).
 */
export async function seedDemoOperationsForWorkspace(uid: string, wsId: string): Promise<number> {
  const demoOps = buildDemoOperations(uid, wsId);
  const batch = writeBatch(db);
  for (const op of demoOps) {
    const ref = doc(db, `users/${uid}/operations/${op.id}`);
    batch.set(ref, stripUndefined({
      ...op,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }));
  }
  try {
    await batch.commit();
    return demoOps.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}/operations`);
  }
}
