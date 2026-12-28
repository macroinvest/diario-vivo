import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Camera, ClipboardPaste, FileSpreadsheet, Plus, Trash2, Upload, X } from 'lucide-react';
import type {
  EmotionalState,
  ExecutionRow,
  Operation,
  OperationKind,
  Workspace,
} from '../types/diario.ts';
import {
  applyCostRule,
  buildExecId,
  formatMoney,
  getValorPonto,
  makeSafeId,
  parseProfitText,
  reconcileExecutions,
  resolveBaseTicker,
  roundHalfUp,
} from '../utils/tradingMath.ts';
import { getFirebaseAuthHeaders } from '../firebase.ts';

function ModalFrame({
  open,
  title,
  widthClass = 'max-w-2xl',
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  widthClass?: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
      <div
        className={`w-full ${widthClass} max-h-[90vh] flex flex-col rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#11161E] shadow-2xl overflow-hidden`}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
          <h2 className="text-sm font-bold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto space-y-4">{children}</div>
      </div>
    </div>
  );
}

// ---------- Import Profit Print OCR / CSV / Ctrl+V Grade ----------
export function ImportModal({
  open,
  initialTab = 'print',
  onClose,
  workspace,
  operations,
  onCommitExecutions,
  notify,
}: {
  open: boolean;
  initialTab?: 'print' | 'csv';
  onClose: () => void;
  workspace: Workspace;
  operations: Operation[];
  onCommitExecutions: (
    rows: ExecutionRow[],
    options?: { onlyReconcile?: boolean }
  ) => Promise<{ novas: number; casadas: number; replayCasadas?: number }>;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}) {
  const [tab, setTab] = useState<'print' | 'csv'>(initialTab);
  const [imgDataUrl, setImgDataUrl] = useState<string | null>(null);
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrRows, setOcrRows] = useState<ExecutionRow[]>([]);
  const [ocrStatus, setOcrStatus] = useState('Nenhum print carregado.');
  const [csvText, setCsvText] = useState('');
  const [committing, setCommitting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setResultMsg(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (items) {
        for (const it of Array.from(items)) {
          if (it.type.startsWith('image/')) {
            const blob = it.getAsFile();
            if (blob) {
              const reader = new FileReader();
              reader.onload = () => {
                setTab('print');
                setImgDataUrl(String(reader.result));
                setOcrStatus('Print colado via Ctrl+V. Pronto para leitura.');
                setResultMsg(null);
              };
              reader.readAsDataURL(blob);
              e.preventDefault();
              return;
            }
          }
        }
      }
      // If user pressed Ctrl+V with tabular Profit text outside the textarea, auto-fill & switch to CSV/Grade tab
      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag !== 'textarea' && activeTag !== 'input') {
        const pastedText = e.clipboardData?.getData('text/plain') || '';
        if (
          pastedText.includes('\n') &&
          (pastedText.includes('\t') || pastedText.includes(';')) &&
          /ativo|abertura|mep|men|res\.?\s*opera/i.test(pastedText)
        ) {
          setTab('csv');
          setCsvText(pastedText);
          setResultMsg(null);
          e.preventDefault();
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open]);

  const csvPreview = useMemo(() => {
    if (!csvText.trim()) return { rows: [] as ExecutionRow[], error: null as string | null, matchByExecId: new Map<string, 'TIMESTAMP' | 'REPLAY_SIGNATURE'>(), replayCount: 0 };
    try {
      const rows = parseProfitText(csvText, workspace);
      const { matches } = reconcileExecutions(rows, operations);
      const matchByExecId = new Map<string, 'TIMESTAMP' | 'REPLAY_SIGNATURE'>();
      let replayCount = 0;
      for (const m of matches) {
        matchByExecId.set(m.exec.exec_id, m.matchMode);
        if (m.matchMode === 'REPLAY_SIGNATURE') replayCount++;
      }
      return { rows, error: null, matchByExecId, replayCount };
    } catch (err) {
      return {
        rows: [] as ExecutionRow[],
        error: err instanceof Error ? err.message : 'Formato não reconhecido.',
        matchByExecId: new Map<string, 'TIMESTAMP' | 'REPLAY_SIGNATURE'>(),
        replayCount: 0,
      };
    }
  }, [csvText, workspace, operations]);

  const handleImageFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImgDataUrl(String(reader.result));
      setOcrStatus(`Imagem carregada: ${file.name}`);
      setResultMsg(null);
    };
    reader.readAsDataURL(file);
  };

  const handleReadPrint = async () => {
    if (!imgDataUrl) return;
    setOcrLoading(true);
    setOcrStatus('Lendo print com IA no servidor...');
    setResultMsg(null);
    try {
      const authHeaders = await getFirebaseAuthHeaders();
      const resp = await fetch('/api/ai/ocr-profit-print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders },
        body: JSON.stringify({ imageDataUrl: imgDataUrl, workspace }),
      });
      const data = (await resp.json()) as {
        error?: string;
        total_lidas?: number;
        duvidosas?: number;
        linhas?: ExecutionRow[];
      };
      if (!resp.ok) throw new Error(data.error || 'Falha ao ler print.');
      const rows = (data.linhas ?? []).map((r) => ({
        ...r,
        exec_id: buildExecId(r),
      }));
      setOcrRows(rows);
      setOcrStatus(`${data.total_lidas ?? rows.length} linha(s) lida(s) · ${data.duvidosas ?? 0} para revisar.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erro ao processar print.';
      setOcrStatus(msg);
      notify(msg, 'err');
    } finally {
      setOcrLoading(false);
    }
  };

  const updateOcrCell = (idx: number, field: keyof ExecutionRow, value: string) => {
    setOcrRows((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        const next: ExecutionRow = { ...row };
        if (field === 'ativo') {
          next.ativo = value.toUpperCase();
          next.ativo_base = resolveBaseTicker(workspace, next.ativo);
        } else if (field === 'lado') {
          next.lado = value || null;
        } else if (field === 'opened_at' || field === 'closed_at') {
          next[field] = value || null;
        } else if (['qtd', 'res_pontos', 'mep', 'men', 'res_bruto', 'custos', 'res_liquido'].includes(field)) {
          const n = value === '' ? null : Number(value.replace(',', '.'));
          if (field === 'mep') {
            next.mep = n != null && Number.isFinite(n) ? Math.abs(n) : null;
          } else if (field === 'men') {
            next.men = n != null && Number.isFinite(n) ? -Math.abs(n) : null;
          } else {
            (next as unknown as Record<string, unknown>)[field] = Number.isFinite(n) ? n : null;
          }
          if (field === 'qtd' || field === 'res_bruto' || field === 'custos') {
            const c = applyCostRule(next.ativo, next.qtd, next.res_bruto, field === 'custos' ? n : next.custos, null, workspace);
            next.res_bruto = c.gross;
            next.custos = c.costs;
            next.res_liquido = c.net;
          }
        }
        next.exec_id = buildExecId(next);
        return next;
      })
    );
  };

  const ocrPreview = useMemo(() => {
    if (!ocrRows.length) {
      return { matchByExecId: new Map<string, 'TIMESTAMP' | 'REPLAY_SIGNATURE'>(), replayCount: 0 };
    }
    const { matches } = reconcileExecutions(ocrRows, operations);
    const matchByExecId = new Map<string, 'TIMESTAMP' | 'REPLAY_SIGNATURE'>();
    let replayCount = 0;
    for (const m of matches) {
      matchByExecId.set(m.exec.exec_id, m.matchMode);
      if (m.matchMode === 'REPLAY_SIGNATURE') replayCount += 1;
    }
    return { matchByExecId, replayCount };
  }, [ocrRows, operations]);

  const handleConfirmOcr = async (onlyReconcile = false) => {
    if (!ocrRows.length) return;
    setCommitting(true);
    setResultMsg(null);
    try {
      const { novas, casadas, replayCasadas } = await onCommitExecutions(ocrRows, { onlyReconcile });
      const replayTxt = replayCasadas ? ` (${replayCasadas} por assinatura de Replay)` : '';
      setResultMsg(
        onlyReconcile
          ? `${casadas} operação(ões) conciliada(s) pelo Print (MEP/MEN oficiais)${replayTxt}.`
          : `${ocrRows.length} lida(s) · ${casadas} casada(s) com o diário${replayTxt} · ${novas} salva(s).`
      );
      notify(
        onlyReconcile
          ? `${casadas} operação(ões) atualizada(s) com MEP/MEN do print!`
          : `Importação concluída: ${casadas} casada(s), ${novas} atualização(ões).`,
        'ok'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao salvar execuções.', 'err');
    } finally {
      setCommitting(false);
    }
  };

  const handleRunCsv = async (onlyReconcile = false) => {
    if (!csvText.trim()) {
      notify('Cole a Lista de Operações do Profit (Ctrl+V) ou carregue um CSV primeiro.', 'warn');
      return;
    }
    setCommitting(true);
    setResultMsg(null);
    try {
      const parsed = parseProfitText(csvText, workspace);
      if (!parsed.length) {
        notify('Nenhuma linha de operação válida encontrada no texto.', 'warn');
        return;
      }
      const { novas, casadas, replayCasadas } = await onCommitExecutions(parsed, { onlyReconcile });
      const replayTxt = replayCasadas ? ` (${replayCasadas} por assinatura de Replay)` : '';
      setResultMsg(
        onlyReconcile
          ? `${casadas} operação(ões) conciliada(s) com MEP/MEN oficiais do Profit${replayTxt}.`
          : `${parsed.length} lida(s) · ${casadas} casada(s) com o diário${replayTxt} · ${novas} atualização(ões) salva(s).`
      );
      notify(
        onlyReconcile
          ? `${casadas} operação(ões) atualizada(s) com MEP/MEN oficiais do Profit!`
          : `${novas} execução(ões) sincronizada(s) com o Profit.`,
        'ok'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Erro ao processar CSV.', 'err');
    } finally {
      setCommitting(false);
    }
  };

  const handlePasteFromClipboardButton = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text.trim()) {
        notify('A área de transferência está vazia. Dê Ctrl+C na Lista de Operações do Profit primeiro.', 'warn');
        return;
      }
      setCsvText(text);
      setResultMsg(null);
    } catch {
      notify('Clique na caixa abaixo e aperte Ctrl+V para colar do Profit.', 'warn');
    }
  };

  const handleCsvFile = (file?: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setCsvText(String(reader.result ?? ''));
    reader.readAsText(file, 'utf-8');
  };

  return (
    <ModalFrame open={open} title="Importar / Conciliar Profit Pro & Profit One (MEP, MEN e Custos)" widthClass="max-w-5xl" onClose={onClose}>
      <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setTab('csv')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${
            tab === 'csv' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <FileSpreadsheet className="w-3.5 h-3.5" />
          Colar do Profit Pro (Ctrl+V) / CSV
        </button>
        <button
          type="button"
          onClick={() => setTab('print')}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-semibold transition ${
            tab === 'print' ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs' : 'text-slate-600 dark:text-slate-400'
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          Ler Print (Profit One / Mesa)
        </button>
      </div>

      {tab === 'print' ? (
        <div className="space-y-4">
          <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            <strong>Ideal para Profit One (mesa proprietária) sem CSV/RTD:</strong> dê <strong>Win+Shift+S</strong> no <em>Relatório de Performance → Operações</em> (incluindo colunas MEP e MEN) e aperte <strong>Ctrl+V</strong> aqui. Revise os valores antes de confirmar.
          </div>

          <div
            onClick={() => fileRef.current?.click()}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              handleImageFile(e.dataTransfer.files?.[0]);
            }}
            className="cursor-pointer rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/50 p-6 text-center hover:border-emerald-500/60 transition"
          >
            <Upload className="w-6 h-6 mx-auto text-slate-400 mb-2" />
            <div className="text-sm font-semibold">Aperte Win+Shift+S na corretora e dê Ctrl+V aqui</div>
            <div className="text-xs text-slate-500 mt-1">ou clique / arraste um print PNG ou JPG do Profit</div>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => handleImageFile(e.target.files?.[0])}
            />
            {imgDataUrl && (
              <img src={imgDataUrl} alt="Pré-visualização do print" className="max-h-48 mx-auto mt-4 rounded-lg border border-slate-700" />
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">{ocrStatus}</span>
            <button
              type="button"
              onClick={() => void handleReadPrint()}
              disabled={!imgDataUrl || ocrLoading}
              className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50 transition"
            >
              {ocrLoading ? 'Lendo print...' : 'Ler Print com IA'}
            </button>
          </div>

          {ocrRows.length > 0 && (
            <div className="space-y-3">
              <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-left">
                    <tr>
                      <th className="p-2"></th>
                      <th className="p-2">Ativo</th>
                      <th className="p-2">Lado</th>
                      <th className="p-2">Qtd</th>
                      <th className="p-2">Abertura</th>
                      <th className="p-2 text-right">Pts</th>
                      <th className="p-2 text-right">MEP</th>
                      <th className="p-2 text-right">MEN</th>
                      <th className="p-2 text-right">Bruto</th>
                      <th className="p-2 text-right">Custos</th>
                      <th className="p-2 text-right">Líquido</th>
                      <th className="p-2">Vínculo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {ocrRows.map((row, idx) => (
                      <tr
                        key={`${row.exec_id}_${idx}`}
                        className={row.duvidosa ? 'bg-amber-500/10' : ''}
                      >
                        <td className="p-1.5">
                          <button
                            type="button"
                            onClick={() => setOcrRows((prev) => prev.filter((_, i) => i !== idx))}
                            aria-label="Remover linha"
                            className="p-1 text-slate-400 hover:text-rose-500"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                        <td className="p-1.5">
                          <input
                            value={row.ativo}
                            onChange={(e) => updateOcrCell(idx, 'ativo', e.target.value)}
                            className="w-20 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono"
                          />
                        </td>
                        <td className="p-1.5">
                          <select
                            value={row.lado ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'lado', e.target.value)}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-1.5 py-1"
                          >
                            <option value="">—</option>
                            <option value="COMPRA">COMPRA</option>
                            <option value="VENDA">VENDA</option>
                          </select>
                        </td>
                        <td className="p-1.5">
                          <input
                            type="number"
                            value={row.qtd ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'qtd', e.target.value)}
                            className="w-14 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="p-1.5">
                          <input
                            value={row.opened_at ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'opened_at', e.target.value)}
                            className="w-36 rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono"
                          />
                        </td>
                        <td className="p-1.5 text-right">
                          <input
                            value={row.res_pontos ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'res_pontos', e.target.value)}
                            className="w-14 text-right rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="p-1.5 text-right">
                          <input
                            value={row.mep ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'mep', e.target.value)}
                            placeholder="+"
                            className="w-14 text-right rounded border border-emerald-500/40 bg-transparent px-1.5 py-1 font-mono tabular-nums text-emerald-600 dark:text-emerald-400"
                          />
                        </td>
                        <td className="p-1.5 text-right">
                          <input
                            value={row.men ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'men', e.target.value)}
                            placeholder="-"
                            className="w-14 text-right rounded border border-rose-500/40 bg-transparent px-1.5 py-1 font-mono tabular-nums text-rose-600 dark:text-rose-400"
                          />
                        </td>
                        <td className="p-1.5 text-right">
                          <input
                            value={row.res_bruto ?? ''}
                            onChange={(e) => updateOcrCell(idx, 'res_bruto', e.target.value)}
                            className="w-20 text-right rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="p-1.5 text-right">
                          <input
                            value={row.custos ?? 0}
                            onChange={(e) => updateOcrCell(idx, 'custos', e.target.value)}
                            className="w-16 text-right rounded border border-slate-300 dark:border-slate-700 bg-transparent px-1.5 py-1 font-mono tabular-nums"
                          />
                        </td>
                        <td className="p-1.5 text-right font-mono tabular-nums font-semibold">
                          {formatMoney(row.res_liquido, workspace.currency_symbol)}
                        </td>
                        <td className="p-1.5 text-slate-500">
                          {row.duvidosa ? (
                            <span className="text-amber-600 dark:text-amber-400 font-medium">{row.motivo_duvida || 'Revisar'}</span>
                          ) : (() => {
                            const mode = ocrPreview.matchByExecId.get(row.exec_id);
                            if (mode === 'REPLAY_SIGNATURE') {
                              return <span className="text-sky-600 dark:text-sky-400 font-semibold">Casada (Replay)</span>;
                            }
                            if (mode === 'TIMESTAMP') {
                              return <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Casada (Real)</span>;
                            }
                            return <span className="text-slate-500">Nova</span>;
                          })()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() =>
                    setOcrRows((prev) => [
                      ...prev,
                      {
                        exec_id: makeSafeId('pf'),
                        ativo: 'WDO',
                        ativo_base: 'WDO',
                        lado: 'COMPRA',
                        qtd: 1,
                        opened_at: new Date().toISOString().slice(0, 19),
                        closed_at: null,
                        preco_entrada: null,
                        preco_saida: null,
                        res_pontos: 0,
                        mep: null,
                        men: null,
                        res_bruto: 0,
                        custos: 2.5,
                        res_liquido: -2.5,
                        origem: 'PRINT_OCR',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-semibold"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Linha
                </button>
                <div className="flex flex-wrap items-center gap-2">
                  {ocrPreview.matchByExecId.size > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleConfirmOcr(true)}
                      disabled={committing}
                      className="rounded-lg border border-emerald-500/45 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-3.5 py-2 text-xs font-bold hover:bg-emerald-500/20 disabled:opacity-50 transition"
                    >
                      {committing ? 'Conciliando...' : `Atualizar só MEP/MEN das casadas (${ocrPreview.matchByExecId.size})`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleConfirmOcr(false)}
                    disabled={committing}
                    className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50 transition"
                  >
                    {committing ? 'Salvando...' : 'Confirmar e Casar Tudo'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-900 dark:text-sky-200">
            <strong>Conciliação 100% exata (Real e Replay):</strong> no Profit Pro, abra <em>Relatório de Performance → Lista de Operações</em>, selecione as linhas (<strong>Ctrl+A → Ctrl+C</strong>) e dê <strong>Ctrl+V</strong> abaixo. O Diário Vivo atualiza <strong>MEP, MEN, Pontos, Bruto e Líquido</strong> preservando vídeo, operacional, ficha técnica e emocional.
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="file"
              accept=".csv,.txt,.tsv"
              onChange={(e) => handleCsvFile(e.target.files?.[0])}
              className="text-xs text-slate-600 dark:text-slate-400"
            />
            <button
              type="button"
              onClick={() => void handlePasteFromClipboardButton()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/45 bg-sky-500/10 text-sky-700 dark:text-sky-300 px-3 py-1.5 text-xs font-semibold hover:bg-sky-500/20"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              Colar da Área de Transferência
            </button>
          </div>
          <textarea
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
            rows={6}
            placeholder="Dê Ctrl+V aqui com as linhas copiadas da Lista de Operações do Profit Pro (ou carregue um CSV)..."
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 p-3 text-xs font-mono"
          />

          {csvPreview.error && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              {csvPreview.error}
            </div>
          )}

          {csvPreview.rows.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-700 dark:text-slate-200">
                  Prévia: {csvPreview.rows.length} linha(s) ·{' '}
                  <span className="text-emerald-600 dark:text-emerald-400">
                    {csvPreview.matchByExecId.size} casada(s) com o Diário
                  </span>
                  {csvPreview.replayCount > 0 && (
                    <span className="text-sky-600 dark:text-sky-400">
                      {' '}({csvPreview.replayCount} de Replay)
                    </span>
                  )}
                  {csvPreview.rows.length - csvPreview.matchByExecId.size > 0 && (
                    <span className="text-slate-500">
                      {' '}· {csvPreview.rows.length - csvPreview.matchByExecId.size} nova(s)
                    </span>
                  )}
                </span>
              </div>
              <div className="max-h-52 overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-[11px] font-mono tabular-nums">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-400 text-left">
                    <tr>
                      <th className="p-2">Ativo</th>
                      <th className="p-2">Lado</th>
                      <th className="p-2 text-right">Qtd</th>
                      <th className="p-2 text-right">Pts</th>
                      <th className="p-2 text-right">Bruto</th>
                      <th className="p-2 text-right">MEP / MEN</th>
                      <th className="p-2">Vínculo</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {csvPreview.rows.slice(0, 40).map((row, idx) => {
                      const mode = csvPreview.matchByExecId.get(row.exec_id);
                      return (
                        <tr key={`${row.exec_id}_${idx}`}>
                          <td className="p-1.5 font-semibold">{row.ativo_base || row.ativo}</td>
                          <td className="p-1.5">{row.lado ?? '—'}</td>
                          <td className="p-1.5 text-right">{row.qtd ?? '—'}</td>
                          <td className="p-1.5 text-right">
                            {row.res_pontos != null ? (row.res_pontos > 0 ? `+${row.res_pontos}` : row.res_pontos) : '—'}
                          </td>
                          <td className="p-1.5 text-right">{formatMoney(row.res_bruto, workspace.currency_symbol)}</td>
                          <td className="p-1.5 text-right text-emerald-700 dark:text-emerald-300 font-semibold">
                            {row.mep != null ? `+${row.mep}` : '—'} / {row.men != null ? row.men : '—'}
                          </td>
                          <td className="p-1.5 font-sans">
                            {mode === 'TIMESTAMP' ? (
                              <span className="rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 px-1.5 py-0.5 text-[10px] font-bold">
                                Casada (Real)
                              </span>
                            ) : mode === 'REPLAY_SIGNATURE' ? (
                              <span className="rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 px-1.5 py-0.5 text-[10px] font-bold">
                                Casada (Replay)
                              </span>
                            ) : (
                              <span className="rounded bg-slate-500/15 text-slate-600 dark:text-slate-400 px-1.5 py-0.5 text-[10px] font-semibold">
                                Nova
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {csvPreview.matchByExecId.size > 0 && (
              <button
                type="button"
                onClick={() => void handleRunCsv(true)}
                disabled={committing}
                className="rounded-lg border border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 px-4 py-2 text-xs font-bold hover:bg-emerald-500/25 disabled:opacity-50 transition"
              >
                {committing
                  ? 'Conciliando...'
                  : `Atualizar só MEP/MEN das casadas (${csvPreview.matchByExecId.size})`}
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleRunCsv(false)}
              disabled={committing || !csvText.trim()}
              className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50 transition"
            >
              {committing ? 'Processando...' : 'Processar e Casar Tudo'}
            </button>
          </div>
        </div>
      )}

      {resultMsg && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300 font-medium">
          {resultMsg}
        </div>
      )}
    </ModalFrame>
  );
}

// ---------- Manual Operation Modal ----------
export function ManualOpModal({
  open,
  onClose,
  workspace,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  workspace: Workspace;
  onSave: (op: Omit<Operation, 'ownerId' | 'createdAt' | 'updatedAt'>) => Promise<void>;
}) {
  const defaultAtivo = workspace.ativos?.[0]?.ticker || 'WDO';
  const opKeys = Object.keys(workspace.operacionais ?? {});
  const [dt, setDt] = useState(() => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16));
  const [ativo, setAtivo] = useState(defaultAtivo);
  const [lado, setLado] = useState<'COMPRA' | 'VENDA'>('COMPRA');
  const [qtd, setQtd] = useState(1);
  const [operacional, setOperacional] = useState(opKeys[0] ?? '');
  const [kind, setKind] = useState<OperationKind>('EXECUTADA');
  const [pts, setPts] = useState('');
  const [bruto, setBruto] = useState('');
  const [custos, setCustos] = useState('');
  const [liquido, setLiquido] = useState('');
  const [mep, setMep] = useState('');
  const [men, setMen] = useState('');
  const [boa, setBoa] = useState('');
  const [nota, setNota] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setAtivo(workspace.ativos?.[0]?.ticker || 'WDO');
    setOperacional(Object.keys(workspace.operacionais ?? {})[0] ?? '');
  }, [open, workspace.id]);

  const recalcFrom = (nextAtivo: string, nextQtd: number, nextPts: string, nextBruto: string) => {
    const vp = getValorPonto(workspace, nextAtivo) ?? 10;
    const pNum = nextPts !== '' ? Number(nextPts.replace(',', '.')) : null;
    let gVal: number | null = nextBruto !== '' ? Number(nextBruto.replace(',', '.')) : null;
    if (gVal == null && pNum != null && Number.isFinite(pNum)) {
      gVal = roundHalfUp(pNum * nextQtd * vp, 2);
      setBruto(String(gVal));
    }
    const calc = applyCostRule(nextAtivo, nextQtd, gVal, 0, null, workspace);
    setCustos(String(calc.costs));
    setLiquido(calc.net != null ? String(calc.net) : '');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const pNum = pts !== '' ? Number(pts.replace(',', '.')) : null;
      const gNum = bruto !== '' ? Number(bruto.replace(',', '.')) : null;
      const cNum = custos !== '' ? Number(custos.replace(',', '.')) : null;
      const calc = applyCostRule(ativo, qtd, gNum, cNum, liquido !== '' ? Number(liquido.replace(',', '.')) : null, workspace);
      const startedAt = dt.length === 16 ? `${dt}:00` : dt;
      await onSave({
        id: makeSafeId('op'),
        workspaceId: workspace.id,
        kind,
        mode: workspace.default_mode || 'GESTAO',
        operacional: operacional || null,
        started_at: startedAt,
        ended_at: startedAt,
        side_visual: lado,
        protocolo_verbal: kind === 'EXECUTADA',
        lado_bateu: true,
        origem: 'MANUAL',
        nota: nota.trim(),
        corretora: {
          ativo: ativo.toUpperCase().trim(),
          ativo_base: resolveBaseTicker(workspace, ativo),
          lado,
          qtd,
          res_pontos: pNum,
          res_bruto: calc.gross,
          custos: calc.costs,
          res_liquido: calc.net,
        },
        ficha: {
          boa_operacao: boa === 'true' ? true : boa === 'false' ? false : null,
          mep: mep !== '' ? Number(mep.replace(',', '.')) : null,
          men: men !== '' ? Number(men.replace(',', '.')) : null,
        },
      });
      setPts('');
      setBruto('');
      setLiquido('');
      setNota('');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalFrame open={open} title="Lançar Operação Manualmente" widthClass="max-w-xl" onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <label className="block col-span-2 sm:col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
            Data e Hora
            <input
              type="datetime-local"
              value={dt}
              onChange={(e) => setDt(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
              required
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Ativo
            <input
              value={ativo}
              onChange={(e) => {
                setAtivo(e.target.value.toUpperCase());
                recalcFrom(e.target.value.toUpperCase(), qtd, pts, bruto);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono text-slate-900 dark:text-slate-100"
              required
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Lado
            <select
              value={lado}
              onChange={(e) => setLado(e.target.value as 'COMPRA' | 'VENDA')}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="COMPRA">COMPRA</option>
              <option value="VENDA">VENDA</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Qtd
            <input
              type="number"
              min={1}
              value={qtd}
              onChange={(e) => {
                const q = Math.max(1, Number(e.target.value) || 1);
                setQtd(q);
                recalcFrom(ativo, q, pts, bruto);
              }}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Tipo
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as OperationKind)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="EXECUTADA">EXECUTADA</option>
              <option value="IMPULSO">IMPULSO</option>
              <option value="CORREU_ATRAS">CORREU_ATRAS</option>
              <option value="NA_PEDRA">NA_PEDRA</option>
              <option value="DESISTENCIA">DESISTENCIA</option>
            </select>
          </label>
          <label className="block col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
            Operacional
            <select
              value={operacional}
              onChange={(e) => setOperacional(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="">Sem operacional</option>
              {opKeys.map((k) => (
                <option key={k} value={k}>
                  {workspace.operacionais?.[k]?.nome || k}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Boa operação?
            <select
              value={boa}
              onChange={(e) => setBoa(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm text-slate-900 dark:text-slate-100"
            >
              <option value="">—</option>
              <option value="true">Sim (no plano)</option>
              <option value="false">Não (fora)</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Pontos
            <input
              value={pts}
              onChange={(e) => {
                setPts(e.target.value);
                recalcFrom(ativo, qtd, e.target.value, '');
              }}
              placeholder="ex: 2.5"
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Res. Bruto ({workspace.currency_symbol})
            <input
              value={bruto}
              onChange={(e) => {
                setBruto(e.target.value);
                recalcFrom(ativo, qtd, pts, e.target.value);
              }}
              placeholder="ex: 50.00"
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Custos (auto)
            <input
              value={custos}
              onChange={(e) => setCustos(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Líquido (auto)
            <input
              value={liquido}
              onChange={(e) => setLiquido(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            MEP (pts +)
            <input
              value={mep}
              onChange={(e) => setMep(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            MEN (pts -)
            <input
              value={men}
              onChange={(e) => setMen(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>
        </div>

        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
          Observações
          <textarea
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            rows={3}
            className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 text-sm text-slate-900 dark:text-slate-100"
            placeholder="Contexto técnico e emocional da operação..."
          />
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold"
          >
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Salvando...' : 'Salvar Operação'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}

// ---------- Edit Operation Modal ----------
export function EditOpModal({
  op,
  workspace,
  onClose,
  onSave,
}: {
  op: Operation | null;
  workspace: Workspace;
  onClose: () => void;
  onSave: (opId: string, patch: Partial<Operation>) => Promise<void>;
}) {
  const [operacional, setOperacional] = useState('');
  const [kind, setKind] = useState<OperationKind>('EXECUTADA');
  const [ativo, setAtivo] = useState('WDO');
  const [lado, setLado] = useState<'COMPRA' | 'VENDA'>('COMPRA');
  const [qtd, setQtd] = useState(1);
  const [pts, setPts] = useState('');
  const [bruto, setBruto] = useState('');
  const [custos, setCustos] = useState('');
  const [liquido, setLiquido] = useState('');
  const [mep, setMep] = useState('');
  const [men, setMen] = useState('');
  const [boa, setBoa] = useState('');
  const [emo, setEmo] = useState('');
  const [comoSaiu, setComoSaiu] = useState('');
  const [nota, setNota] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!op) return;
    const c = op.corretora ?? {};
    const f = op.ficha ?? {};
    setOperacional(op.operacional ?? '');
    setKind(op.kind);
    setAtivo(c.ativo_base || c.ativo || 'WDO');
    setLado((c.lado === 'VENDA' || op.side_visual === 'VENDA') ? 'VENDA' : 'COMPRA');
    setQtd(Number(c.qtd ?? 1) || 1);
    setPts(c.res_pontos != null ? String(c.res_pontos) : '');
    setBruto(c.res_bruto != null ? String(c.res_bruto) : '');
    setCustos(c.custos != null ? String(c.custos) : '');
    setLiquido(c.res_liquido != null ? String(c.res_liquido) : '');
    setMep(f.mep != null ? String(f.mep) : '');
    setMen(f.men != null ? String(f.men) : '');
    setBoa(f.boa_operacao === true ? 'true' : f.boa_operacao === false ? 'false' : '');
    setEmo(f.emocional ?? '');
    setComoSaiu(f.como_saiu ?? '');
    setNota(op.nota ?? '');
  }, [op]);

  if (!op) return null;
  const opKeys = Object.keys(workspace.operacionais ?? {});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const gNum = bruto !== '' ? Number(bruto.replace(',', '.')) : null;
      const cNum = custos !== '' ? Number(custos.replace(',', '.')) : null;
      const nNum = liquido !== '' ? Number(liquido.replace(',', '.')) : null;
      const calc = applyCostRule(ativo, qtd, gNum, cNum, nNum, workspace);
      await onSave(op.id, {
        operacional: operacional || null,
        kind,
        side_visual: lado,
        nota,
        corretora: {
          ...(op.corretora ?? {}),
          ativo: ativo.toUpperCase().trim(),
          ativo_base: resolveBaseTicker(workspace, ativo),
          lado,
          qtd,
          res_pontos: pts !== '' ? Number(pts.replace(',', '.')) : null,
          res_bruto: calc.gross,
          custos: calc.costs,
          res_liquido: calc.net,
        },
        ficha: {
          ...(op.ficha ?? {}),
          mep: mep !== '' ? Number(mep.replace(',', '.')) : null,
          men: men !== '' ? Number(men.replace(',', '.')) : null,
          boa_operacao: boa === 'true' ? true : boa === 'false' ? false : null,
          emocional: (emo || null) as EmotionalState | null,
          como_saiu: comoSaiu || null,
        },
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalFrame open={Boolean(op)} title="Editar Operação" widthClass="max-w-2xl" onClose={onClose}>
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Operacional
            <select
              value={operacional}
              onChange={(e) => setOperacional(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="">Sem operacional</option>
              {opKeys.map((k) => (
                <option key={k} value={k}>
                  {workspace.operacionais?.[k]?.nome || k}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Tipo
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as OperationKind)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="EXECUTADA">EXECUTADA</option>
              <option value="IMPULSO">IMPULSO</option>
              <option value="CORREU_ATRAS">CORREU_ATRAS</option>
              <option value="NA_PEDRA">NA_PEDRA</option>
              <option value="DESISTENCIA">DESISTENCIA</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Ativo
            <input
              value={ativo}
              onChange={(e) => setAtivo(e.target.value.toUpperCase())}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Lado
            <select
              value={lado}
              onChange={(e) => setLado(e.target.value as 'COMPRA' | 'VENDA')}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="COMPRA">COMPRA</option>
              <option value="VENDA">VENDA</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Qtd
            <input
              type="number"
              min={1}
              value={qtd}
              onChange={(e) => setQtd(Math.max(1, Number(e.target.value) || 1))}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Pontos
            <input
              value={pts}
              onChange={(e) => setPts(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Res. Bruto
            <input
              value={bruto}
              onChange={(e) => setBruto(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Custos
            <input
              value={custos}
              onChange={(e) => setCustos(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Res. Líquido
            <input
              value={liquido}
              onChange={(e) => setLiquido(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            MEP (pts +)
            <input
              value={mep}
              onChange={(e) => setMep(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            MEN (pts -)
            <input
              value={men}
              onChange={(e) => setMen(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-sm font-mono tabular-nums"
            />
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Boa operação?
            <select
              value={boa}
              onChange={(e) => setBoa(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="">—</option>
              <option value="true">Sim (no plano)</option>
              <option value="false">Não (fora)</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
            Emocional
            <select
              value={emo}
              onChange={(e) => setEmo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="">—</option>
              <option value="BOM">BOM</option>
              <option value="NEUTRO">NEUTRO</option>
              <option value="RUIM">RUIM</option>
            </select>
          </label>
          <label className="block col-span-2 text-xs font-medium text-slate-600 dark:text-slate-400">
            Como saiu
            <select
              value={comoSaiu}
              onChange={(e) => setComoSaiu(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-sm"
            >
              <option value="">—</option>
              <option value="No alvo">No alvo</option>
              <option value="Stop gain">Stop gain</option>
              <option value="Stop loss">Stop loss</option>
              <option value="Zerada (na mão)">Zerada (na mão)</option>
            </select>
          </label>
        </div>

        <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
          Observações / Nota do Trader
          <textarea
            value={nota}
            onChange={(e) => setNota(e.target.value)}
            rows={3}
            className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-2 text-sm"
          />
        </label>

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2 text-xs font-semibold">
            Cancelar
          </button>
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50"
          >
            {saving ? 'Salvando...' : 'Salvar Alterações'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
}
