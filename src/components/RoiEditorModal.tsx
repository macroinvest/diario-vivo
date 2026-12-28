import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  CheckCircle2,
  Crosshair,
  EyeOff,
  Hand,
  Maximize2,
  Move,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { SensorRoiKind, SensorRoiRect, SensorSlotConfig } from '../types/diario.ts';
import {
  BOLETA_ROI_KINDS,
  normalizeRectFromDrag,
  OPTIONAL_OCR_ROI_KINDS,
  ROI_KIND_META,
} from '../utils/sensorRoi.ts';
import { shiftBoletaRois } from '../utils/profitOcr.ts';
import { makeSafeId } from '../utils/tradingMath.ts';

interface RoiEditorModalProps {
  slotConfig: SensorSlotConfig;
  workspaceName?: string;
  rtdConnected?: boolean;
  videoEl: HTMLVideoElement | null;
  onSave: (updated: SensorSlotConfig) => Promise<void>;
  onClose: () => void;
}

const ZOOM_STEPS = [1, 1.5, 2, 3, 4, 6];
const QUICK_LABELS: Record<SensorRoiKind, string[]> = {
  qtd: ['Qtd', 'Qtd (Boleta)', 'Qtd / Pílula'],
  medio: ['Médio', 'Preço Médio'],
  bid_ask: ['Bid / Ask', 'Book Topo'],
  res_aberto: ['Res. Aberto', 'Res. Aberto (R$)'],
  res_dia: ['Res. do Dia', 'Res. do Dia (R$)'],
  ultimo: ['Último (Last)', 'Preço Atual', 'Último Negócio'],
  relatorio_ops: ['Relatório Operações', 'Tabela MEP/MEN', 'Lista de Operações'],
  posicao: ['Posição / Contratos', 'Ativo / Lado'],
  resultado: ['Resultado (pts)', 'Resultado (R$)'],
  superdom: ['SuperDOM', 'Preço Atual'],
  grafico: ['Gráfico', 'Ordem no Gráfico'],
  times: ['Times & Trades', 'Lista de Ordens'],
  privacidade: ['Saldo / Conta', 'Nome / Cabeçalho'],
};
const BOLETA_SET = new Set<SensorRoiKind>(BOLETA_ROI_KINDS);
const SINGLE_OCR_SET = new Set<SensorRoiKind>([...BOLETA_ROI_KINDS, ...OPTIONAL_OCR_ROI_KINDS]);

/**
 * Captures the FULL native resolution of the monitor frame (no downscale blur)
 * so zooming 200%-600% onto Profit Pro's tiny boleta numbers stays crisp.
 */
function captureFullResSnapshot(video: HTMLVideoElement | null): { url: string; width: number; height: number } | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  const w = video.videoWidth;
  const h = video.videoHeight;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  // PNG keeps tiny broker digits 100% razor sharp when zoomed in
  return { url: canvas.toDataURL('image/png'), width: w, height: h };
}

