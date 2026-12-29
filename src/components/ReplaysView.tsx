import { useEffect, useMemo, useRef, useState, type InputHTMLAttributes } from 'react';
import {
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Link2,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Save,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ALINHAMENTO_EXTERNO_OPTIONS,
  ALINHAMENTO_INTERNO_OPTIONS,
  ALVO_EM_OPTIONS,
  COMO_SAIU_OPTIONS,
  EMOCIONAL_PALAVRA_OPTIONS,
  LEITURA_FLUXO_OPTIONS,
  LIBRARY_TAG_OPTIONS,
  MOTIVADOR_ENTRADA_OPTIONS,
  NOTA_EXECUCAO_OPTIONS,
  POI_OPTIONS,
  SAIDA_POR_OPTIONS,
  SALDO_AGRESSAO_OPTIONS,
  SENTIMENTOS_FECHADOS,
  STOP_ATRAS_OPTIONS,
  TIPO_MERCADO_OPTIONS,
  type FichaTecnica,
  type Operation,
  type Workspace,
} from '../types/diario.ts';
import { formatMoney } from '../utils/tradingMath.ts';
import { mapEmocionalPalavraToState } from '../utils/postTradeWorkflow.ts';
import { isVideoFileName, matchLocalVideoIndex, parseVideoUrl } from '../utils/videoUrl.ts';
import { getTradeKeyframes } from '../services/keyframeStore.ts';
import {
  deleteTradeVideo,
  getTradeVideos,
  listSavedVideoIds,
  type SavedVideoRecord,
} from '../services/videoStore.ts';
import {
  estimateKeyframeAuditTokens,
  KEYFRAME_MOMENT_META,
  type TradeKeyframe,
} from '../utils/tradeKeyframes.ts';
import {
  getDesktopApi,
  isDesktopApp,
  type DesktopReplayFileRecord,
} from '../utils/desktopBridge.ts';
import {
  buildDefaultMosaicLayout,
  computeQuadrantZoomTransform,
  inferReplayMosaicLayout,
  type MosaicVideoLayout,
  type MosaicZoomTarget,
} from '../utils/mosaicPlayer.ts';

function toggleInList(list: string[] | undefined, value: string): string[] {
  const arr = list ?? [];
  return arr.includes(value) ? arr.filter((x) => x !== value) : [...arr, value];
}

interface MountedVideoFile {
  file: File;
  name: string;
  relativePath: string;
}

interface TheaterVideoState {
  url: string;
  title: string;
  resolution?: string;
  fps?: number;
  initialTime: number;
  mosaicLayout?: MosaicVideoLayout | null;
}

const FOLDER_INPUT_ATTRS = {
  webkitdirectory: '',
  directory: '',
} as InputHTMLAttributes<HTMLInputElement>;