export function RoiEditorModal({
  slotConfig,
  workspaceName,
  rtdConnected = false,
  videoEl,
  onSave,
  onClose,
}: RoiEditorModalProps) {
  const [name, setName] = useState(slotConfig.name);
  const [enabled, setEnabled] = useState(slotConfig.enabled);
  const [rois, setRois] = useState<SensorRoiRect[]>(slotConfig.rois);
  const [selectedKind, setSelectedKind] = useState<SensorRoiKind>('qtd');
  const [nextLabel, setNextLabel] = useState('');
  const [moveGroupTool, setMoveGroupTool] = useState(false);
  const [shiftNotice, setShiftNotice] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ url: string; width: number; height: number } | null>(() =>
    captureFullResSnapshot(videoEl)
  );
  const [saving, setSaving] = useState(false);

  // Zoom & Pan state
  const [zoom, setZoom] = useState<number>(1);
  const [panTool, setPanTool] = useState(false);
  const [spaceDown, setSpaceDown] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const panStartRef = useRef<{ x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);

  // Drag drawing / group-move state (normalized 0..1)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const groupDragRef = useRef<{ x: number; y: number; baseRois: SensorRoiRect[] } | null>(null);
  const [draftRect, setDraftRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const activePan = panTool || spaceDown;
  const activeGroupDrag = moveGroupTool && !activePan;

  const refreshSnapshot = useCallback(() => {
    setSnapshot(captureFullResSnapshot(videoEl));
  }, [videoEl]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        e.preventDefault();
        setSpaceDown(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [onClose]);

  const didAutoFocusRef = useRef(false);
  const pendingInitialCenterRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const scrollViewportToRect = useCallback(
    (r: { x: number; y: number; w: number; h: number }, instant = false) => {
      const vp = viewportRef.current;
      const stage = stageRef.current;
      if (!vp || !stage) return;
      const sRect = stage.getBoundingClientRect();
      if (sRect.width <= 0 || sRect.height <= 0) return;
      const cx = (r.x + r.w / 2) * sRect.width;
      const cy = (r.y + r.h / 2) * sRect.height;
      vp.scrollTo({
        left: Math.max(0, cx - vp.clientWidth / 2),
        top: Math.max(0, cy - vp.clientHeight / 2),
        behavior: instant ? 'auto' : 'smooth',
      });
    },
    []
  );

  const applyZoom = useCallback((nextZoomRaw: number, anchorClient?: { x: number; y: number }) => {
    const nextZoom = Math.max(1, Math.min(6, Number(nextZoomRaw.toFixed(2))));
    const vp = viewportRef.current;
    const stage = stageRef.current;
    pendingInitialCenterRef.current = null;
    if (nextZoom > 1) {
      setPanTool(true);
      setMoveGroupTool(false);
    } else {
      setPanTool(false);
    }
    if (!vp || !stage || !anchorClient) {
      setZoom(nextZoom);
      if (nextZoom === 1 && vp) {
        vp.scrollTo({ left: 0, top: 0 });
      }
      return;
    }

    const stageRect = stage.getBoundingClientRect();
    const vpRect = vp.getBoundingClientRect();
    const normX = stageRect.width > 0 ? Math.max(0, Math.min(1, (anchorClient.x - stageRect.left) / stageRect.width)) : 0.5;
    const normY = stageRect.height > 0 ? Math.max(0, Math.min(1, (anchorClient.y - stageRect.top) / stageRect.height)) : 0.5;
    const relX = anchorClient.x - vpRect.left;
    const relY = anchorClient.y - vpRect.top;

    setZoom(nextZoom);
    window.requestAnimationFrame(() => {
      const nextVp = viewportRef.current;
      const nextStage = stageRef.current;
      if (!nextVp || !nextStage) return;
      const sRect = nextStage.getBoundingClientRect();
      nextVp.scrollLeft = Math.max(0, normX * sRect.width - relX);
      nextVp.scrollTop = Math.max(0, normY * sRect.height - relY);
    });
  }, []);

  const zoomToNormalizedRect = useCallback(
    (r: { x: number; y: number; w: number; h: number }, opts?: { instant?: boolean; minZoom?: number; maxZoom?: number }) => {
      const minZ = opts?.minZoom ?? 1.5;
      const maxZ = opts?.maxZoom ?? 6;
      const targetZoom = Math.max(minZ, Math.min(maxZ, 0.55 / Math.max(r.w, r.h, 0.08)));
      const nextZoom = Number(targetZoom.toFixed(2));
      setZoom(nextZoom);
      setPanTool(true);
      setMoveGroupTool(false);
      window.requestAnimationFrame(() => {
        scrollViewportToRect(r, Boolean(opts?.instant));
      });
    },
    [scrollViewportToRect]
  );

  // Open already zoomed (~300-400%) on the saved boleta / QTD block with Mover (hand pan) active
  useEffect(() => {
    if (didAutoFocusRef.current) return;
    didAutoFocusRef.current = true;
    const boletaRois = slotConfig.rois.filter((r) => BOLETA_SET.has(r.kind));
    const qtdRoi = slotConfig.rois.find((r) => r.kind === 'qtd');
    if (boletaRois.length > 0) {
      const minX = Math.min(...boletaRois.map((r) => r.x));
      const minY = Math.min(...boletaRois.map((r) => r.y));
      const maxX = Math.max(...boletaRois.map((r) => r.x + r.w));
      const maxY = Math.max(...boletaRois.map((r) => r.y + r.h));
      const target = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      pendingInitialCenterRef.current = target;
      zoomToNormalizedRect(target, { instant: true, minZoom: 3, maxZoom: 4 });
      return;
    }
    if (qtdRoi) {
      pendingInitialCenterRef.current = qtdRoi;
      zoomToNormalizedRect(qtdRoi, { instant: true, minZoom: 3, maxZoom: 4 });
    }
  }, [slotConfig.rois, zoomToNormalizedRect]);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey || zoom > 1 || e.deltaY < 0) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      applyZoom(zoom * factor, { x: e.clientX, y: e.clientY });
    }
  };

  const toNormPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleViewportPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const shouldPan = activePan || e.button === 1;
    if (!shouldPan) return;
    const vp = viewportRef.current;
    if (!vp) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    panStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
    };
    setIsPanning(true);
  };

  const handleViewportPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panStartRef.current) return;
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollLeft = panStartRef.current.scrollLeft - (e.clientX - panStartRef.current.x);
    vp.scrollTop = panStartRef.current.scrollTop - (e.clientY - panStartRef.current.y);
  };

  const handleViewportPointerUp = () => {
    if (!panStartRef.current) return;
    panStartRef.current = null;
    setIsPanning(false);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePan || e.button !== 0) return;
    const pt = toNormPoint(e.clientX, e.clientY);
    if (!pt) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    if (activeGroupDrag) {
      groupDragRef.current = { x: pt.x, y: pt.y, baseRois: rois };
      setShiftNotice(null);
      return;
    }
    dragStartRef.current = pt;
    setDraftRect({ x: pt.x, y: pt.y, w: 0, h: 0 });
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (groupDragRef.current) {
      const pt = toNormPoint(e.clientX, e.clientY);
      if (!pt) return;
      const dx = pt.x - groupDragRef.current.x;
      const dy = pt.y - groupDragRef.current.y;
      setRois(shiftBoletaRois(groupDragRef.current.baseRois, dx, dy));
      return;
    }
    if (!dragStartRef.current) return;
    const pt = toNormPoint(e.clientX, e.clientY);
    if (!pt) return;
    const norm = normalizeRectFromDrag(dragStartRef.current.x, dragStartRef.current.y, pt.x, pt.y);
    if (norm) {
      setDraftRect(norm);
    } else {
      setDraftRect({
        x: Math.min(dragStartRef.current.x, pt.x),
        y: Math.min(dragStartRef.current.y, pt.y),
        w: Math.abs(pt.x - dragStartRef.current.x),
        h: Math.abs(pt.y - dragStartRef.current.y),
      });
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (groupDragRef.current) {
      groupDragRef.current = null;
      setShiftNotice('Bloco da boleta reposicionado.');
      return;
    }
    if (!dragStartRef.current) return;
    const pt = toNormPoint(e.clientX, e.clientY);
    const start = dragStartRef.current;
    dragStartRef.current = null;
    setDraftRect(null);
    if (!pt) return;

    const norm = normalizeRectFromDrag(start.x, start.y, pt.x, pt.y);
    if (!norm) return;

    const meta = ROI_KIND_META[selectedKind];
    const label = nextLabel.trim() || meta.label;
    const isSingleOcrKind = SINGLE_OCR_SET.has(selectedKind);

    setRois((prev) => {
      if (isSingleOcrKind) {
        const existing = prev.find((r) => r.kind === selectedKind);
        const newRect: SensorRoiRect = {
          id: existing ? existing.id : makeSafeId('roi'),
          label: label.slice(0, 40),
          kind: selectedKind,
          ...norm,
        };
        if (existing) {
          return prev.map((r) => (r.id === existing.id ? newRect : r));
        }
        if (prev.length >= 12) return prev;
        return [...prev, newRect];
      }

      if (prev.length >= 12) return prev;
      return [
        ...prev,
        {
          id: makeSafeId('roi'),
          label: label.slice(0, 40),
          kind: selectedKind,
          ...norm,
        },
      ];
    });
    setNextLabel('');
  };

  const nudgeBoletaBlock = (dx: number, dy: number) => {
    setRois((prev) => {
      const next = shiftBoletaRois(prev, dx, dy);
      setShiftNotice('Bloco da boleta ajustado.');
      return next;
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave({
        slot: slotConfig.slot,
        name: name.trim().slice(0, 40) || `Tela ${slotConfig.slot}`,
        enabled,
        rois,
      });
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const activeMeta = ROI_KIND_META[selectedKind];
  const quickSuggestions = QUICK_LABELS[selectedKind] ?? [];
  const labelFontSize = zoom >= 3 ? '12px' : zoom >= 2 ? '11px' : '10px';
  const boletaCount = BOLETA_ROI_KINDS.filter((k) => rois.some((r) => r.kind === k)).length;
  const hasUltimo = rois.some((r) => r.kind === 'ultimo');
  const hasRelatorioOps = rois.some((r) => r.kind === 'relatorio_ops');

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-[2px] flex items-center justify-center p-2 sm:p-3">
      <div className="w-[97vw] max-w-[1680px] h-[94vh] rounded-2xl border border-slate-700 bg-[#0F141C] text-slate-100 shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-800 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Crosshair className="w-4 h-4 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold truncate">
                  Olho do Sensor (ROI) — Tela {slotConfig.slot}: {name || slotConfig.name}
                </h3>
                {workspaceName && (
                  <span
                    className="inline-flex items-center rounded-md border border-sky-500/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-sky-200 shrink-0"
                    title="As máscaras salvas pertencem a este workspace"
                  >
                    Workspace: {workspaceName}
                  </span>
                )}
                {snapshot && (
                  <span className="text-[10px] font-mono font-normal text-slate-400">
                    {snapshot.width}×{snapshot.height} nativo
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400">
                Use a <strong>roda do mouse</strong> ou os botões de zoom para ampliar a boleta até <strong>600%</strong>. Segure <strong>Espaço</strong> (ou ative <strong>Mover</strong>) para arrastar a imagem.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {videoEl && (
              <button
                type="button"
                onClick={refreshSnapshot}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
              >
                <RefreshCw className="w-3 h-3" />
                Capturar novo frame
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 grid lg:grid-cols-12">
          {/* Left: Zoomable Full-Resolution Canvas */}
          <div className="lg:col-span-9 min-h-0 flex flex-col bg-[#070A0F]">
            {/* Top Toolbar: Sensor Types + Zoom/Pan Controls */}
            <div className="flex flex-col gap-1.5 px-3 py-2 border-b border-slate-800/80 bg-[#0B0F16] shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 mr-1">
                    OCR 0-Token:
                  </span>
                  {BOLETA_ROI_KINDS.map((k) => {
                    const m = ROI_KIND_META[k];
                    const active = selectedKind === k;
                    const exists = rois.some((r) => r.kind === k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setSelectedKind(k);
                          setPanTool(false);
                          setMoveGroupTool(false);
                        }}
                        title={m.description}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                          active && !panTool && !moveGroupTool
                            ? 'text-white border-white/70 shadow-sm'
                            : exists
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200 hover:border-emerald-400'
                              : 'border-slate-700/80 text-slate-300 hover:border-slate-500'
                        }`}
                        style={active && !panTool && !moveGroupTool ? { backgroundColor: m.badgeBg } : undefined}
                      >
                        {exists ? <CheckCircle2 className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {m.shortLabel}
                      </button>
                    );
                  })}
                  <span className="text-slate-700 mx-0.5 hidden sm:inline">·</span>
                  {OPTIONAL_OCR_ROI_KINDS.map((k) => {
                    const m = ROI_KIND_META[k];
                    const active = selectedKind === k;
                    const exists = rois.some((r) => r.kind === k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setSelectedKind(k);
                          setPanTool(false);
                          setMoveGroupTool(false);
                        }}
                        title={m.description}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                          active && !panTool && !moveGroupTool
                            ? 'text-white border-white/70 shadow-sm'
                            : exists
                              ? 'border-pink-500/50 bg-pink-500/15 text-pink-200 hover:border-pink-400'
                              : 'border-dashed border-pink-500/45 text-pink-200/80 hover:border-pink-400 hover:text-pink-100'
                        }`}
                        style={active && !panTool && !moveGroupTool ? { backgroundColor: m.badgeBg } : undefined}
                      >
                        {exists ? <CheckCircle2 className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                        {m.shortLabel}
                      </button>
                    );
                  })}
                  <span className="text-slate-700 mx-1 hidden sm:inline">|</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKind('privacidade');
                      setPanTool(false);
                      setMoveGroupTool(false);
                    }}
                    title={ROI_KIND_META.privacidade.description}
                    className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                      selectedKind === 'privacidade' && !panTool && !moveGroupTool
                        ? 'text-white border-white/60 shadow-sm'
                        : 'border-slate-700/70 text-slate-300 hover:text-white hover:border-slate-500'
                    }`}
                    style={selectedKind === 'privacidade' && !panTool && !moveGroupTool ? { backgroundColor: ROI_KIND_META.privacidade.badgeBg } : undefined}
                  >
                    <EyeOff className="w-3 h-3" />
                    {ROI_KIND_META.privacidade.shortLabel}
                  </button>
                </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setPanTool((v) => {
                      const next = !v;
                      if (next) setMoveGroupTool(false);
                      return next;
                    });
                  }}
                  title="Mover / arrastar a imagem ampliada (ou segure Espaço)"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition ${
                    activePan
                      ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700/80 text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <Hand className="w-3 h-3" />
                  Mover
                </button>
                <button
                  type="button"
                  disabled={boletaCount === 0}
                  onClick={() => {
                    setMoveGroupTool((v) => {
                      const next = !v;
                      if (next) setPanTool(false);
                      return next;
                    });
                  }}
                  title="Arrastar todas as caixas da boleta (QTD, MED, BID, RA, RD) juntas"
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition disabled:opacity-40 ${
                    activeGroupDrag
                      ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                      : 'border-slate-700/80 text-slate-300 hover:border-sky-400/60 hover:text-white'
                  }`}
                >
                  <Move className="w-3 h-3 text-sky-400" />
                  {activeGroupDrag ? 'Parar bloco' : 'Arrastar bloco'}
                </button>
                {boletaCount > 0 && (
                  <div className="flex items-center rounded border border-slate-700 bg-slate-900 overflow-hidden mr-1">
                    <button
                      type="button"
                      aria-label="Mover bloco para esquerda"
                      title="Ajuste fino: esquerda"
                      onClick={() => nudgeBoletaBlock(-0.002, 0)}
                      className="p-1 text-slate-300 hover:bg-slate-800"
                    >
                      <ArrowLeft className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Mover bloco para cima"
                      title="Ajuste fino: cima"
                      onClick={() => nudgeBoletaBlock(0, -0.002)}
                      className="p-1 text-slate-300 hover:bg-slate-800"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Mover bloco para baixo"
                      title="Ajuste fino: baixo"
                      onClick={() => nudgeBoletaBlock(0, 0.002)}
                      className="p-1 text-slate-300 hover:bg-slate-800"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      aria-label="Mover bloco para direita"
                      title="Ajuste fino: direita"
                      onClick={() => nudgeBoletaBlock(0.002, 0)}
                      className="p-1 text-slate-300 hover:bg-slate-800"
                    >
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => applyZoom(zoom / 1.35)}
                  disabled={zoom <= 1}
                  title="Diminuir zoom"
                  className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <div className="flex items-center rounded border border-slate-700 bg-slate-900 overflow-hidden">
                  {ZOOM_STEPS.map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => applyZoom(z)}
                      className={`px-1.5 py-1 text-[10px] font-mono font-semibold transition ${
                        Math.abs(zoom - z) < 0.08
                          ? 'bg-emerald-500 text-slate-950'
                          : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {z === 1 ? '100%' : `${Math.round(z * 100)}%`}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => applyZoom(zoom * 1.35)}
                  disabled={zoom >= 6}
                  title="Aumentar zoom"
                  className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 disabled:opacity-40"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => applyZoom(1)}
                  title="Ajustar tela inteira"
                  className="rounded border border-slate-700 p-1 text-slate-300 hover:bg-slate-800 ml-0.5"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                </button>
              </div>
              </div>
            </div>

            {/* Scrollable Zoom Viewport */}
            <div
              ref={viewportRef}
              onWheel={handleWheel}
              onPointerDown={handleViewportPointerDown}
              onPointerMove={handleViewportPointerMove}
              onPointerUp={handleViewportPointerUp}
              onPointerCancel={handleViewportPointerUp}
              className={`flex-1 min-h-0 overflow-auto p-3 flex items-start justify-start ${
                activePan ? (isPanning ? 'cursor-grabbing' : 'cursor-grab') : ''
              }`}
            >
              <div
                ref={stageRef}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                className={`relative shrink-0 overflow-hidden rounded-lg border border-slate-700 bg-slate-950 select-none touch-none ${
                  activePan
                    ? 'pointer-events-none'
                    : activeGroupDrag
                      ? 'cursor-move'
                      : 'cursor-crosshair'
                } ${zoom === 1 ? 'mx-auto my-auto' : ''}`}
                style={{
                  width: `${zoom * 100}%`,
                  aspectRatio: snapshot ? undefined : '16 / 9',
                }}
              >
                {snapshot ? (
                  <img
                    src={snapshot.url}
                    alt={`Preview Tela ${slotConfig.slot}`}
                    draggable={false}
                    onLoad={() => {
                      const target = pendingInitialCenterRef.current;
                      if (target) {
                        pendingInitialCenterRef.current = null;
                        scrollViewportToRect(target, true);
                      }
                    }}
                    className="w-full h-auto block pointer-events-none"
                    style={zoom >= 2 ? { imageRendering: 'auto' } : undefined}
                  />
                ) : (
                  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-center px-6 pointer-events-none bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:20px_20px]">
                    <Camera className="w-7 h-7 text-slate-500" />
                    <p className="text-xs text-slate-400 max-w-sm leading-relaxed">
                      Esta tela ainda não está conectada ao vivo. Conecte a{' '}
                      <strong>Tela {slotConfig.slot}</strong> na aba Ao Vivo para capturar o frame nativo e dar zoom
                      com precisão nos números do Profit/Tryd.
                    </p>
                  </div>
                )}

                {/* Saved ROI boxes */}
                {rois.map((r) => {
                  const m = ROI_KIND_META[r.kind];
                  return (
                    <div
                      key={r.id}
                      className="absolute pointer-events-none rounded-[2px]"
                      style={{
                        left: `${r.x * 100}%`,
                        top: `${r.y * 100}%`,
                        width: `${r.w * 100}%`,
                        height: `${r.h * 100}%`,
                        border: `2px solid ${m.stroke}`,
                        backgroundColor: m.fill,
                      }}
                    >
                      <span
                        className="absolute -top-5 left-0 rounded-t px-1.5 py-0.5 font-bold text-white whitespace-nowrap shadow"
                        style={{ backgroundColor: m.badgeBg, fontSize: labelFontSize }}
                      >
                        {m.shortLabel}: {r.label}
                      </span>
                    </div>
                  );
                })}

                {/* Active drag preview */}
                {draftRect && (
                  <div
                    className="absolute pointer-events-none rounded-[2px]"
                    style={{
                      left: `${draftRect.x * 100}%`,
                      top: `${draftRect.y * 100}%`,
                      width: `${draftRect.w * 100}%`,
                      height: `${draftRect.h * 100}%`,
                      border: `2px dashed ${activeMeta.stroke}`,
                      backgroundColor: activeMeta.fill,
                    }}
                  />
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-t border-slate-800/80 text-[11px] text-slate-400 shrink-0">
              <span>
                {activePan ? (
                  <>
                    Modo <strong className="text-amber-300">Mover</strong> — arraste para navegar até a boleta. Solte <strong>Espaço</strong> ou clique em um tipo acima para desenhar.
                  </>
                ) : activeGroupDrag ? (
                  <>
                    Modo <strong className="text-sky-300">Arrastar todas juntas</strong> — clique e arraste na tela para reposicionar todo o bloco da boleta ({boletaCount}/5).
                  </>
                ) : (
                  <>
                    Desenhando: <strong className="text-slate-100">{activeMeta.label}</strong> — {activeMeta.description}
                  </>
                )}
              </span>
              <span className="font-mono">
                {shiftNotice ? <span className="text-emerald-400 mr-2">{shiftNotice}</span> : null}
                Zoom {Math.round(zoom * 100)}% · {rois.length}/12 máscaras
              </span>
            </div>
          </div>

          {/* Right: Slot Settings & ROI List (single scroll area + fixed sticky footer) */}
          <div className="lg:col-span-3 min-h-0 border-t lg:border-t-0 lg:border-l border-slate-800 flex flex-col overflow-hidden bg-[#0F141C]">
            <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
              <div className="space-y-3 text-xs">
                <label className="block">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Nome fixo da Tela {slotConfig.slot}
                  </span>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={40}
                    placeholder="Ex: Boleta / Posição"
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                  />
                </label>

                <label className="flex items-center gap-2 cursor-pointer text-slate-300 text-[11px]">
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    className="accent-emerald-500"
                  />
                  Incluir na conexão rápida (não desativa o OCR)
                </label>

                <div className="space-y-1.5">
                  <label className="block">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Rótulo da próxima caixa
                    </span>
                    <input
                      value={nextLabel}
                      onChange={(e) => setNextLabel(e.target.value)}
                      maxLength={40}
                      placeholder={`Ex: ${activeMeta.label}`}
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    />
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {quickSuggestions.map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => setNextLabel(lbl)}
                        className={`rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                          nextLabel === lbl
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                            : 'border-slate-700 text-slate-400 hover:text-slate-200 hover:border-slate-500'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-2.5 text-[11px] text-emerald-100/90 leading-relaxed space-y-1.5">
                <div className="font-bold text-emerald-300 flex items-center justify-between gap-2">
                  <span>OCR Local · 0 tokens</span>
                  <span className="font-mono text-[10px]">
                    {boletaCount}/5 boleta
                    {rtdConnected ? ' · RTD' : hasUltimo ? ' · +LAST' : ''}
                    {hasRelatorioOps ? ' · +REL' : ''}
                  </span>
                </div>
                <p className="text-slate-300">
                  Dê zoom <strong>300%–400%</strong> e marque as 5 linhas da boleta Profit Pro (<strong>QTD, MED, BID, RA, RD</strong>).
                  Deixe <strong>Res. Aberto</strong> e <strong>Res. do Dia</strong> em <strong>R$</strong>.{' '}
                  {rtdConnected ? (
                    <span className="text-emerald-300 font-semibold">
                      RTD conectado (LAST via OCR dispensado).
                    </span>
                  ) : (
                    <>
                      Opcional: marque <strong className="text-pink-300">LAST</strong> no último preço.
                    </>
                  )}{' '}
                  Para <strong>MEP/MEN 100% oficiais</strong> (Camada 2), marque{' '}
                  <strong className="text-cyan-300">REL</strong> pegando o cabeçalho + linhas visíveis da aba{' '}
                  <em>Operações</em> do Relatório de Performance.
                </p>
                <div className="grid grid-cols-7 gap-1 pt-0.5">
                  {BOLETA_ROI_KINDS.map((k) => {
                    const ok = rois.some((r) => r.kind === k);
                    return (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setSelectedKind(k);
                          setPanTool(false);
                          setMoveGroupTool(false);
                        }}
                        className={`rounded border px-1 py-0.5 text-[10px] font-mono font-bold transition ${
                          ok
                            ? 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200'
                            : 'border-slate-700 bg-slate-900/60 text-slate-400 hover:border-slate-500'
                        }`}
                      >
                        {ROI_KIND_META[k].shortLabel}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKind('ultimo');
                      setPanTool(false);
                      setMoveGroupTool(false);
                    }}
                    title={
                      rtdConnected
                        ? 'Dispensado enquanto o RTD Local está conectado (opcional como plano B)'
                        : ROI_KIND_META.ultimo.description
                    }
                    className={`rounded border px-1 py-0.5 text-[10px] font-mono font-bold transition ${
                      rtdConnected
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                        : hasUltimo
                          ? 'border-pink-500/60 bg-pink-500/20 text-pink-200'
                          : 'border-dashed border-pink-500/45 bg-slate-900/60 text-pink-300/80 hover:border-pink-400'
                    }`}
                  >
                    {rtdConnected ? 'RTD' : 'LAST'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedKind('relatorio_ops');
                      setPanTool(false);
                      setMoveGroupTool(false);
                    }}
                    title={ROI_KIND_META.relatorio_ops.description}
                    className={`rounded border px-1 py-0.5 text-[10px] font-mono font-bold transition ${
                      hasRelatorioOps
                        ? 'border-cyan-400/70 bg-cyan-500/25 text-cyan-100'
                        : 'border-dashed border-cyan-500/50 bg-slate-900/60 text-cyan-300/85 hover:border-cyan-400'
                    }`}
                  >
                    REL
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Máscaras salvas ({rois.length})
                  </span>
                  {rois.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setRois([])}
                      className="text-[11px] font-semibold text-rose-400 hover:underline"
                    >
                      Limpar
                    </button>
                  )}
                </div>

                {rois.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500 leading-relaxed">
                    Dê zoom na região desejada e arraste para criar sua primeira máscara.
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    {rois.map((r) => {
                      const m = ROI_KIND_META[r.kind];
                      return (
                        <div
                          key={r.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-2 text-[11px]"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className="inline-block w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: m.stroke }}
                              />
                              <span className="font-semibold truncate text-slate-100">{r.label}</span>
                            </div>
                            <div className="font-mono text-[10px] text-slate-500 mt-0.5">
                              {m.shortLabel} · {Math.round(r.w * 100)}% × {Math.round(r.h * 100)}%
                            </div>
                          </div>
                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => zoomToNormalizedRect(r)}
                              title="Dar zoom nesta máscara"
                              className="p-1 text-slate-400 hover:text-sky-400"
                            >
                              <Search className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setRois((prev) => prev.filter((item) => item.id !== r.id))}
                              title="Remover máscara"
                              className="p-1 text-slate-500 hover:text-rose-400"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>

            <div className="shrink-0 flex items-center gap-2 px-4 py-3 border-t border-slate-800 bg-[#0F141C]">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 rounded-lg border border-slate-700 py-2 text-xs font-semibold text-slate-300 hover:bg-slate-800"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 text-slate-950 py-2 text-xs font-bold hover:opacity-90 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Salvando...' : 'Salvar Máscaras'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