export function ReplaysView({
  workspace,
  operations,
  selectedId,
  onSelect,
  onUpdateOperation,
  onAnalyzeWithAi,
  analyzingId,
  onOpenImport,
  notify,
}: {
  workspace: Workspace;
  operations: Operation[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onUpdateOperation: (opId: string, patch: Partial<Operation>) => Promise<void>;
  onAnalyzeWithAi: (op: Operation, opts?: { includeKeyframes?: boolean }) => Promise<void>;
  analyzingId: string | null;
  onOpenImport: () => void;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}) {
  const [kindFilter, setKindFilter] = useState('ALL');
  const [inspTab, setInspTab] = useState<'ai' | 'ficha' | 'chat'>('ficha');

  // Local single-file overrides per operation id (kept in browser memory)
  const [manualFiles, setManualFiles] = useState<Record<string, File>>({});
  // Mounted local folder (e.g. sessoes/) for instant auto-matching without uploading
  const [folderFiles, setFolderFiles] = useState<MountedVideoFile[]>([]);
  const [folderName, setFolderName] = useState('');
  const [savedVideoIds, setSavedVideoIds] = useState<Set<string>>(() => new Set());
  const [savedVideos, setSavedVideos] = useState<SavedVideoRecord[]>([]);
  const [slotUrls, setSlotUrls] = useState<Array<{ rec: SavedVideoRecord; url: string; mosaicLayout?: MosaicVideoLayout | null }>>([]);
  const [localObjectUrl, setLocalObjectUrl] = useState<string | null>(null);
  const desktopMode = isDesktopApp();
  const [desktopReplays, setDesktopReplays] = useState<DesktopReplayFileRecord[]>([]);

  // Cloud link editor state
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  const [savingLink, setSavingLink] = useState(false);

  // Native <video> player state
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [curTime, setCurTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [mosaicZoom, setMosaicZoom] = useState<MosaicZoomTarget>('ALL');
  const [detectedVideoDims, setDetectedVideoDims] = useState<{ w: number; h: number } | null>(null);

  // Ficha & note state
  const [fichaDraft, setFichaDraft] = useState<FichaTecnica>({});
  const [notaDraft, setNotaDraft] = useState('');
  const [libTag, setLibTag] = useState('');
  const [saving, setSaving] = useState(false);

  // Saved audit keyframes (local IndexedDB)
  const [keyframes, setKeyframes] = useState<TradeKeyframe[]>([]);
  const [includeKeyframesInAudit, setIncludeKeyframesInAudit] = useState(true);
  const [previewKeyframe, setPreviewKeyframe] = useState<TradeKeyframe | null>(null);
  const [theaterVideo, setTheaterVideo] = useState<TheaterVideoState | null>(null);
  const [theaterZoom, setTheaterZoom] = useState<MosaicZoomTarget>('ALL');
  const [theaterSpeed, setTheaterSpeed] = useState<number>(1);

  const videoRef = useRef<HTMLVideoElement>(null);
  const slotVideoRefs = useRef<Map<number, HTMLVideoElement>>(new Map());
  const theaterStageRef = useRef<HTMLDivElement>(null);
  const theaterVideoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!theaterVideo) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        if (document.fullscreenElement) {
          void document.exitFullscreen?.().catch(() => undefined);
        }
        setTheaterVideo(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [theaterVideo]);

  // Precompute local folder match for every operation
  const folderMatches = useMemo(() => {
    const map: Record<string, MountedVideoFile> = {};
    if (folderFiles.length === 0) return map;
    for (const op of operations) {
      const idx = matchLocalVideoIndex(op, folderFiles);
      if (idx >= 0) map[op.id] = folderFiles[idx];
    }
    return map;
  }, [operations, folderFiles]);

  // Auto-index local Windows replays folder in Diário Vivo Desktop (zero folder picker needed)
  useEffect(() => {
    const desktopApi = getDesktopApi();
    if (!desktopApi) {
      setDesktopReplays([]);
      return;
    }
    let cancelled = false;
    void desktopApi
      .listReplayFiles(workspace.id)
      .then((files) => {
        if (!cancelled) setDesktopReplays(Array.isArray(files) ? files : []);
      })
      .catch(() => {
        if (!cancelled) setDesktopReplays([]);
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, operations]);

  const desktopReplaysByOp = useMemo(() => {
    const map: Record<string, DesktopReplayFileRecord[]> = {};
    if (desktopReplays.length === 0) return map;
    for (const r of desktopReplays) {
      if (r.opId) {
        if (!map[r.opId]) map[r.opId] = [];
        map[r.opId].push(r);
      }
    }
    const unmatchedFiles = desktopReplays.filter((r) => !r.opId);
    if (unmatchedFiles.length > 0) {
      const idxPool = unmatchedFiles.map((r) => ({ name: r.fileName }));
      for (const op of operations) {
        if (map[op.id]?.length) continue;
        const idx = matchLocalVideoIndex(op, idxPool);
        if (idx >= 0) {
          map[op.id] = [unmatchedFiles[idx]];
        }
      }
    }
    Object.values(map).forEach((arr) => arr.sort((a, b) => (a.slot ?? 99) - (b.slot ?? 99)));
    return map;
  }, [desktopReplays, operations]);

  // Refresh index of videos stored locally in IndexedDB whenever operations list updates
  useEffect(() => {
    let cancelled = false;
    void listSavedVideoIds().then((ids) => {
      if (!cancelled) setSavedVideoIds(ids);
    });
    return () => {
      cancelled = true;
    };
  }, [operations]);

  const list = useMemo(() => {
    return operations.filter((o) => {
      if (kindFilter === 'ALL') return true;
      if (kindFilter === 'WITH_VIDEO') {
        return Boolean(
          o.video_url ||
            manualFiles[o.id] ||
            folderMatches[o.id] ||
            savedVideoIds.has(o.id) ||
            (desktopReplaysByOp[o.id]?.length ?? 0) > 0
        );
      }
      return o.kind === kindFilter;
    });
  }, [operations, kindFilter, manualFiles, folderMatches, savedVideoIds, desktopReplaysByOp]);

  const activeOp = operations.find((o) => o.id === selectedId) ?? list[0] ?? null;
  const activeManualFile = activeOp ? manualFiles[activeOp.id] ?? null : null;
  const activeFolderMatch = activeOp ? folderMatches[activeOp.id] ?? null : null;
  const activeDesktopFiles = useMemo(
    () => (activeOp ? desktopReplaysByOp[activeOp.id] ?? [] : []),
    [activeOp, desktopReplaysByOp]
  );
  const usingDesktopReplays = !activeManualFile && savedVideos.length === 0 && activeDesktopFiles.length > 0;
  const isMultiSaved = !activeManualFile && (savedVideos.length > 1 || (usingDesktopReplays && activeDesktopFiles.length > 1));
  const primarySaved = useMemo(
    () => savedVideos.find((v) => v.isPrimary) ?? savedVideos[0] ?? null,
    [savedVideos]
  );
  const primaryDesktop = useMemo(
    () => activeDesktopFiles.find((v) => v.isPrimary) ?? activeDesktopFiles[0] ?? null,
    [activeDesktopFiles]
  );
  const activeBlobSource: Blob | null =
    activeManualFile ?? (!isMultiSaved ? primarySaved?.blob : null) ?? activeFolderMatch?.file ?? null;

  const parsedCloud = useMemo(
    () => parseVideoUrl(activeOp?.video_url),
    [activeOp?.video_url]
  );

  const parsedDraft = useMemo(() => parseVideoUrl(linkDraft), [linkDraft]);

  // Manage object URLs (IndexedDB) or direct local protocol URLs (Desktop App) for multi-monitor replays
  useEffect(() => {
    if (!isMultiSaved) {
      setSlotUrls([]);
      return;
    }
    if (usingDesktopReplays) {
      const mapped = activeDesktopFiles.map((d) => ({
        rec: {
          opId: `${d.opId ?? 'desktop'}__T${d.slot}`,
          baseOpId: d.opId ?? undefined,
          slot: d.slot,
          slotLabel: d.slotLabel,
          isPrimary: d.isPrimary,
          fileName: d.fileName,
          mimeType: 'video/webm',
          sizeBytes: d.sizeBytes,
          screenCount: activeDesktopFiles.length,
          savedAt: d.savedAt,
          resolution: d.resolution,
          fps: d.fps,
          blob: new Blob(),
        } as SavedVideoRecord,
        url: d.replayUrl,
        mosaicLayout: d.mosaicLayout ?? null,
      }));
      setSlotUrls(mapped);
      setPlaying(false);
      setCurTime(0);
      setDuration(0);
      return;
    }
    const created = savedVideos.map((rec) => ({ rec, url: URL.createObjectURL(rec.blob), mosaicLayout: null }));
    setSlotUrls(created);
    setPlaying(false);
    setCurTime(0);
    setDuration(0);
    return () => {
      created.forEach((item) => URL.revokeObjectURL(item.url));
    };
  }, [isMultiSaved, savedVideos, usingDesktopReplays, activeDesktopFiles]);

  // Manage object URL lifecycle for single local file / legacy IndexedDB video blob
  useEffect(() => {
    if (!activeBlobSource) {
      setLocalObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(activeBlobSource);
    setLocalObjectUrl(url);
    setPlaying(false);
    setCurTime(0);
    setDuration(0);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [activeBlobSource]);

  // Sync drafts + auto-load IndexedDB videos & keyframes when switching selected operation
  useEffect(() => {
    if (!activeOp) {
      setSavedVideos([]);
      return;
    }
    setFichaDraft({ ...(activeOp.ficha ?? {}) });
    setNotaDraft(activeOp.nota ?? '');
    setLibTag(activeOp.library_tag ?? '');
    setLinkDraft(activeOp.video_url ?? '');
    setLabelDraft(activeOp.video_label ?? '');
    setPlaying(false);
    setCurTime(0);
    setDuration(0);
    setMosaicZoom('ALL');
    setDetectedVideoDims(null);
    setPreviewKeyframe(null);
    setTheaterVideo(null);
    setSavedVideos([]);
    let cancelled = false;
    void getTradeVideos(activeOp.id).then((recs) => {
      if (!cancelled) setSavedVideos(recs);
    });
    void getTradeKeyframes(activeOp.id).then((frames) => {
      if (!cancelled) {
        setKeyframes(frames);
        setIncludeKeyframesInAudit(frames.length > 0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeOp?.id, activeOp?.video_url, activeOp?.video_label]);

  const nativeVideoSrc =
    isMultiSaved
      ? null
      : (localObjectUrl ??
          (usingDesktopReplays ? primaryDesktop?.replayUrl ?? null : null) ??
          (parsedCloud.provider === 'direct' ? parsedCloud.directUrl : null));
  const embedSrc = !isMultiSaved && !localObjectUrl && !usingDesktopReplays && parsedCloud.embedUrl ? parsedCloud.embedUrl : null;
  const hasNativeControls = Boolean(isMultiSaved ? slotUrls.length > 0 : nativeVideoSrc);
  const hasAnyVideo = Boolean(hasNativeControls || embedSrc);
  const activeMosaicLayout = useMemo<MosaicVideoLayout | null>(() => {
    if (isMultiSaved || !nativeVideoSrc) return null;
    const explicit = primaryDesktop?.mosaicLayout ?? null;
    const inferred = inferReplayMosaicLayout({
      explicitLayout: explicit,
      fileName: activeManualFile?.name ?? primaryDesktop?.fileName ?? primarySaved?.fileName ?? activeFolderMatch?.name ?? null,
      resolution:
        primaryDesktop?.resolution ??
        primarySaved?.resolution ??
        (detectedVideoDims ? `${detectedVideoDims.w}x${detectedVideoDims.h}` : null),
      screenCount: primarySaved?.screenCount ?? null,
    });
    if (inferred) return inferred;
    if (detectedVideoDims && detectedVideoDims.w >= 2400 && detectedVideoDims.h >= 1300) {
      return buildDefaultMosaicLayout(4);
    }
    return null;
  }, [
    activeFolderMatch?.name,
    activeManualFile?.name,
    detectedVideoDims,
    isMultiSaved,
    nativeVideoSrc,
    primaryDesktop?.fileName,
    primaryDesktop?.mosaicLayout,
    primaryDesktop?.resolution,
    primarySaved?.fileName,
    primarySaved?.resolution,
    primarySaved?.screenCount,
  ]);
  const mosaicTransform = useMemo(
    () => computeQuadrantZoomTransform(activeMosaicLayout, mosaicZoom),
    [activeMosaicLayout, mosaicZoom]
  );
  const totalSavedMb = savedVideos.length
    ? (savedVideos.reduce((acc, v) => acc + v.sizeBytes, 0) / (1024 * 1024)).toFixed(1)
    : usingDesktopReplays
      ? (activeDesktopFiles.reduce((acc, v) => acc + v.sizeBytes, 0) / (1024 * 1024)).toFixed(1)
      : null;
  const activeSourceLabel = activeManualFile
    ? activeManualFile.name
    : savedVideos.length > 1
      ? `${savedVideos.length} telas HD separadas (salvo neste navegador · ${totalSavedMb} MB)`
      : primarySaved
        ? `${primarySaved.fileName} (salvo neste navegador · ${totalSavedMb} MB${primarySaved.resolution ? ` · ${primarySaved.resolution}` : ` · ${primarySaved.screenCount}t`})`
        : usingDesktopReplays && activeDesktopFiles.length > 1
          ? `${activeDesktopFiles.length} telas HD separadas (pasta local Windows · ${totalSavedMb} MB)`
          : usingDesktopReplays && primaryDesktop
            ? `${primaryDesktop.fileName} (pasta local Windows · ${totalSavedMb} MB)`
            : activeFolderMatch
              ? `${activeFolderMatch.name} (pasta local)`
              : parsedCloud.originalUrl
                ? activeOp?.video_label || parsedCloud.label
                : '';

  const attachLocalFile = (file?: File | null) => {
    if (!file || !activeOp) return;
    setManualFiles((prev) => ({ ...prev, [activeOp.id]: file }));
    if (!labelDraft) setLabelDraft(file.name.slice(0, 160));
    notify(`Vídeo local "${file.name}" carregado para este trade.`, 'ok');
  };

  const attachLocalFolder = (fileList?: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const videos: MountedVideoFile[] = [];
    let root = '';
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (!isVideoFileName(f.name)) continue;
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      if (!root && rel.includes('/')) {
        root = rel.split('/')[0];
      }
      videos.push({ file: f, name: f.name, relativePath: rel });
    }
    if (videos.length === 0) {
      notify('Nenhum arquivo de vídeo (.mp4, .webm, .mov) encontrado nessa pasta.', 'warn');
      return;
    }
    setFolderFiles(videos);
    setFolderName(root || 'Pasta local');
    notify(`${videos.length} vídeo(s) indexado(s) localmente sem upload.`, 'ok');
  };

  const clearFolder = () => {
    setFolderFiles([]);
    setFolderName('');
  };

  const downloadVideoRecord = (rec: SavedVideoRecord, existingUrl?: string) => {
    const useExisting = Boolean(existingUrl && (!rec.blob || rec.blob.size === 0));
    const url = useExisting ? existingUrl! : URL.createObjectURL(rec.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = rec.fileName;
    a.click();
    if (!useExisting) {
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  };

  const handleDownloadSavedVideos = () => {
    if (savedVideos.length === 0) return;
    savedVideos.forEach((rec, idx) => {
      window.setTimeout(() => downloadVideoRecord(rec), idx * 220);
    });
  };

  const openVideoTheater = (opts: {
    url: string;
    title: string;
    resolution?: string;
    fps?: number;
    sourceEl?: HTMLVideoElement | null;
    mosaicLayout?: MosaicVideoLayout | null;
    initialZoom?: MosaicZoomTarget;
  }) => {
    const initialTime = Number.isFinite(opts.sourceEl?.currentTime) ? opts.sourceEl!.currentTime : curTime;
    getAllActiveVideos().forEach((v) => v.pause());
    setPlaying(false);
    setTheaterZoom(opts.initialZoom ?? 'ALL');
    setTheaterSpeed(speed);
    setTheaterVideo({
      url: opts.url,
      title: opts.title,
      resolution: opts.resolution,
      fps: opts.fps,
      initialTime: Math.max(0, initialTime || 0),
      mosaicLayout: opts.mosaicLayout ?? null,
    });
  };

  const openVideoInNewWindow = async (opts: {
    url: string;
    title: string;
    resolution?: string;
    fps?: number;
    sourceEl?: HTMLVideoElement | null;
    mosaicLayout?: MosaicVideoLayout | null;
    blob?: Blob | null;
  }) => {
    const initialTime = Number.isFinite(opts.sourceEl?.currentTime) ? opts.sourceEl!.currentTime : curTime;
    const safeInitTime = Math.max(0, initialTime || 0);
    const desktopApi = getDesktopApi();
    const isDirectDesktopUrl =
      opts.url.startsWith('diario-replay://') ||
      opts.url.startsWith('https://') ||
      opts.url.startsWith('http://');

    if (desktopApi?.openReplayWindow && isDirectDesktopUrl) {
      try {
        const res = await desktopApi.openReplayWindow({
          url: opts.url,
          title: opts.title,
          resolution: opts.resolution,
          fps: opts.fps,
          initialTime: safeInitTime,
          mosaicLayout: opts.mosaicLayout ?? null,
        });
        if (res?.ok) {
          getAllActiveVideos().forEach((v) => v.pause());
          setPlaying(false);
          return;
        }
      } catch {
        // Fall through to browser pop-out / theater fallback below
      }
    }

    const mediaUrl = opts.blob && opts.blob.size > 0 && !opts.url.startsWith('blob:')
      ? URL.createObjectURL(opts.blob)
      : opts.url || (opts.blob ? URL.createObjectURL(opts.blob) : '');
    if (!mediaUrl) return;
    const createdTempMediaUrl = mediaUrl !== opts.url;

    const escapeHtml = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const safeTitle = escapeHtml(opts.title);
    const safeMeta = escapeHtml(`${opts.resolution || ''}${opts.fps ? `${opts.resolution ? ' · ' : ''}${opts.fps} fps` : ''}`);
    const safeMediaUrl = escapeHtml(mediaUrl);
    const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${safeTitle}</title><style>*{box-sizing:border-box}html,body{margin:0;height:100%;background:#020617;color:#e2e8f0;font-family:ui-sans-serif,system-ui,sans-serif;display:flex;flex-direction:column;overflow:hidden}header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;background:#0f172a;border-bottom:1px solid #1e293b;font-size:12px}.meta{color:#94a3b8;font-family:ui-monospace,monospace;font-size:11px;background:#1e293b;padding:2px 6px;border-radius:4px}video{flex:1;width:100%;height:calc(100vh - 40px);object-fit:contain;background:#000}</style></head><body><header><strong>${safeTitle}</strong>${safeMeta ? `<span class="meta">${safeMeta}</span>` : ''}</header><video id="v" src="${safeMediaUrl}" controls autoplay playsinline></video><script>var v=document.getElementById('v');v.addEventListener('loadedmetadata',function(){if(${safeInitTime}>0.1&&isFinite(v.duration))v.currentTime=Math.min(v.duration,${safeInitTime});},{once:true});</script></body></html>`;
    const htmlBlob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const viewerUrl = URL.createObjectURL(htmlBlob);
    // Note: Do NOT pass 'noopener' here — per HTML spec, window.open returns null whenever 'noopener' is set,
    // which would falsely trigger the popup-blocked fallback and immediately revoke viewerUrl!
    const win = window.open(viewerUrl, '_blank', 'width=1280,height=760,resizable=yes');
    if (!win) {
      URL.revokeObjectURL(viewerUrl);
      if (createdTempMediaUrl) URL.revokeObjectURL(mediaUrl);
      openVideoTheater({
        url: opts.url,
        title: opts.title,
        resolution: opts.resolution,
        fps: opts.fps,
        sourceEl: opts.sourceEl,
        mosaicLayout: opts.mosaicLayout,
      });
      return;
    }
    try {
      win.opener = null;
      win.focus();
    } catch {
      // Ignore cross-origin opener protections
    }
    getAllActiveVideos().forEach((v) => v.pause());
    setPlaying(false);
    window.setTimeout(() => {
      URL.revokeObjectURL(viewerUrl);
      if (createdTempMediaUrl) URL.revokeObjectURL(mediaUrl);
    }, 120_000);
  };

  const toggleTheaterNativeFullscreen = () => {
    const el = theaterStageRef.current ?? theaterVideoRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    } else {
      void el.requestFullscreen?.().catch(() => undefined);
    }
  };

  const handleDeleteSavedVideo = async () => {
    if (!activeOp || (savedVideos.length === 0 && activeDesktopFiles.length === 0)) return;
    if (savedVideos.length > 0) {
      await deleteTradeVideo(activeOp.id);
      setSavedVideos([]);
      setSavedVideoIds((prev) => {
        const next = new Set(prev);
        next.delete(activeOp.id);
        return next;
      });
    }
    const desktopApi = getDesktopApi();
    if (desktopApi && activeDesktopFiles.length > 0) {
      await desktopApi.deleteReplayFiles(workspace.id, activeOp.id);
      setDesktopReplays((prev) => prev.filter((r) => r.opId !== activeOp.id));
    }
    notify('Vídeo(s) local(is) removido(s).', 'ok');
  };

  const handleSaveCloudLink = async () => {
    if (!activeOp) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      await handleClearCloudLink();
      return;
    }
    if (parsedDraft.provider === 'invalid' || !parsedDraft.originalUrl) {
      notify(parsedDraft.error || 'Link de vídeo inválido.', 'err');
      return;
    }
    setSavingLink(true);
    try {
      await onUpdateOperation(activeOp.id, {
        video_url: parsedDraft.originalUrl,
        video_label: labelDraft.trim().slice(0, 160) || parsedDraft.label,
      });
      // Remove manual override so the newly saved cloud link is shown immediately
      setManualFiles((prev) => {
        if (!prev[activeOp.id]) return prev;
        const copy = { ...prev };
        delete copy[activeOp.id];
        return copy;
      });
      setLinkOpen(false);
      notify(`Vídeo (${parsedDraft.label}) salvo na nuvem para este trade.`, 'ok');
    } finally {
      setSavingLink(false);
    }
  };

  const handleClearCloudLink = async () => {
    if (!activeOp) return;
    setSavingLink(true);
    try {
      await onUpdateOperation(activeOp.id, { video_url: null, video_label: null });
      setLinkDraft('');
      setLabelDraft('');
      setLinkOpen(false);
      notify('Link de vídeo removido deste trade.', 'ok');
    } finally {
      setSavingLink(false);
    }
  };

  const getAllActiveVideos = (): HTMLVideoElement[] => {
    if (isMultiSaved) {
      return Array.from(slotVideoRefs.current.values());
    }
    return videoRef.current ? [videoRef.current] : [];
  };

  const getMasterVideo = (): HTMLVideoElement | null => {
    if (isMultiSaved) {
      const primaryRec = savedVideos.find((r) => r.isPrimary) ?? savedVideos[0];
      if (primaryRec?.slot != null) {
        return slotVideoRefs.current.get(primaryRec.slot) ?? Array.from(slotVideoRefs.current.values())[0] ?? null;
      }
      return Array.from(slotVideoRefs.current.values())[0] ?? null;
    }
    return videoRef.current;
  };

  const syncSecondaryToMaster = (masterTime: number) => {
    if (!isMultiSaved) return;
    const master = getMasterVideo();
    for (const v of slotVideoRefs.current.values()) {
      if (v === master) continue;
      if (Number.isFinite(v.duration) && v.duration > 0) {
        const clamped = Math.min(v.duration, Math.max(0, masterTime));
        if (Math.abs(v.currentTime - clamped) > 0.25) {
          v.currentTime = clamped;
        }
      }
    }
  };

  const togglePlay = () => {
    const vids = getAllActiveVideos();
    if (vids.length === 0) return;
    const master = getMasterVideo() ?? vids[0];
    if (master.paused) {
      const t = master.currentTime;
      vids.forEach((v) => {
        v.playbackRate = speed;
        if (v !== master && Math.abs(v.currentTime - t) > 0.2) {
          v.currentTime = Math.min(v.duration || t, t);
        }
        void v.play().catch(() => undefined);
      });
      setPlaying(true);
    } else {
      vids.forEach((v) => v.pause());
      setPlaying(false);
    }
  };

  const seekTo = (targetTime: number) => {
    const vids = getAllActiveVideos();
    if (vids.length === 0) return;
    const clamped = Math.max(0, Math.min(duration || 0, targetTime));
    vids.forEach((v) => {
      const maxD = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : clamped;
      v.currentTime = Math.min(maxD, clamped);
    });
    setCurTime(clamped);
  };

  const seekBy = (delta: number) => {
    const master = getMasterVideo();
    if (!master) return;
    seekTo((master.currentTime || 0) + delta);
  };

  const changeSpeed = (s: number) => {
    setSpeed(s);
    getAllActiveVideos().forEach((v) => {
      v.playbackRate = s;
    });
  };

  const saveFicha = async () => {
    if (!activeOp) return;
    setSaving(true);
    try {
      const syncedEmo =
        mapEmocionalPalavraToState(fichaDraft.emocional_palavra) ?? fichaDraft.emocional ?? null;
      await onUpdateOperation(activeOp.id, {
        ficha: {
          ...fichaDraft,
          emocional: syncedEmo,
          ficha_origem: 'REVISADA',
        },
        nota: notaDraft,
        library_tag: libTag || null,
      });
    } finally {
      setSaving(false);
    }
  };

  const fmtClock = (sec: number) => {
    const s = Math.floor(sec || 0);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };

  const matchedCount = Object.keys(folderMatches).length;

  return (
    <div className="grid lg:grid-cols-12 gap-4 min-h-[70vh]">
      {/* Left list */}
      <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] flex flex-col overflow-hidden">
        <div className="p-3 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <button
            type="button"
            onClick={onOpenImport}
            className="w-full rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 py-2 text-xs font-bold hover:opacity-90"
          >
            Importar Print / CSV
          </button>
          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs"
          >
            <option value="ALL">Todos os tipos</option>
            <option value="WITH_VIDEO">Com vídeo vinculado</option>
            <option value="EXECUTADA">Executada</option>
            <option value="IMPULSO">Impulso</option>
            <option value="NA_PEDRA">Na Pedra</option>
            <option value="CORREU_ATRAS">Correu Atrás</option>
            <option value="DESISTENCIA">Desistência</option>
          </select>
          {desktopMode && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">
              <span className="truncate">
                Pasta automática: {desktopReplays.length} vídeo{desktopReplays.length === 1 ? '' : 's'}
              </span>
              <button
                type="button"
                onClick={() => void getDesktopApi()?.openReplaysFolder(workspace.id)}
                className="shrink-0 font-semibold underline hover:opacity-80"
                title="Abrir pasta de Replays no Windows Explorer"
              >
                Abrir
              </button>
            </div>
          )}
          {folderFiles.length > 0 && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-700 dark:text-sky-300">
              <span className="truncate" title={folderName}>
                {folderName}: {folderFiles.length} vídeos ({matchedCount} ops)
              </span>
              <button
                type="button"
                onClick={clearFolder}
                className="shrink-0 hover:opacity-70"
                title="Desvincular pasta local"
                aria-label="Desvincular pasta local"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70 max-h-[60vh]">
          {list.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-500">Nenhuma operação neste filtro.</div>
          ) : (
            list.map((op) => {
              const net = op.corretora?.res_liquido;
              const isSel = activeOp?.id === op.id;
              const hasCloudVideo = Boolean(op.video_url);
              const hasSavedLocal = savedVideoIds.has(op.id) || (desktopReplaysByOp[op.id]?.length ?? 0) > 0;
              const hasLocalMatch = Boolean(manualFiles[op.id] || folderMatches[op.id]);
              return (
                <button
                  key={op.id}
                  type="button"
                  onClick={() => onSelect(op.id)}
                  className={`w-full text-left p-3 text-xs transition ${
                    isSel ? 'bg-sky-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800 dark:text-slate-100">
                      {op.corretora?.ativo_base || op.corretora?.ativo || op.kind}
                      {(hasCloudVideo || hasSavedLocal) && (
                        <Film
                          className="w-3 h-3 text-emerald-500"
                          aria-label={hasSavedLocal ? 'Vídeo salvo localmente' : 'Vídeo na nuvem'}
                        />
                      )}
                      {!hasCloudVideo && !hasSavedLocal && hasLocalMatch && (
                        <FolderOpen className="w-3 h-3 text-sky-500" aria-label="Vídeo na pasta local" />
                      )}
                    </span>
                    <span
                      className={`font-mono tabular-nums font-bold ${
                        (net ?? 0) > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : (net ?? 0) < 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-slate-400'
                      }`}
                    >
                      {formatMoney(net, workspace.currency_symbol)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 flex justify-between">
                    <span>{op.operacional || 'Sem op'}</span>
                    <span className="font-mono">{(op.started_at || '').slice(5, 16).replace('T', ' ')}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Center video stage */}
      <div className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] flex flex-col overflow-hidden">
        <div className="flex-1 bg-slate-950 flex flex-col items-center justify-center p-3 min-h-[300px] relative">
          {embedSrc ? (
            <iframe
              key={embedSrc}
              src={embedSrc}
              title={activeSourceLabel || 'Replay do trade'}
              className="w-full aspect-video max-h-[420px] rounded-lg bg-black border-0"
              allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
            />
          ) : isMultiSaved && slotUrls.length > 0 ? (
            <div className="w-full grid grid-cols-1 sm:grid-cols-2 gap-2">
              {slotUrls.map(({ rec, url, mosaicLayout }) => {
                const slotNum = rec.slot ?? 1;
                const isPrimaryTile = Boolean(rec.isPrimary) || rec === primarySaved;
                const tileHasMosaic = Boolean(mosaicLayout && mosaicLayout.quadrants.length > 1);
                const tileTransform = tileHasMosaic
                  ? computeQuadrantZoomTransform(mosaicLayout ?? null, mosaicZoom)
                  : null;
                return (
                  <div
                    key={rec.opId}
                    className="rounded-lg border border-slate-800 bg-black overflow-hidden flex flex-col"
                  >
                    <div className="flex items-center justify-between gap-1.5 px-2 py-1 bg-slate-900/95 border-b border-slate-800 text-[10px]">
                      <span className="truncate font-semibold text-slate-200" title={rec.slotLabel || rec.fileName}>
                        {rec.slotLabel || `Tela ${slotNum}`}
                        {rec.resolution && (
                          <span className="ml-1 font-mono font-normal text-slate-400">
                            {rec.resolution}{rec.fps ? `·${rec.fps}fps` : ''}
                          </span>
                        )}
                      </span>
                      <div className="flex items-center gap-1 shrink-0">
                        {tileHasMosaic && mosaicLayout && (
                          <div className="flex items-center gap-0.5 mr-1">
                            <button
                              type="button"
                              onClick={() => setMosaicZoom('ALL')}
                              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold transition ${
                                mosaicZoom === 'ALL'
                                  ? 'bg-emerald-500 text-slate-950'
                                  : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                              }`}
                            >
                              Todas
                            </button>
                            {mosaicLayout.quadrants.map((q) => (
                              <button
                                key={q.slot}
                                type="button"
                                onClick={() => setMosaicZoom(q.slot)}
                                className={`rounded px-1.5 py-0.5 text-[9px] font-semibold transition ${
                                  mosaicZoom === q.slot
                                    ? 'bg-sky-500 text-slate-950'
                                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                                }`}
                              >
                                T{q.slot}
                              </button>
                            ))}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            openVideoTheater({
                              url,
                              title: rec.slotLabel ? `${rec.slotLabel} — ${rec.fileName}` : rec.fileName,
                              resolution: rec.resolution,
                              fps: rec.fps,
                              sourceEl: slotVideoRefs.current.get(slotNum) ?? null,
                              mosaicLayout: mosaicLayout ?? null,
                              initialZoom: tileHasMosaic ? mosaicZoom : 'ALL',
                            })
                          }
                          className="rounded p-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                          title="Expandir em tela grande"
                          aria-label={`Tela cheia ${rec.slotLabel || `Tela ${slotNum}`}`}
                        >
                          <Maximize2 className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void openVideoInNewWindow({
                              url,
                              title: rec.slotLabel ? `${rec.slotLabel} — ${rec.fileName}` : rec.fileName,
                              resolution: rec.resolution,
                              fps: rec.fps,
                              sourceEl: slotVideoRefs.current.get(slotNum) ?? null,
                              mosaicLayout: mosaicLayout ?? null,
                              blob: rec.blob,
                            })
                          }
                          className="rounded p-0.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                          title="Abrir em nova janela (arrastar para outro monitor)"
                          aria-label={`Nova janela ${rec.slotLabel || `Tela ${slotNum}`}`}
                        >
                          <ExternalLink className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => downloadVideoRecord(rec, url)}
                          className="rounded p-0.5 text-sky-400 hover:bg-slate-800"
                          title={`Baixar ${rec.fileName}`}
                          aria-label={`Baixar ${rec.slotLabel || `Tela ${slotNum}`}`}
                        >
                          <Download className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                    <div className="w-full aspect-video overflow-hidden bg-black relative">
                      <video
                        ref={(el) => {
                          if (el) slotVideoRefs.current.set(slotNum, el);
                          else slotVideoRefs.current.delete(slotNum);
                        }}
                        src={url}
                        muted={!isPrimaryTile}
                        playsInline
                        onClick={togglePlay}
                        onTimeUpdate={(e) => {
                          if (!isPrimaryTile) return;
                          const t = e.currentTarget.currentTime;
                          setCurTime(t);
                          syncSecondaryToMaster(t);
                        }}
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget;
                          v.playbackRate = speed;
                          if (isPrimaryTile && Number.isFinite(v.duration)) {
                            setDuration(v.duration);
                          }
                        }}
                        onDurationChange={(e) => {
                          const v = e.currentTarget;
                          if (isPrimaryTile && Number.isFinite(v.duration)) {
                            setDuration(v.duration);
                          }
                        }}
                        onEnded={() => {
                          if (isPrimaryTile) {
                            getAllActiveVideos().forEach((v) => v.pause());
                            setPlaying(false);
                          }
                        }}
                        style={
                          tileTransform && mosaicZoom !== 'ALL'
                            ? {
                                transform: tileTransform.cssTransform,
                                transformOrigin: '0 0',
                              }
                            : undefined
                        }
                        className={`w-full h-full bg-black cursor-pointer transition-transform duration-150 ${
                          tileTransform && mosaicZoom !== 'ALL' ? 'object-fill' : 'object-contain'
                        }`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : nativeVideoSrc ? (
            <div className="w-full relative group space-y-2">
              {activeMosaicLayout && activeMosaicLayout.quadrants.length > 1 && (
                <div
                  data-testid="mosaic-zoom-bar"
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-slate-800 bg-slate-900/95 px-2.5 py-1.5"
                >
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                    Mosaico {activeMosaicLayout.width}×{activeMosaicLayout.height}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setMosaicZoom('ALL')}
                      className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                        mosaicZoom === 'ALL'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      Mosaico {activeMosaicLayout.quadrants.length} Telas
                    </button>
                    {activeMosaicLayout.quadrants.map((q) => (
                      <button
                        key={q.slot}
                        type="button"
                        onClick={() => setMosaicZoom(q.slot)}
                        className={`rounded px-2 py-0.5 text-[11px] font-semibold transition ${
                          mosaicZoom === q.slot
                            ? 'bg-sky-500 text-slate-950'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {q.label || `Tela ${q.slot}`}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="w-full relative overflow-hidden rounded-lg bg-black">
                {nativeVideoSrc && (
                  <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-md bg-slate-950/85 border border-slate-700 px-1.5 py-1">
                    <button
                      type="button"
                      onClick={() =>
                        openVideoTheater({
                          url: nativeVideoSrc,
                          title:
                            primarySaved?.slotLabel
                              ? `${primarySaved.slotLabel} — ${primarySaved.fileName}`
                              : primaryDesktop?.slotLabel
                                ? `${primaryDesktop.slotLabel} — ${primaryDesktop.fileName}`
                                : activeSourceLabel || 'Replay do trade',
                          resolution: primarySaved?.resolution ?? primaryDesktop?.resolution,
                          fps: primarySaved?.fps ?? primaryDesktop?.fps,
                          sourceEl: videoRef.current,
                          mosaicLayout: activeMosaicLayout,
                          initialZoom: activeMosaicLayout ? mosaicZoom : 'ALL',
                        })
                      }
                      className="rounded p-1 text-slate-200 hover:bg-slate-800"
                      title="Expandir em tela grande"
                      aria-label="Tela cheia"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void openVideoInNewWindow({
                          url: nativeVideoSrc,
                          title:
                            primarySaved?.slotLabel
                              ? `${primarySaved.slotLabel} — ${primarySaved.fileName}`
                              : primaryDesktop?.slotLabel
                                ? `${primaryDesktop.slotLabel} — ${primaryDesktop.fileName}`
                                : activeSourceLabel || 'Replay do trade',
                          resolution: primarySaved?.resolution ?? primaryDesktop?.resolution,
                          fps: primarySaved?.fps ?? primaryDesktop?.fps,
                          sourceEl: videoRef.current,
                          mosaicLayout: activeMosaicLayout,
                          blob: primarySaved?.blob ?? activeManualFile ?? activeFolderMatch?.file ?? null,
                        })
                      }
                      className="rounded p-1 text-slate-200 hover:bg-slate-800"
                      title="Abrir em nova janela (arrastar para outro monitor)"
                      aria-label="Abrir em nova janela"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
                <video
                  key={nativeVideoSrc}
                  ref={videoRef}
                  src={nativeVideoSrc}
                  controls={mosaicZoom === 'ALL'}
                  onClick={mosaicZoom !== 'ALL' ? togglePlay : undefined}
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                  onTimeUpdate={() => setCurTime(videoRef.current?.currentTime ?? 0)}
                  onLoadedMetadata={() => {
                    const v = videoRef.current;
                    if (v) {
                      setDuration(Number.isFinite(v.duration) ? v.duration : 0);
                      v.playbackRate = speed;
                      if (v.videoWidth > 0 && v.videoHeight > 0) {
                        setDetectedVideoDims({ w: v.videoWidth, h: v.videoHeight });
                      }
                    }
                  }}
                  onDurationChange={() => {
                    const v = videoRef.current;
                    if (v && Number.isFinite(v.duration)) {
                      setDuration(v.duration);
                    }
                  }}
                  onEnded={() => setPlaying(false)}
                  style={
                    mosaicZoom !== 'ALL'
                      ? {
                          transformOrigin: '0 0',
                          transform: mosaicTransform.cssTransform,
                        }
                      : undefined
                  }
                  className={`w-full max-h-[420px] bg-black transition-transform duration-150 ${
                    mosaicZoom !== 'ALL' ? 'cursor-pointer' : 'rounded-lg'
                  }`}
                />
              </div>
            </div>
          ) : (
            <div className="text-center space-y-3 text-slate-400 max-w-sm px-2 py-4">
              <Film className="w-10 h-10 mx-auto opacity-50" />
              <div className="text-sm font-semibold text-slate-200">Nenhum vídeo gravado para este trade</div>
              <p className="text-xs leading-relaxed">
                {desktopMode ? (
                  <>
                    As gravações feitas no <strong>Ao Vivo</strong> ficam salvas automaticamente na sua{' '}
                    <strong>pasta local do Windows</strong> e aparecem prontas aqui sem vincular nada.
                  </>
                ) : (
                  <>
                    As gravações feitas no <strong>Ao Vivo</strong> ficam salvas automaticamente{' '}
                    <strong>neste navegador (por operação)</strong> e aparecem aqui direto. Você também pode colar um link
                    na nuvem, abrir um arquivo ou vincular sua pasta <span className="font-mono">sessoes/</span>.
                  </>
                )}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={!activeOp}
                  onClick={() => setLinkOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white px-3.5 py-2 text-xs font-semibold disabled:opacity-40"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  Link na nuvem
                </button>
                <button
                  type="button"
                  disabled={!activeOp}
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 px-3 py-2 text-xs font-semibold disabled:opacity-40"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Arquivo
                </button>
                {desktopMode ? (
                  <button
                    type="button"
                    onClick={() => void getDesktopApi()?.openReplaysFolder(workspace.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 px-3 py-2 text-xs font-semibold"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
                    Abrir pasta Windows
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => folderRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 px-3 py-2 text-xs font-semibold"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Pasta sessoes/
                  </button>
                )}
              </div>
            </div>
          )}

          <input
            ref={fileRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(e) => {
              attachLocalFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <input
            ref={folderRef}
            type="file"
            multiple
            accept="video/*"
            className="hidden"
            {...FOLDER_INPUT_ATTRS}
            onChange={(e) => {
              attachLocalFolder(e.target.files);
              e.target.value = '';
            }}
          />
        </div>

        {/* Cloud Link Editor Drawer */}
        {linkOpen && activeOp && (
          <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0E131A] space-y-2.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-bold text-slate-800 dark:text-slate-100">
                Salvar link de vídeo neste trade
              </span>
              <button
                type="button"
                onClick={() => setLinkOpen(false)}
                className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <input
              type="url"
              value={linkDraft}
              onChange={(e) => setLinkDraft(e.target.value)}
              placeholder="https://drive.google.com/file/d/.../view ou https://youtu.be/..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-2 text-xs text-slate-900 dark:text-slate-100"
            />
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={labelDraft}
                onChange={(e) => setLabelDraft(e.target.value)}
                maxLength={160}
                placeholder="Nome/identificação opcional (ex: WDO 09h15)"
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100"
              />
              {linkDraft.trim() && (
                <span
                  className={`inline-flex items-center px-2 py-1 rounded text-[11px] font-semibold ${
                    parsedDraft.provider === 'invalid'
                      ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
                      : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {parsedDraft.provider === 'invalid' ? 'Inválido' : parsedDraft.label}
                </span>
              )}
            </div>
            {linkDraft.trim() && parsedDraft.provider === 'invalid' && parsedDraft.error && (
              <p className="text-[11px] text-rose-600 dark:text-rose-400">{parsedDraft.error}</p>
            )}
            <p className="text-[11px] text-slate-500 leading-relaxed">
              No Google Drive, defina o compartilhamento como &quot;Qualquer pessoa com o link (Leitor)&quot;. No YouTube,
              use &quot;Não listado&quot;.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              {activeOp.video_url ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={savingLink}
                    onClick={() => void handleClearCloudLink()}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
                  >
                    Desvincular
                  </button>
                </div>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setLinkOpen(false)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-[11px] font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={savingLink || (Boolean(linkDraft.trim()) && parsedDraft.provider === 'invalid')}
                  onClick={() => void handleSaveCloudLink()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-3 py-1.5 text-[11px] font-bold hover:opacity-90 disabled:opacity-40"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingLink ? 'Salvando...' : 'Salvar link'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Controls Footer */}
        <div className="p-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
          {hasNativeControls && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={togglePlay}
                className="rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 p-1.5"
                aria-label="Play/Pause"
              >
                {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => seekBy(-5)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 p-1.5"
                aria-label="-5s"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => seekBy(5)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 p-1.5"
                aria-label="+5s"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] tabular-nums text-slate-500 min-w-[76px] text-center">
                {fmtClock(curTime)} / {fmtClock(duration)}
              </span>
              <input
                type="range"
                min={0}
                max={duration || 100}
                step={0.1}
                value={curTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="flex-1 accent-emerald-500"
              />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {hasNativeControls ? (
              <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 text-[11px]">
                {[0.5, 1, 1.5, 2].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => changeSpeed(s)}
                    className={`px-2 py-0.5 rounded font-mono ${
                      speed === s
                        ? 'bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900'
                        : 'text-slate-500'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            ) : embedSrc && parsedCloud.originalUrl ? (
              <a
                href={parsedCloud.originalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {parsedCloud.label}
              </a>
            ) : (
              <span className="text-[11px] text-slate-500 truncate max-w-[180px]">
                {hasAnyVideo ? activeSourceLabel : 'Sem vídeo ativo'}
              </span>
            )}

            <div className="flex items-center gap-1.5 text-[11px]">
              <button
                type="button"
                disabled={!activeOp}
                onClick={() => setLinkOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <Link2 className="w-3 h-3" />
                {activeOp?.video_url ? 'Editar link' : 'Link nuvem'}
              </button>
              <button
                type="button"
                disabled={!activeOp}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40"
              >
                <Upload className="w-3 h-3" />
                Arquivo
              </button>
              <button
                type="button"
                onClick={() => folderRef.current?.click()}
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 px-2 py-1 font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <FolderOpen className="w-3 h-3" />
                Pasta
              </button>
            </div>
          </div>

          {activeSourceLabel && hasAnyVideo && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
              <span className="truncate font-mono" title={activeSourceLabel}>
                {activeSourceLabel}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {savedVideos.length > 0 && !activeManualFile && (
                  <>
                    <button
                      type="button"
                      onClick={handleDownloadSavedVideos}
                      className="inline-flex items-center gap-1 text-sky-600 dark:text-sky-400 hover:underline font-semibold"
                    >
                      <Download className="w-3 h-3" />
                      {savedVideos.length > 1 ? `Baixar todas (${savedVideos.length})` : 'Baixar .webm'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSavedVideo()}
                      className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400 hover:underline"
                      title="Remover vídeo(s) salvo(s) deste navegador"
                    >
                      <Trash2 className="w-3 h-3" />
                      {savedVideos.length > 1 ? 'Excluir vídeos' : 'Excluir vídeo'}
                    </button>
                  </>
                )}
                {activeManualFile && activeOp && (
                  <button
                    type="button"
                    onClick={() =>
                      setManualFiles((prev) => {
                        const copy = { ...prev };
                        delete copy[activeOp.id];
                        return copy;
                      })
                    }
                    className="shrink-0 text-sky-600 dark:text-sky-400 hover:underline"
                  >
                    Voltar ao salvo
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right 3-tab inspector */}
      <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] flex flex-col overflow-hidden">
        <div className="grid grid-cols-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold">
          {([
            { id: 'ai', label: 'Resumo & IA' },
            { id: 'ficha', label: 'Ficha' },
            { id: 'chat', label: 'Voz & Nota' },
          ] as const).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setInspTab(t.id)}
              className={`py-2.5 border-b-2 transition ${
                inspTab === t.id
                  ? 'border-emerald-500 text-emerald-600 dark:text-emerald-400'
                  : 'border-transparent text-slate-500'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-4 overflow-y-auto flex-1 space-y-4 max-h-[60vh] text-xs">
          {!activeOp ? (
            <div className="text-slate-500 text-center py-8">Selecione uma operação à esquerda.</div>
          ) : inspTab === 'ai' ? (
            <div className="space-y-3">
              {/* Saved visual keyframes strip */}
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-slate-700 dark:text-slate-200">
                    Prints-chave ({keyframes.length})
                  </span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {keyframes.length > 0 ? 'Salvos neste navegador' : '0 tokens na captura'}
                  </span>
                </div>
                {keyframes.length > 0 ? (
                  <>
                    <div className="grid grid-cols-3 gap-1.5">
                      {keyframes.map((kf) => {
                        const meta = KEYFRAME_MOMENT_META[kf.moment];
                        return (
                          <button
                            key={kf.id}
                            type="button"
                            onClick={() => setPreviewKeyframe(kf)}
                            className="group relative rounded overflow-hidden border border-slate-300 dark:border-slate-700 aspect-video bg-black text-left"
                            title={`${meta.label}${kf.pontos != null ? ` (${kf.pontos > 0 ? '+' : ''}${kf.pontos} pts)` : ''} — clique para ampliar`}
                          >
                            <img
                              src={kf.imageDataUrl}
                              alt={meta.label}
                              className="w-full h-full object-cover group-hover:scale-105 transition"
                            />
                            <span
                              className={`absolute top-1 left-1 rounded px-1 py-0.5 text-[9px] font-bold leading-none ${meta.badgeClass}`}
                            >
                              {meta.shortLabel}
                            </span>
                            {kf.pontos != null && (
                              <span className="absolute bottom-0.5 right-1 rounded bg-black/75 px-1 text-[9px] font-mono text-white">
                                {kf.pontos > 0 ? '+' : ''}
                                {kf.pontos}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <label className="flex items-center justify-between gap-2 cursor-pointer text-[11px] text-slate-600 dark:text-slate-300 pt-0.5">
                      <span className="inline-flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={includeKeyframesInAudit}
                          onChange={(e) => setIncludeKeyframesInAudit(e.target.checked)}
                          className="accent-emerald-500"
                        />
                        Incluir prints na auditoria
                      </span>
                      <span className="font-mono text-[10px] text-emerald-600 dark:text-emerald-400">
                        ~
                        {Math.round(
                          estimateKeyframeAuditTokens(
                            includeKeyframesInAudit ? keyframes.length : 0,
                            (activeOp.nota ?? '').length +
                              (activeOp.live_transcript ?? []).reduce((a, t) => a + t.text.length, 0)
                          ) / 100
                        ) / 10}
                        k tokens
                      </span>
                    </label>
                  </>
                ) : (
                  <p className="text-[10px] text-slate-500 leading-relaxed">
                    Os próximos trades capturados no <strong>Ao Vivo</strong> salvam automaticamente até 6 prints-chave
                    (pré-entrada, entrada, MEP, MEN, parcial/adição e saída) aqui neste navegador.
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() => void onAnalyzeWithAi(activeOp, { includeKeyframes: includeKeyframesInAudit && keyframes.length > 0 })}
                disabled={analyzingId === activeOp.id}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 py-2 font-bold hover:bg-amber-500/25 disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {analyzingId === activeOp.id
                  ? 'Auditando com IA...'
                  : includeKeyframesInAudit && keyframes.length > 0
                    ? `Auditar ${keyframes.length} prints + transcrição`
                    : 'Analisar operação (só texto)'}
              </button>

              {activeOp.analysis?.resumo_curto ? (
                <div className="space-y-3">
                  {(activeOp.analysis.keyframes_count ?? 0) > 0 && (
                    <div className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 font-semibold">
                      Auditoria visual: {activeOp.analysis.keyframes_count} prints-chave analisados
                    </div>
                  )}
                  <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-3">
                    <div className="font-bold mb-1">Resumo</div>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{activeOp.analysis.resumo_curto}</p>
                  </div>
                  {activeOp.analysis.correcao_objetiva && (
                    <div className="rounded-lg bg-sky-500/10 border border-sky-500/30 p-3">
                      <div className="font-bold text-sky-700 dark:text-sky-300 mb-1">Correção objetiva</div>
                      <p className="leading-relaxed">{activeOp.analysis.correcao_objetiva}</p>
                    </div>
                  )}
                  {(activeOp.analysis.divergencias_fala_execucao ?? []).length > 0 && (
                    <div className="rounded-lg bg-amber-500/10 border border-amber-500/30 p-3 space-y-1">
                      <div className="font-bold text-amber-700 dark:text-amber-300">Divergências (Fala × Tela)</div>
                      <ul className="list-disc pl-4 space-y-0.5 text-slate-700 dark:text-slate-200">
                        {activeOp.analysis.divergencias_fala_execucao!.map((d, i) => (
                          <li key={i}>{d}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {(activeOp.analysis.armadilhas_detectadas ?? []).length > 0 && (
                    <div>
                      <div className="font-bold text-rose-600 dark:text-rose-400 mb-1">Armadilhas</div>
                      <div className="flex flex-wrap gap-1.5">
                        {activeOp.analysis.armadilhas_detectadas!.map((a) => (
                          <span key={a} className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 font-mono">
                            {a}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-slate-500 py-4 text-center">Nenhuma auditoria de IA salva para esta operação ainda.</div>
              )}
            </div>
          ) : inspTab === 'ficha' ? (
            <div className="space-y-3">
              {fichaDraft.ficha_origem && (
                <div className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] px-2.5 py-1.5 text-[11px]">
                  <span className="text-slate-500">Status da Ficha</span>
                  <span
                    className={`font-semibold ${
                      fichaDraft.ficha_origem === 'REVISADA'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-sky-600 dark:text-sky-400'
                    }`}
                  >
                    {fichaDraft.ficha_origem === 'REVISADA' ? 'Revisada por você' : 'Auto · IA (revisável)'}
                  </span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <label className="block text-slate-500">
                  Seguiu o plano?
                  <select
                    value={fichaDraft.boa_operacao === true ? 'true' : fichaDraft.boa_operacao === false ? 'false' : ''}
                    onChange={(e) =>
                      setFichaDraft({
                        ...fichaDraft,
                        boa_operacao: e.target.value === 'true' ? true : e.target.value === 'false' ? false : null,
                      })
                    }
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    <option value="true">Sim (no plano)</option>
                    <option value="false">Não (fora)</option>
                  </select>
                </label>
                <label className="block text-slate-500">
                  Emocional (1 palavra)
                  <select
                    value={fichaDraft.emocional_palavra ?? ''}
                    onChange={(e) => {
                      const word = e.target.value || null;
                      setFichaDraft({
                        ...fichaDraft,
                        emocional_palavra: word,
                        emocional: mapEmocionalPalavraToState(word) ?? fichaDraft.emocional ?? null,
                      });
                    }}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {EMOCIONAL_PALAVRA_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-slate-500">
                  Mercado
                  <select
                    value={fichaDraft.tipo_mercado ?? ''}
                    onChange={(e) => setFichaDraft({ ...fichaDraft, tipo_mercado: e.target.value || null })}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {TIPO_MERCADO_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-slate-500">
                  Saldo Agressão
                  <select
                    value={fichaDraft.saldo_agressao ?? ''}
                    onChange={(e) => setFichaDraft({ ...fichaDraft, saldo_agressao: e.target.value || null })}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {SALDO_AGRESSAO_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-slate-500">
                  Fez Parcial?
                  <select
                    value={fichaDraft.parcial === true ? 'true' : fichaDraft.parcial === false ? 'false' : ''}
                    onChange={(e) =>
                      setFichaDraft({
                        ...fichaDraft,
                        parcial: e.target.value === 'true' ? true : e.target.value === 'false' ? false : null,
                      })
                    }
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    <option value="true">Sim</option>
                    <option value="false">Não</option>
                  </select>
                </label>
                <label className="block text-slate-500">
                  Como saiu
                  <select
                    value={fichaDraft.como_saiu ?? ''}
                    onChange={(e) => setFichaDraft({ ...fichaDraft, como_saiu: e.target.value || null })}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {COMO_SAIU_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-slate-500">
                  Nota execução
                  <select
                    value={fichaDraft.nota_execucao ?? ''}
                    onChange={(e) => setFichaDraft({ ...fichaDraft, nota_execucao: e.target.value || null })}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {NOTA_EXECUCAO_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-slate-500">
                  Leitura de Fluxo
                  <select
                    value={fichaDraft.leitura_fluxo ?? ''}
                    onChange={(e) => setFichaDraft({ ...fichaDraft, leitura_fluxo: e.target.value || null })}
                    className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1 text-slate-900 dark:text-slate-100"
                  >
                    <option value="">—</option>
                    {LEITURA_FLUXO_OPTIONS.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {[
                { label: 'Ponto de Interesse (POI)', field: 'ponto_interesse' as const, opts: POI_OPTIONS },
                { label: 'Motivador da Entrada', field: 'motivador_entrada' as const, opts: MOTIVADOR_ENTRADA_OPTIONS },
                { label: 'Stop atrás de', field: 'stop_atras_de' as const, opts: STOP_ATRAS_OPTIONS },
                { label: 'Onde estava o Alvo', field: 'alvo_em' as const, opts: ALVO_EM_OPTIONS },
                { label: 'Saída por', field: 'saida_por' as const, opts: SAIDA_POR_OPTIONS },
                { label: 'Alinhamento Interno', field: 'alinhamento_interno' as const, opts: ALINHAMENTO_INTERNO_OPTIONS },
                { label: 'Alinhamento Externo', field: 'alinhamento_externo' as const, opts: ALINHAMENTO_EXTERNO_OPTIONS },
                { label: 'Sentimentos', field: 'sentimentos' as const, opts: SENTIMENTOS_FECHADOS },
              ].map((grp) => (
                <div key={grp.field} className="space-y-1.5">
                  <div className="font-semibold text-slate-500">{grp.label}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {grp.opts.map((opt) => {
                      const active = (fichaDraft[grp.field] ?? []).includes(opt);
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() =>
                            setFichaDraft({
                              ...fichaDraft,
                              [grp.field]: toggleInList(fichaDraft[grp.field], opt),
                            })
                          }
                          className={`rounded border px-2 py-1 text-[11px] font-medium transition ${
                            active
                              ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-500'
                          }`}
                        >
                          {opt}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              <button
                type="button"
                onClick={() => void saveFicha()}
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 py-2 font-bold hover:opacity-90 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Salvando...' : 'Salvar e Revisar Ficha'}
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-500">Transcrição / Eventos</div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] p-2.5 space-y-1.5 max-h-40 overflow-y-auto">
                  {(activeOp.live_transcript ?? []).length === 0 ? (
                    <div className="text-slate-500">Sem transcrição registrada.</div>
                  ) : (
                    activeOp.live_transcript!.map((t, i) => (
                      <div key={i} className="leading-relaxed">
                        <span className="font-mono text-slate-400 mr-1.5">{t.time}</span>
                        <span className="font-bold uppercase text-[10px] mr-1.5">{t.role}:</span>
                        <span>{t.text}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <label className="block text-slate-500">
                Tag de Biblioteca
                <select
                  value={libTag}
                  onChange={(e) => setLibTag(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-1.5 text-slate-900 dark:text-slate-100"
                >
                  <option value="">Sem tag</option>
                  {LIBRARY_TAG_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </label>

              <label className="block text-slate-500">
                Nota do Trader
                <textarea
                  value={notaDraft}
                  onChange={(e) => setNotaDraft(e.target.value)}
                  rows={5}
                  className="mt-1 w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent p-2.5 text-slate-900 dark:text-slate-100"
                />
              </label>

              <button
                type="button"
                onClick={() => void saveFicha()}
                disabled={saving}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 py-2 font-bold hover:opacity-90 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Salvando...' : 'Salvar Nota & Tag'}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Theater full-viewport video lightbox modal */}
      {theaterVideo && (
        <div
          data-testid="replay-theater-modal"
          className="fixed inset-0 z-50 bg-black/92 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5"
          onClick={() => setTheaterVideo(null)}
        >
          <div
            ref={theaterStageRef}
            className="w-[95vw] h-[90vh] max-w-[1760px] rounded-xl border border-slate-700 bg-[#0B0F17] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 bg-slate-900/95 border-b border-slate-800">
              <div className="flex items-center gap-2 min-w-0">
                <span className="truncate text-xs sm:text-sm font-semibold text-slate-100" title={theaterVideo.title}>
                  {theaterVideo.title}
                </span>
                {(theaterVideo.resolution || theaterVideo.fps) && (
                  <span className="shrink-0 rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                    {theaterVideo.resolution || ''}
                    {theaterVideo.fps ? `${theaterVideo.resolution ? ' · ' : ''}${theaterVideo.fps} fps` : ''}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {theaterVideo.mosaicLayout && theaterVideo.mosaicLayout.quadrants.length > 1 && (
                  <div className="flex items-center gap-1 mr-1">
                    <button
                      type="button"
                      onClick={() => setTheaterZoom('ALL')}
                      className={`rounded px-2 py-1 text-[11px] font-semibold transition ${
                        theaterZoom === 'ALL'
                          ? 'bg-emerald-500 text-slate-950'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      Todas
                    </button>
                    {theaterVideo.mosaicLayout.quadrants.map((q) => (
                      <button
                        key={q.slot}
                        type="button"
                        onClick={() => setTheaterZoom(q.slot)}
                        className={`rounded px-2 py-1 text-[11px] font-semibold transition ${
                          theaterZoom === q.slot
                            ? 'bg-sky-500 text-slate-950'
                            : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                        }`}
                      >
                        {q.label || `T${q.slot}`}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center gap-0.5 rounded-lg border border-slate-700 bg-slate-950 p-0.5">
                  {[0.5, 1, 1.5, 2].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => {
                        setTheaterSpeed(s);
                        if (theaterVideoRef.current) theaterVideoRef.current.playbackRate = s;
                      }}
                      className={`rounded px-1.5 py-0.5 font-mono text-[11px] transition ${
                        theaterSpeed === s
                          ? 'bg-slate-700 text-white font-bold'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {s}x
                    </button>
                  ))}
                </div>

                {desktopMode && (
                  <button
                    type="button"
                    onClick={() => {
                      const currentT = theaterVideoRef.current?.currentTime ?? theaterVideo.initialTime;
                      void openVideoInNewWindow({
                        url: theaterVideo.url,
                        title: theaterVideo.title,
                        resolution: theaterVideo.resolution,
                        fps: theaterVideo.fps,
                        sourceEl: theaterVideoRef.current,
                        mosaicLayout: theaterVideo.mosaicLayout,
                      }).then(() => {
                        if (theaterVideoRef.current) theaterVideoRef.current.currentTime = currentT;
                      });
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                    title="Abrir em janela separada para outro monitor"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Nova janela
                  </button>
                )}

                <button
                  type="button"
                  onClick={toggleTheaterNativeFullscreen}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-800"
                  title="Alternar tela cheia do monitor"
                  aria-label="Alternar tela cheia do monitor"
                >
                  <Maximize2 className="w-3.5 h-3.5" />
                  Tela cheia
                </button>

                <button
                  type="button"
                  onClick={() => {
                    if (document.fullscreenElement) {
                      void document.exitFullscreen?.().catch(() => undefined);
                    }
                    setTheaterVideo(null);
                  }}
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 hover:text-white"
                  aria-label="Fechar player expandido"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 bg-black relative overflow-hidden flex items-center justify-center">
              <video
                key={theaterVideo.url}
                ref={theaterVideoRef}
                src={theaterVideo.url}
                controls
                autoPlay
                playsInline
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  v.playbackRate = theaterSpeed;
                  if (theaterVideo.initialTime > 0.1 && Number.isFinite(v.duration)) {
                    v.currentTime = Math.min(v.duration, theaterVideo.initialTime);
                  }
                }}
                style={
                  theaterVideo.mosaicLayout && theaterZoom !== 'ALL'
                    ? {
                        transformOrigin: '0 0',
                        transform: computeQuadrantZoomTransform(theaterVideo.mosaicLayout, theaterZoom).cssTransform,
                      }
                    : undefined
                }
                className={`w-full h-full bg-black transition-transform duration-150 ${
                  theaterVideo.mosaicLayout && theaterZoom !== 'ALL' ? 'object-fill' : 'object-contain'
                }`}
              />
            </div>
          </div>
        </div>
      )}

      {/* Keyframe full-size preview modal */}
      {previewKeyframe && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-4"
          onClick={() => setPreviewKeyframe(null)}
        >
          <div
            className="w-full max-w-5xl rounded-xl border border-slate-700 bg-[#11161E] overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800">
              <div className="flex items-center gap-2 text-xs text-slate-100">
                <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${KEYFRAME_MOMENT_META[previewKeyframe.moment].badgeClass}`}>
                  {KEYFRAME_MOMENT_META[previewKeyframe.moment].label}
                </span>
                <span className="font-mono text-slate-400">
                  +{previewKeyframe.elapsedSec}s
                  {previewKeyframe.pontos != null ? ` · ${previewKeyframe.pontos > 0 ? '+' : ''}${previewKeyframe.pontos} pts` : ''}
                  {previewKeyframe.resultadoAberto != null ? ` · ${formatMoney(previewKeyframe.resultadoAberto, workspace.currency_symbol)}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setPreviewKeyframe(null)}
                className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="bg-black flex items-center justify-center">
              <img
                src={previewKeyframe.imageDataUrl}
                alt={KEYFRAME_MOMENT_META[previewKeyframe.moment].label}
                className="max-h-[78vh] w-auto object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
