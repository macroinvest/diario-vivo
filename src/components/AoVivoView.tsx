import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowLeftRight,
  ArrowUpRight,
  Ban,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Crosshair,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  HeartPulse,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Square,
  Video,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  Checkin,
  EmotionalState,
  ExecutionRow,
  Operation,
  OperationKind,
  SensorSlotConfig,
  SessionMode,
  TranscriptLine,
  Workspace,
} from '../types/diario.ts';
import {
  applyScreenSnapshot,
  buildSessionStartDisciplineMessage,
  createInitialFlatGate,
  emptyTrackedTrade,
  evaluateInitialFlatGate,
  forceCloseTrackedTrade,
  type InitialFlatGate,
  type ScreenSnapshot,
  type TrackedTradeState,
} from '../utils/liveSessionTracker.ts';
import {
  buildReplayFileName,
  buildSessionReplayFileName,
  buildSlotReplayFileName,
  computeScreenRecordingProfile,
  createSingleScreenRecordingStream,
  describeMultiScreenLayout,
  pickPrimaryRecordingSlot,
  pickSupportedVideoMime,
  selectRecordingScreens,
} from '../utils/multiScreenCapture.ts';
import {
  countActiveSensorRois,
  cropRoiFromVideo,
  findBoletaRoi,
  getBoletaCalibrationSummary,
  normalizeSensorSlots,
  ROI_KIND_META,
} from '../utils/sensorRoi.ts';
import {
  computeRgbaSimilarityMae,
  detectMissedScalpByResDia,
  detectQtdOpenSignal,
  extractVideoRoiImageData,
  isBoletaRowOccludedBuffer,
  isLikelyWhiteOccludedFrame,
  isPlausiblePrice,
  resolveMatchedAssetForPrice,
  shouldRejectUnconfirmedOcrOpen,
  type OcrFrameSource,
  type RgbaBuffer,
} from '../utils/profitOcr.ts';
import {
  estimateOpenProfitFeeCt,
  inferLastPriceFromBoleta,
  pickPreEntryResDia,
  resolveLiveLastPrice,
  type LiveLastPriceSource,
} from '../utils/profitFinancials.ts';
import { LocalOcrWorker } from '../services/localOcrWorker.ts';
import { saveTradeKeyframes } from '../services/keyframeStore.ts';
import {
  pickSaveDirectory,
  saveTradeVideos,
  supportsDirectoryPicker,
  writeVideoToDirectory,
  type DirectoryWritableHandle,
} from '../services/videoStore.ts';
import {
  captureMultiScreenKeyframeDataUrl,
  captureMultiScreenKeyframeDataUrlAsync,
  KEYFRAME_MOMENT_META,
  minKeyframeDeltaForAsset,
  pickPreEntryFrame,
  selectBestAuditKeyframes,
  shouldUpdateExtremeKeyframe,
  type KeyframeMoment,
  type PreEntryBufferItem,
  type TradeKeyframe,
} from '../utils/tradeKeyframes.ts';
import {
  buildCoalescedLotSpeech,
  getSpeechRecognitionCtor,
  isLikelyTtsEcho,
  isSpeechSynthesisSupported,
  parseLotAdditionEvent,
  speakPtBr,
  stopSpeaking,
  type SpeechRecognitionLike,
} from '../utils/liveVoice.ts';
import {
  canDispatchBackgroundAi,
  classifyPostTradeAnswer,
  formatShortEntrySpeech,
  normalizeShortPostTradePrompt,
  pickPreRollBank,
  POST_ANSWER_FALLBACK_TIMEOUT_MS,
  POST_ANSWER_TAIL_MS,
  PRE_ROLL_TARGET_MS,
  shortenLiveQuestion,
} from '../utils/postTradeWorkflow.ts';
import { formatDuration, formatMoney, getTickSize, makeSafeId, parseProfitText, resolveBaseTicker, roundHalfUp } from '../utils/tradingMath.ts';
import {
  captureDesktopDisplayStream,
  formatDesktopDisplayLabel,
  getDesktopApi,
  isDesktopApp,
  resolveWorkspaceDesktopAssignments,
  type DesktopDisplaySource,
} from '../utils/desktopBridge.ts';
import {
  buildWindowsConnectorBat,
  buildWindowsRtdBridgeScript,
  computeTurboTargetHz,
  DEFAULT_BUNDLE_CONFIG_URL,
  DEFAULT_BUNDLE_POP_URL,
  DEFAULT_BUNDLE_PROBE_URL,
  DEFAULT_BUNDLE_STATUS_URL,
  DEFAULT_HF_CONFIG_URL,
  DEFAULT_HF_FRAMES_URL,
  DEFAULT_HF_MONITORS_URL,
  DEFAULT_PROFIT_AUDIT_URL,
  DEFAULT_PROFIT_EXPORTS_URL,
  DEFAULT_RTD_BRIDGE_URL,
  deriveFichaFromRtd,
  getRtdPriceBoundsInWindow,
  parseRtdBridgePayload,
  pushRtdTick,
  selectRtdQuoteForAsset,
  shouldMarkBridgeUnreachable,
  TURBO_IDLE_HZ,
  TURBO_IN_POSITION_HZ,
  type ProfitAuditBridgePayload,
  type ProfitExportWatcherPayload,
  type RtdBridgePayload,
  type RtdTickSample,
  type WindowsBundlePopResponse,
  type WindowsBundleProbeResponse,
  type WindowsBundleStatusPayload,
  type WindowsHfFramesPayload,
  type WindowsHfMonitor,
  type WindowsHfMonitorsPayload,
  type WindowsSealedBundlePayload,
} from '../utils/rtdBridge.ts';
import {
  formatMicDeviceLabel,
  pickPreferredMicDeviceId,
  type AudioInputOption,
} from '../utils/localSpeech.ts';
import {
  disposeLocalSpeechWorker,
  transcribeAudioBlobWithFallback,
  type LocalSpeechProgress,
} from '../services/localSpeechService.ts';
import {
  createInitialVoiceVadState,
  isDuplicateLiveVoiceLine,
  stepVoiceVad,
  type LiveVoicePhase,
} from '../utils/voiceVad.ts';
import {
  DEFAULT_NATIVE_VIDEO_FLUSH_URL,
  DEFAULT_NATIVE_VIDEO_PIN_URL,
  DEFAULT_NATIVE_VIDEO_STATUS_URL,
  formatNativeVideoBadge,
  parseNativeVideoStatus,
  shouldUseNativeExternalRecorder,
  type NativeVideoStatusPayload,
} from '../utils/nativeVideoBridge.ts';
import {
  validateVisualAuditMatch,
  type ProfitAuditSource,
  type VisualAuditRow,
} from '../utils/profitAudit.ts';
import {
  computeRoiChangeHash,
  decodeBase64RgbaBuffer,
  filterPlausibleHighFreqMoney,
  filterPlausibleHighFreqPrices,
  HighFreqFrameQueue,
  mapSlotRoiToWindowsRect,
  parseDvbdBundleArrayBuffer,
  pickMatchingWindowsMonitor,
  type HighFreqDecodedSample,
  type HighFreqRoiKind,
} from '../utils/highFreqCapture.ts';
import {
  extractMatchedRtdUltimoSamples,
  reconstructTradeFromBundle,
  selectBundleDecodeIndices,
  selectMedioIndicesForQtdTransitions,
  type DecodedNumericPoint,
  type DecodedQtdPoint,
} from '../utils/tradeBundleProcessor.ts';
import { getFirebaseAuthHeaders } from '../firebase.ts';
import { RoiEditorModal } from './RoiEditorModal.tsx';
import { QtdZoomPreview } from './QtdZoomPreview.tsx';

const EXIT_ANNOUNCE_RE = /\b(vou\s+zerar|zerando|vou\s+sair|saindo|encerrar\s+agora)\b/i;

interface CapturedScreen {
  id: string;
  slot: 1 | 2 | 3 | 4;
  label: string;
  deviceLabel: string;
  stream: MediaStream;
  width: number;
  height: number;
}

const SLOT_LABELS_KEY_PREFIX = 'dv_slot_labels_';

function loadSavedSlotLabels(wsId: string): Partial<Record<1 | 2 | 3 | 4, string>> {
  try {
    const raw = window.localStorage.getItem(`${SLOT_LABELS_KEY_PREFIX}${wsId}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    const out: Partial<Record<1 | 2 | 3 | 4, string>> = {};
    ([1, 2, 3, 4] as const).forEach((s) => {
      if (typeof parsed[String(s)] === 'string' && parsed[String(s)].trim()) {
        out[s] = parsed[String(s)].trim();
      }
    });
    return out;
  } catch {
    return {};
  }
}

function saveSlotLabel(wsId: string, slot: 1 | 2 | 3 | 4, deviceLabel: string): void {
  const clean = deviceLabel.trim();
  if (!clean) return;
  try {
    const cur = loadSavedSlotLabels(wsId);
    cur[slot] = clean;
    window.localStorage.setItem(`${SLOT_LABELS_KEY_PREFIX}${wsId}`, JSON.stringify(cur));
  } catch {
    // ignore storage errors
  }
}

function swapSavedSlotLabels(wsId: string, slotA: 1 | 2 | 3 | 4, slotB: 1 | 2 | 3 | 4): void {
  try {
    const cur = loadSavedSlotLabels(wsId);
    const tmp = cur[slotA];
    if (cur[slotB]) cur[slotA] = cur[slotB];
    else delete cur[slotA];
    if (tmp) cur[slotB] = tmp;
    else delete cur[slotB];
    window.localStorage.setItem(`${SLOT_LABELS_KEY_PREFIX}${wsId}`, JSON.stringify(cur));
  } catch {
    // ignore storage errors
  }
}

interface RecordedSlotTrack {
  slot: 1 | 2 | 3 | 4;
  slotLabel: string;
  isPrimary: boolean;
  resolution: string;
  fps: number;
  blob: Blob;
}

interface ActiveSlotRecorder {
  slot: 1 | 2 | 3 | 4;
  slotLabel: string;
  isPrimary: boolean;
  resolution: string;
  fps: number;
  recorder: MediaRecorder;
  chunks: Blob[];
  cleanup: () => void;
  syncAudioTracks: () => void;
}

interface PreRollBank {
  startedMs: number;
  recorders: Map<number, ActiveSlotRecorder>;
}

interface PendingPostTradeSession {
  op: Operation;
  transcript: TranscriptLine[];
  ficha: NonNullable<Operation['ficha']>;
  openedAtMs: number;
  answered: boolean;
  finalizeTimer: number | null;
  fallbackTimer: number | null;
}

interface LocalRecording {
  id: string;
  opId: string | null;
  fileName: string;
  blob: Blob;
  tracks: Array<RecordedSlotTrack & { fileName: string }>;
  sizeMb: string;
  screenCount: number;
}

interface AoVivoViewProps {
  isActiveTab?: boolean;
  workspace: Workspace;
  workspaces: Workspace[];
  operations: Operation[];
  checkins: Checkin[];
  onSwitchWorkspace: (wsId: string) => void;
  onCreateOperation: (op: Omit<Operation, 'ownerId' | 'createdAt' | 'updatedAt'>) => Promise<Operation | undefined>;
  onUpdateOperation?: (opId: string, patch: Partial<Operation>) => Promise<void>;
  onBackgroundAnalyzeOperation?: (op: Operation) => Promise<boolean>;
  onUpdateWorkspace: (wsId: string, patch: Partial<Workspace>) => Promise<void>;
  onOpenReplay: (opId: string) => void;
  onCreateCheckin: (checkin: Omit<Checkin, 'ownerId' | 'createdAt'>) => Promise<void>;
  onGoAjustes: () => void;
  onOpenProfitPaste?: () => void;
  onCommitExecutions?: (
    rows: ExecutionRow[],
    options?: { onlyReconcile?: boolean; auditSource?: ProfitAuditSource }
  ) => Promise<{ novas: number; casadas: number; replayCasadas: number }>;
  notify: (msg: string, tone?: 'ok' | 'err' | 'warn') => void;
}

function ScreenSlotCard({
  slotConfig,
  screen,
  showRoiOverlay,
  isGuidedTarget,
  canSwap,
  pausePreview,
  isDesktopMode,
  desktopDisplays,
  onVideoRef,
  onConnect,
  onDisconnect,
  onSwap,
  onEditRoi,
  onBindDesktopDisplay,
}: {
  slotConfig: SensorSlotConfig;
  screen: CapturedScreen | null;
  showRoiOverlay: boolean;
  isGuidedTarget: boolean;
  canSwap: boolean;
  pausePreview?: boolean;
  isDesktopMode?: boolean;
  desktopDisplays?: DesktopDisplaySource[];
  onVideoRef: (id: string, el: HTMLVideoElement | null) => void;
  onConnect: (slot: 1 | 2 | 3 | 4) => void;
  onDisconnect: (id: string) => void;
  onSwap: (slot: 1 | 2 | 3 | 4) => void;
  onEditRoi: (slot: 1 | 2 | 3 | 4) => void;
  onBindDesktopDisplay?: (slot: 1 | 2 | 3 | 4, displayId: string) => void;
}) {
  const localRef = useRef<HTMLVideoElement | null>(null);
  const sensorRoiCount = slotConfig.rois.filter((r) => r.kind !== 'privacidade').length;
  const privacyCount = slotConfig.rois.filter((r) => r.kind === 'privacidade').length;

  useEffect(() => {
    const el = localRef.current;
    if (!screen) return;
    onVideoRef(screen.id, el);
    if (el) {
      if (el.srcObject !== screen.stream) {
        el.srcObject = screen.stream;
      }
      void el.play().catch(() => undefined);
    }
    return () => {
      onVideoRef(screen.id, null);
    };
  }, [screen, onVideoRef]);

  // Never call el.pause() on live desktop capture <video> elements: in Electron/Windows,
  // pausing a capture <video> prevents initial frame decode (black tiles on Telas 3/4)
  // and can stall Chromium's compositor/MediaRecorder pipeline.
  useEffect(() => {
    const el = localRef.current;
    if (!el || !screen) return;
    if (!pausePreview && el.paused) {
      void el.play().catch(() => undefined);
    }
  }, [pausePreview, screen]);

  return (
    <div
      className={`rounded-lg border overflow-hidden transition ${
        isGuidedTarget
          ? 'border-sky-400 ring-2 ring-sky-500/40 bg-sky-500/5'
          : screen
            ? 'border-emerald-500/40 bg-slate-950'
            : 'border-slate-300 dark:border-slate-700/80 bg-slate-50 dark:bg-[#0B0F14]'
      }`}
    >
      {/* Video / Placeholder stage */}
      <div className="relative aspect-video bg-slate-950 overflow-hidden">
        {screen ? (
          <video ref={localRef} autoPlay muted playsInline className="w-full h-full object-contain" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center">
            <Monitor className={`w-5 h-5 ${isGuidedTarget ? 'text-sky-400 animate-pulse' : 'text-slate-600'}`} />
            <span className="text-[11px] font-medium text-slate-400">
              {isGuidedTarget
                ? `Escolha esta janela no Chrome...`
                : `Slot ${slotConfig.slot} pronto para conectar`}
            </span>
          </div>
        )}

        {/* Live ROI / Privacy overlay */}
        {showRoiOverlay &&
          slotConfig.rois.map((roi) => {
            const meta = ROI_KIND_META[roi.kind];
            return (
              <div
                key={roi.id}
                className="absolute pointer-events-none"
                style={{
                  left: `${roi.x * 100}%`,
                  top: `${roi.y * 100}%`,
                  width: `${roi.w * 100}%`,
                  height: `${roi.h * 100}%`,
                  border: `1.5px solid ${meta.stroke}`,
                  backgroundColor: roi.kind === 'privacidade' ? 'rgba(2, 6, 23, 0.85)' : meta.fill,
                }}
              >
                <span
                  className="absolute top-0 left-0 px-1 text-[9px] font-bold text-white leading-tight whitespace-nowrap"
                  style={{ backgroundColor: meta.badgeBg }}
                >
                  {meta.shortLabel}
                </span>
              </div>
            );
          })}

        {/* Corner status */}
        <div className="absolute top-1.5 left-1.5 flex items-center gap-1.5 rounded bg-slate-950/85 px-1.5 py-0.5 text-[10px] font-semibold text-slate-100">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              screen ? 'bg-emerald-400' : isGuidedTarget ? 'bg-sky-400 animate-pulse' : 'bg-slate-500'
            }`}
          />
          Tela {slotConfig.slot}
          {screen && screen.width > 0 && screen.height > 0 ? (
            <span className="font-mono text-slate-400 font-normal">
              {screen.width}×{screen.height}
            </span>
          ) : null}
        </div>

        {screen && (
          <button
            type="button"
            onClick={() => onDisconnect(screen.id)}
            title={`Desconectar Tela ${slotConfig.slot}`}
            className="absolute top-1.5 right-1.5 rounded bg-slate-950/85 p-1 text-slate-300 hover:text-rose-400 transition"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Slot footer bar */}
      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 bg-white dark:bg-[#11161E] border-t border-slate-200 dark:border-slate-800 text-[11px]">
        <div className="min-w-0">
          <div className="font-semibold truncate text-slate-800 dark:text-slate-100">{slotConfig.name}</div>
          <div className="text-[10px] font-mono text-slate-500">
            {sensorRoiCount > 0 ? `${sensorRoiCount} ROI` : 'Tela inteira'}
            {privacyCount > 0 ? ` · ${privacyCount} priv.` : ''}
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => onEditRoi(slotConfig.slot)}
            title="Configurar nome e máscaras ROI (Olho do Sensor)"
            className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Crosshair className="w-3 h-3 text-emerald-500" />
            ROI
          </button>
          {screen && canSwap && (
            <button
              type="button"
              onClick={() => onSwap(slotConfig.slot)}
              title="Trocar monitor deste slot com o próximo slot conectado"
              className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-1.5 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <ArrowLeftRight className="w-3 h-3 text-sky-500" />
              Trocar
            </button>
          )}
          {isDesktopMode && desktopDisplays && desktopDisplays.length > 0 && onBindDesktopDisplay ? (
            <select
              value={slotConfig.desktopDisplayId ?? ''}
              onChange={(e) => onBindDesktopDisplay(slotConfig.slot, e.target.value)}
              title="Escolha o monitor salvo para este slot (conecta automaticamente neste workspace)"
              className="max-w-[140px] rounded border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300 outline-none truncate"
            >
              <option value="">Escolher monitor...</option>
              {desktopDisplays.map((d, idx) => (
                <option key={d.displayId} value={d.displayId} className="bg-slate-900 text-slate-100">
                  {formatDesktopDisplayLabel(d, idx)}
                </option>
              ))}
            </select>
          ) : !screen ? (
            <button
              type="button"
              onClick={() => onConnect(slotConfig.slot)}
              className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
            >
              <Plus className="w-3 h-3" />
              Conectar
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function AoVivoView({
  workspace,
  workspaces,
  operations,
  checkins,
  onSwitchWorkspace,
  onCreateOperation,
  onUpdateOperation,
  onBackgroundAnalyzeOperation,
  onUpdateWorkspace,
  onOpenReplay,
  onCreateCheckin,
  onGoAjustes,
  isActiveTab = true,
  onOpenProfitPaste,
  onCommitExecutions,
  notify,
}: AoVivoViewProps) {
  const opEntries = Object.entries(workspace.operacionais ?? {});
  const [sessionActive, setSessionActive] = useState(false);
  const [sessionStartMs, setSessionStartMs] = useState<number | null>(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [mode, setMode] = useState<SessionMode>(workspace.default_mode || 'GESTAO');
  const [activeOpKey, setActiveOpKey] = useState<string>(opEntries[0]?.[0] ?? '');
  const [openTrade, setOpenTrade] = useState<{
    side: 'COMPRA' | 'VENDA';
    startedAt: string;
    startedMs: number;
    operacional: string | null;
    transcript: TranscriptLine[];
  } | null>(null);
  const [feed, setFeed] = useState<TranscriptLine[]>([]);
  const [noteInput, setNoteInput] = useState('');

  // Multi-screen capture + live AI telemetry state
  const [screens, setScreens] = useState<CapturedScreen[]>([]);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureBlockedByFrame, setCaptureBlockedByFrame] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [autoAiFicha, setAutoAiFicha] = useState(true);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [micListening, setMicListening] = useState(false);
  const [micStreamActive, setMicStreamActive] = useState(false);
  const [micMuted, setMicMuted] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [micDevices, setMicDevices] = useState<AudioInputOption[]>([]);
  const [selectedMicId, setSelectedMicId] = useState<string>(() => {
    try {
      return window.localStorage.getItem('dv_selected_mic_id') || '';
    } catch {
      return '';
    }
  });
  const micBarSetupRef = useRef<HTMLDivElement | null>(null);
  const micBarCockpitRef = useRef<HTMLDivElement | null>(null);
  const micPctTextRef = useRef<HTMLSpanElement | null>(null);
  const [bundleRetryNonce, setBundleRetryNonce] = useState<number>(0);
  const [micStreamVersion, setMicStreamVersion] = useState<number>(0);
  const [localSttState, setLocalSttState] = useState<LocalSpeechProgress | null>(null);
  const [localDictating, setLocalDictating] = useState(false);
  const [advancedToolsOpen, setAdvancedToolsOpen] = useState(false);
  const [docHidden, setDocHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false
  );
  const previewHidden = !isActiveTab || docHidden;
  const [aiReading, setAiReading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [tracked, setTracked] = useState<TrackedTradeState>(() => emptyTrackedTrade());
  const [recordingNow, setRecordingNow] = useState(false);
  const [postTradeTailActive, setPostTradeTailActive] = useState(false);
  const [preRollReady, setPreRollReady] = useState(false);
  const [recordings, setRecordings] = useState<LocalRecording[]>([]);
  const [saveFolderName, setSaveFolderName] = useState<string | null>(null);
  const [previewRec, setPreviewRec] = useState<{ rec: LocalRecording; url: string } | null>(null);
  const [showRoiOverlay, setShowRoiOverlay] = useState(true);
  const [editingSlot, setEditingSlot] = useState<1 | 2 | 3 | 4 | null>(null);
  const [guidedSlot, setGuidedSlot] = useState<1 | 2 | 3 | 4 | null>(null);
  const [aoVivoStage, setAoVivoStage] = useState<'prep' | 'cockpit'>('prep');

  const sensorSlots = normalizeSensorSlots(workspace.sensor_slots);
  const roiCounts = countActiveSensorRois(sensorSlots);
  const boletaCalib = getBoletaCalibrationSummary(sensorSlots);
  const pendingEnabledSlots = sensorSlots.filter(
    (sl) => !screens.some((sc) => sc.slot === sl.slot)
  );

  // 0-token local browser OCR (only live sensor mode)
  const [ocrAsset, setOcrAsset] = useState<string>(() => workspace.ativos?.[0]?.ticker || 'WDO');
  const [ocrProgress, setOcrProgress] = useState<{ status: string; progress: number } | null>(null);
  const [ocrOccluded, setOcrOccluded] = useState(false);
  const [hasBaseline, setHasBaseline] = useState(false);
  const [liveResDia, setLiveResDia] = useState<number | null>(null);
  const [lastDeltaResDia, setLastDeltaResDia] = useState<number | null>(null);
  const [lastQtdRaw, setLastQtdRaw] = useState<string>('');

  // Pre-session Check-in state
  const [chkEmo, setChkEmo] = useState<EmotionalState>('BOM');
  const [chkDormiu, setChkDormiu] = useState(true);
  const [chkProblema, setChkProblema] = useState(false);
  const [chkNota, setChkNota] = useState('');
  const [savingChk, setSavingChk] = useState(false);

  // Refs for clean async polling & recording without stale closures
  const videoRefs = useRef<Map<string, HTMLVideoElement | null>>(new Map());
  const screensRef = useRef<CapturedScreen[]>([]);
  const sensorSlotsRef = useRef<SensorSlotConfig[]>(sensorSlots);
  const trackedRef = useRef<TrackedTradeState>(tracked);
  const sessionFlatGateRef = useRef<InitialFlatGate>(createInitialFlatGate(false));
  const sessionActiveRef = useRef(sessionActive);
  const aiEnabledRef = useRef(aiEnabled);
  const ocrAssetRef = useRef(ocrAsset);
  const readingInFlightRef = useRef(false);
  const ocrWorkerRef = useRef<LocalOcrWorker | null>(null);
  const qtdBaselineRef = useRef<RgbaBuffer | null>(null);
  const flatRdHistRef = useRef<Array<{ ms: number; value: number }>>([]);
  const lastClosedTradeMsRef = useRef<number | null>(null);
  const lastRdReadMsRef = useRef(0);
  const priorFeeCtRef = useRef<number | null>(null);
  const preEntryBufRef = useRef<PreEntryBufferItem[]>([]);
  const tradeKeyframesRef = useRef<TradeKeyframe[]>([]);
  const pendingKfEncodesRef = useRef<Array<Promise<void>>>([]);
  const tradeKfGenRef = useRef(0);
  const savedMepPtsRef = useRef<number | null>(null);
  const savedMenPtsRef = useRef<number | null>(null);
  const savedMepMsRef = useRef<number>(0);
  const savedMenMsRef = useRef<number>(0);
  const lastOcclusionMsRef = useRef<number>(0);
  const lastRecoveredTradeMsRef = useRef<number>(0);
  const [liveKeyframeCount, setLiveKeyframeCount] = useState(0);
  const workspaceRef = useRef(workspace);
  const modeRef = useRef(mode);
  const activeOpKeyRef = useRef(activeOpKey);
  const multiRecordersRef = useRef<Map<number, ActiveSlotRecorder>>(new Map());
  const preRollARef = useRef<PreRollBank | null>(null);
  const preRollBRef = useRef<PreRollBank | null>(null);
  const pendingPostTradeRef = useRef<PendingPostTradeSession | null>(null);
  const bgAiQueueRef = useRef<Operation[]>([]);
  const bgAiInFlightRef = useRef(false);
  const autoAiFichaRef = useRef(autoAiFicha);
  const saveDirRef = useRef<DirectoryWritableHandle | null>(null);
  const peakRecordedScreensRef = useRef(0);
  const voiceEnabledRef = useRef(voiceEnabled);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const speechUnsupportedRef = useRef(false);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micMutedRef = useRef(micMuted);
  const manualMicWantRef = useRef(false);
  const feedScrollRef = useRef<HTMLDivElement | null>(null);
  const pendingLotSpeechRef = useRef<{
    from: number;
    to: number;
    total: number;
    timer: number | null;
  } | null>(null);

  // Profit Pro RTD Local Bridge (http://127.0.0.1:8765/rtd) — ALWAYS enabled in Windows Desktop app
  const [rtdEnabled, setRtdEnabled] = useState<boolean>(() => {
    if (isDesktopApp()) return true;
    try {
      const saved = window.localStorage.getItem('dv_rtd_bridge_enabled');
      return saved === '1';
    } catch {
      return false;
    }
  });
  const [rtdStatus, setRtdStatus] = useState<'off' | 'connecting' | 'connected' | 'offline'>('off');
  const [bridgeReachable, setBridgeReachable] = useState(false);
  const [rtdActiveSymbol, setRtdActiveSymbol] = useState<string | null>(null);
  const [rtdLastPrice, setRtdLastPrice] = useState<number | null>(null);
  const [rtdGuideOpen, setRtdGuideOpen] = useState(false);
  const [rtdWatchDir, setRtdWatchDir] = useState<string | null>(null);
  const [hfTurboEnabled, setHfTurboEnabled] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('dv_hf_turbo_enabled');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [hfActualHz, setHfActualHz] = useState<number>(0);
  const [hfWindowsMonitors, setHfWindowsMonitors] = useState<WindowsHfMonitor[]>([]);
  const [hfMonitorMap, setHfMonitorMap] = useState<Record<number, number>>(() => {
    try {
      const raw = window.localStorage.getItem('dv_hf_monitor_map');
      return raw ? (JSON.parse(raw) as Record<number, number>) : {};
    } catch {
      return {};
    }
  });
  const desktopMode = isDesktopApp();
  const [desktopDisplays, setDesktopDisplays] = useState<DesktopDisplaySource[]>([]);
  const [desktopReplaysDir, setDesktopReplaysDir] = useState<string>('');
  const [windowDisplayId, setWindowDisplayId] = useState<string | null>(null);
  const [restartingConnector, setRestartingConnector] = useState(false);
  const [revealedExtraSlots, setRevealedExtraSlots] = useState<number[]>([]);
  const [autoMinimizeOnStart, setAutoMinimizeOnStart] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('dv_desktop_auto_minimize');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const [lightRecordMode, setLightRecordMode] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem('dv_light_record_mode');
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });
  const lightRecordModeRef = useRef(lightRecordMode);
  lightRecordModeRef.current = lightRecordMode;
  const desktopAutoConnectedWsRef = useRef<string>('');
  const [detectedExportFile, setDetectedExportFile] = useState<{
    name: string;
    mtimeMs: number;
    content: string;
  } | null>(null);
  const [reconcilingExport, setReconcilingExport] = useState(false);
  const lastSeenExportMtimeRef = useRef<number>(0);
  const lastSeenClipboardSeqRef = useRef<number>(0);
  const bridgeReachableRef = useRef(false);
  const reportBeforeCropRef = useRef<string | null>(null);
  const hfTurboEnabledRef = useRef(hfTurboEnabled);
  const hfActualHzRef = useRef(hfActualHz);
  const hfRoisPayloadRef = useRef<Record<string, { left: number; top: number; width: number; height: number }>>({});
  const localVoiceRecorderRef = useRef<{ recorder: MediaRecorder; chunks: Blob[] } | null>(null);
  const localDictateRecorderRef = useRef<{ recorder: MediaRecorder; chunks: Blob[] } | null>(null);
  const voicePreRollRecRef = useRef<{ recorder: MediaRecorder; chunks: Blob[] } | null>(null);
  const lastVoicePreRollBlobRef = useRef<Blob | null>(null);
  const pendingPreEntryAudioRef = useRef<Blob | null>(null);
  const selectedMicIdRef = useRef(selectedMicId);
  const hfQueueRef = useRef<HighFreqFrameQueue>(new HighFreqFrameQueue(180));
  const hfSamplesRef = useRef<{ ultimo: HighFreqDecodedSample[]; res_aberto: HighFreqDecodedSample[] }>({
    ultimo: [],
    res_aberto: [],
  });
  const hfLastWindowSeqRef = useRef<number>(0);
  const hfDrainingRef = useRef(false);
  const hfLastFlatWarmupMsRef = useRef<Record<HighFreqRoiKind, number>>({ ultimo: 0, res_aberto: 0 });
  const hfLastBrowserHashRef = useRef<Record<HighFreqRoiKind, string>>({ ultimo: '', res_aberto: '' });
  const hfCropCanvasesRef = useRef<Record<HighFreqRoiKind, HTMLCanvasElement | null>>({
    ultimo: null,
    res_aberto: null,
  });
  const rtdEnabledRef = useRef(rtdEnabled);
  const rtdLatestPayloadRef = useRef<RtdBridgePayload | null>(null);
  const rtdLastOkMsRef = useRef<number>(0);
  const rtdConsecFailsRef = useRef<number>(0);
  const rtdTickHistoryRef = useRef<RtdTickSample[]>([]);
  const lastOcrPollMsRef = useRef<number>(0);
  const tradeEntryRtdPayloadRef = useRef<RtdBridgePayload | null>(null);
  const desktopDisplaysRef = useRef<DesktopDisplaySource[]>([]);
  const sessionUnoccludedAtMsRef = useRef<number>(0);
  // Desktop Capture-Only Lossless Bundle Engine + Idle Precision Queue + Idle-Only Whisper Queue
  const [bundleModeActive, setBundleModeActive] = useState(false);
  const [bundleEngineError, setBundleEngineError] = useState<string | null>(null);
  const [nativeVideoStatus, setNativeVideoStatus] = useState<NativeVideoStatusPayload | null>(null);
  const nativeVideoStatusRef = useRef<NativeVideoStatusPayload | null>(null);
  nativeVideoStatusRef.current = nativeVideoStatus;
  const nativeVideoPinKeyRef = useRef<string | null>(null);
  const [liveVoicePhase, setLiveVoicePhase] = useState<LiveVoicePhase>('idle');
  const recentLiveVoiceLinesRef = useRef<Array<{ text: string; tsMs: number }>>([]);
  const vadActiveRecRef = useRef<{ recorder: MediaRecorder; chunks: Blob[] } | null>(null);
  const vadInFlightRef = useRef<number>(0);
  const [bundleDiag, setBundleDiag] = useState<{
    connectorVersion?: string;
    phase?: string;
    lastError?: string | null;
    lastBuyPx?: number;
    lastRedPx?: number;
    lastBrightPx?: number;
  } | null>(null);
  const [pendingBundlesCount, setPendingBundlesCount] = useState(0);
  const [processingBundleNow, setProcessingBundleNow] = useState(false);
  const [pendingAudioCount, setPendingAudioCount] = useState(0);
  const bundleModeActiveRef = useRef(false);
  const lastOcrCycleMsRef = useRef(0);
  const bundleInPositionRef = useRef(false);
  const bundleActiveIdRef = useRef<number | null>(null);
  const bundleLastClosedMsRef = useRef<number>(0);
  const bundleDrainingRef = useRef(false);
  const bundleRecordingsMapRef = useRef<
    Map<
      number,
      {
        tracks: RecordedSlotTrack[];
        screenCount: number;
        audioBlob: Blob | null;
        preEntryBlob?: Blob | null;
        nativeVideoPinKey?: string | null;
      }
    >
  >(new Map());
  const bundleCreatedOpMapRef = useRef<Map<number, Operation>>(new Map());
  const bundleTranscriptMapRef = useRef<Map<number, TranscriptLine[]>>(new Map());
  const preEntryVoiceBufferRef = useRef<Array<{ line: TranscriptLine; tsMs: number }>>([]);
  const pendingBundlePostTradeRef = useRef<{
    bundleId: number;
    fallbackTimer: number | null;
  } | null>(null);
  const idleWhisperQueueRef = useRef<
    Array<{
      op: Operation;
      audioBlob: Blob | null;
      preEntryBlob?: Blob | null;
      transcript: TranscriptLine[];
      ficha: Operation['ficha'];
      skipCooldown?: boolean;
    }>
  >([]);
  const idleWhisperRunningRef = useRef(false);
  bundleModeActiveRef.current = bundleModeActive;
  rtdEnabledRef.current = rtdEnabled;
  bridgeReachableRef.current = bridgeReachable;
  hfTurboEnabledRef.current = hfTurboEnabled;
  hfActualHzRef.current = hfActualHz;
  selectedMicIdRef.current = selectedMicId;
  desktopDisplaysRef.current = desktopDisplays;

  screensRef.current = screens;
  sensorSlotsRef.current = sensorSlots;
  trackedRef.current = tracked;
  sessionActiveRef.current = sessionActive;
  aiEnabledRef.current = aiEnabled;
  ocrAssetRef.current = ocrAsset;
  voiceEnabledRef.current = voiceEnabled;
  micMutedRef.current = micMuted;
  workspaceRef.current = workspace;
  modeRef.current = mode;
  activeOpKeyRef.current = activeOpKey;

  // Keep "Registro Ao Vivo (Voz & Notas)" always pinned to the latest event at the bottom
  useEffect(() => {
    const el = feedScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [feed, aoVivoStage]);

  useEffect(() => {
    setMode(workspace.default_mode || 'GESTAO');
    setActiveOpKey(Object.keys(workspace.operacionais ?? {})[0] ?? '');
    setOcrAsset(workspace.ativos?.[0]?.ticker || 'WDO');
    qtdBaselineRef.current = null;
    setHasBaseline(false);
    flatRdHistRef.current = [];
    lastClosedTradeMsRef.current = null;
    priorFeeCtRef.current = null;
    preEntryBufRef.current = [];
    tradeKeyframesRef.current = [];
    savedMepPtsRef.current = null;
    savedMenPtsRef.current = null;
    savedMepMsRef.current = 0;
    savedMenMsRef.current = 0;
    setLiveKeyframeCount(0);
  }, [workspace.id]);

  useEffect(() => {
    if (!sessionActive || !sessionStartMs) return;
    const id = window.setInterval(() => {
      const now = Date.now();
      setElapsedSec(Math.floor((now - sessionStartMs) / 1000));
      setTracked((prev) =>
        prev.inPosition && prev.startedMs != null
          ? { ...prev, elapsedSec: Math.max(0, Math.floor((now - prev.startedMs) / 1000)) }
          : prev
      );
    }, 1000);
    return () => window.clearInterval(id);
  }, [sessionActive, sessionStartMs]);

  useEffect(() => {
    autoAiFichaRef.current = autoAiFicha;
  }, [autoAiFicha]);

  // Optional Profit Pro RTD Local Bridge polling (zero external cost, graceful fallback to OCR when off/offline)
  useEffect(() => {
    try {
      window.localStorage.setItem('dv_rtd_bridge_enabled', rtdEnabled ? '1' : '0');
    } catch {
      // ignore storage errors
    }
    if (!rtdEnabled) {
      setRtdStatus('off');
      setBridgeReachable(false);
      setRtdActiveSymbol(null);
      setRtdLastPrice(null);
      rtdLatestPayloadRef.current = null;
      rtdLastOkMsRef.current = 0;
      return;
    }

    let cancelled = false;
    let timerId: number | null = null;
    setRtdStatus('connecting');

    const pollRtd = async () => {
      if (cancelled) return;
      const ctrl = new AbortController();
      const abortId = window.setTimeout(() => ctrl.abort(), 1200);
      try {
        const activeRtdAsset = (ocrAssetRef.current || workspaceRef.current.ativos?.[0]?.ticker || 'WDO').trim();
        const armParam = sessionActiveRef.current ? '1' : '0';
        const rtdUrl = `${DEFAULT_RTD_BRIDGE_URL}?asset=${encodeURIComponent(activeRtdAsset)}&arm=${armParam}`;
        const resp = await fetch(rtdUrl, {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        window.clearTimeout(abortId);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        // Even if Profit Pro RTD isn't streaming yet (e.g. Profit One), the local Connector HTTP server IS alive!
        rtdConsecFailsRef.current = 0;
        setBridgeReachable(true);
        const json = await resp.json();
        const parsed = parseRtdBridgePayload(json);
        if (parsed && parsed.ok) {
          rtdLatestPayloadRef.current = parsed;
          const nowTs = Date.now();
          rtdLastOkMsRef.current = nowTs;
          if (parsed.exportWatchDir) setRtdWatchDir(parsed.exportWatchDir);
          const wsNow = workspaceRef.current;
          const preferReplay =
            /replay|sim/i.test(wsNow.name || '') || modeRef.current === 'TREINO';
          const sel = selectRtdQuoteForAsset(parsed, ocrAssetRef.current, preferReplay);
          if (sel?.quote.ult != null) {
            const prevHist = rtdTickHistoryRef.current;
            const lastTs = prevHist.length > 0 ? prevHist[prevHist.length - 1].tsMs : 0;
            let nextHist = prevHist;
            if (sel.quote.recentTicks && sel.quote.recentTicks.length > 0) {
              for (const tk of sel.quote.recentTicks) {
                if (tk.tsMs > lastTs) {
                  nextHist = pushRtdTick(nextHist, tk.ult, tk.tsMs, 4000);
                }
              }
            }
            nextHist = pushRtdTick(nextHist, sel.quote.ult, nowTs, 4000);
            rtdTickHistoryRef.current = nextHist;
          }
          setRtdStatus((prev) => (prev === 'connected' ? prev : 'connected'));
          const nextSym = sel?.key ?? null;
          setRtdActiveSymbol((prev) => (prev === nextSym ? prev : nextSym));
          const nextUlt = sel?.quote.ult ?? null;
          setRtdLastPrice((prev) => (prev === nextUlt ? prev : nextUlt));
        } else {
          setRtdStatus((prev) => (prev === 'offline' ? prev : 'offline'));
        }
      } catch {
        window.clearTimeout(abortId);
        if (!cancelled) {
          rtdConsecFailsRef.current += 1;
          if (shouldMarkBridgeUnreachable(rtdConsecFailsRef.current, 3)) {
            setBridgeReachable(false);
            setRtdStatus((prev) => (prev === 'offline' ? prev : 'offline'));
          }
          if (Date.now() - rtdLastOkMsRef.current > 3500) {
            setRtdActiveSymbol((prev) => (prev === null ? prev : null));
            setRtdLastPrice((prev) => (prev === null ? prev : null));
          }
        }
      }
      if (!cancelled) {
        const delayMs = sessionActiveRef.current ? 400 : 1200;
        timerId = window.setTimeout(() => void pollRtd(), delayMs);
      }
    };

    void pollRtd();
    return () => {
      cancelled = true;
      if (timerId != null) window.clearTimeout(timerId);
    };
  }, [rtdEnabled]);

  // Poll Native Windows Video GOP Ring status (127.0.0.1:8765/video/status) + surface Electron connector diagnostics
  useEffect(() => {
    if (!desktopMode) {
      setNativeVideoStatus(null);
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;
    const pollNativeVideo = async () => {
      if (cancelled) return;
      if (!bridgeReachable) {
        setNativeVideoStatus(null);
        const dApi = getDesktopApi();
        if (dApi?.getConnectorStatus) {
          try {
            const st = await dApi.getConnectorStatus();
            if (!cancelled) {
              if (st?.error) {
                setBundleEngineError(st.error);
              } else if (!st?.running) {
                setBundleEngineError('Conector local parado (porta 8765 offline)');
              } else {
                setBundleEngineError('Aguardando conector responder na porta 8765...');
              }
            }
          } catch {
            // ignore
          }
        }
      } else {
        try {
          const resp = await fetch(DEFAULT_NATIVE_VIDEO_STATUS_URL, { method: 'GET', cache: 'no-store' });
          if (resp.ok && !cancelled) {
            const parsed = parseNativeVideoStatus(await resp.json());
            setNativeVideoStatus(parsed);
          } else if (!cancelled) {
            setNativeVideoStatus(null);
          }
        } catch {
          if (!cancelled) setNativeVideoStatus(null);
        }
      }
      if (!cancelled) {
        timerId = window.setTimeout(() => void pollNativeVideo(), bridgeReachable ? 2500 : 4000);
      }
    };
    void pollNativeVideo();
    return () => {
      cancelled = true;
      if (timerId != null) window.clearTimeout(timerId);
    };
  }, [desktopMode, bridgeReachable]);

  // Camada 3: Poll local Windows Connector for Auto-Sync Clipboard (Ctrl+A/Ctrl+C) + CSV folder + UIA status
  useEffect(() => {
    if (!rtdEnabled || !bridgeReachable) return;
    let cancelled = false;
    const checkAuditBridge = async () => {
      try {
        let data: ProfitAuditBridgePayload | null = null;
        const resp = await fetch(DEFAULT_PROFIT_AUDIT_URL, { method: 'GET', cache: 'no-store' });
        if (resp.ok) {
          data = (await resp.json()) as ProfitAuditBridgePayload;
        } else if (resp.status === 404) {
          // Graceful fallback for older Connector scripts without /profit-audit
          const legacyResp = await fetch(DEFAULT_PROFIT_EXPORTS_URL, { method: 'GET', cache: 'no-store' });
          if (legacyResp.ok) {
            data = (await legacyResp.json()) as ProfitExportWatcherPayload;
          }
        }
        if (!data || cancelled) return;
        if (data.watchDir) setRtdWatchDir(data.watchDir);

        const latest = data.latestFile;
        if (latest && latest.mtimeMs > lastSeenExportMtimeRef.current && latest.content.trim()) {
          if (lastSeenExportMtimeRef.current === 0 && Date.now() - latest.mtimeMs > 10 * 60 * 1000) {
            lastSeenExportMtimeRef.current = latest.mtimeMs;
          } else {
            setDetectedExportFile(latest);
          }
        }

        const clip = data.latestClipboard;
        if (
          clip &&
          clip.seq > lastSeenClipboardSeqRef.current &&
          clip.content.trim() &&
          onCommitExecutions
        ) {
          const isInitialStale =
            lastSeenClipboardSeqRef.current === 0 && Date.now() - clip.tsMs > 5 * 60 * 1000;
          lastSeenClipboardSeqRef.current = clip.seq;
          if (!isInitialStale) {
            try {
              const rows = parseProfitText(clip.content, workspaceRef.current);
              if (rows.length > 0) {
                const res = await onCommitExecutions(rows, {
                  onlyReconcile: true,
                  auditSource: 'PROFIT_CLIPBOARD_CSV',
                });
                if (res.casadas > 0) {
                  const replayNote = res.replayCasadas > 0 ? ` (${res.replayCasadas} Replay)` : '';
                  notify(
                    `Camada 3 (Clipboard Profit): ${res.casadas} operação(ões) carimbadas com MEP/MEN oficiais${replayNote}!`,
                    'ok'
                  );
                }
              }
            } catch {
              // Clipboard content did not parse cleanly as Profit operations; ignore silently
            }
          }
        }
      } catch {
        // Ignore transient local connector errors
      }
    };
    void checkAuditBridge();
    const id = window.setInterval(() => void checkAuditBridge(), 2500);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [rtdEnabled, bridgeReachable, onCommitExecutions, notify]);

  const hasActiveRecorder = useCallback(() => {
    for (const entry of multiRecordersRef.current.values()) {
      if (entry.recorder.state !== 'inactive') return true;
    }
    return false;
  }, []);

  const discardRecorderBank = useCallback((bank: PreRollBank | null) => {
    if (!bank) return;
    for (const entry of bank.recorders.values()) {
      if (entry.recorder.state !== 'inactive') {
        try {
          entry.recorder.onstop = null;
          entry.recorder.ondataavailable = null;
          entry.recorder.stop();
        } catch {
          // ignore
        }
      }
      entry.chunks = [];
      entry.cleanup();
    }
    bank.recorders.clear();
  }, []);

  const stopPreRollBanks = useCallback(() => {
    discardRecorderBank(preRollARef.current);
    preRollARef.current = null;
    discardRecorderBank(preRollBRef.current);
    preRollBRef.current = null;
    setPreRollReady(false);
  }, [discardRecorderBank]);

  const syncAllRecorderAudio = useCallback(() => {
    for (const entry of multiRecordersRef.current.values()) {
      entry.syncAudioTracks();
    }
    if (preRollARef.current) {
      for (const entry of preRollARef.current.recorders.values()) entry.syncAudioTracks();
    }
    if (preRollBRef.current) {
      for (const entry of preRollBRef.current.recorders.values()) entry.syncAudioTracks();
    }
  }, []);

  const stopRecorderCleanupOnly = useCallback(() => {
    stopPreRollBanks();
    for (const entry of multiRecordersRef.current.values()) {
      if (entry.recorder.state !== 'inactive') {
        try {
          entry.recorder.stop();
        } catch {
          // ignore
        }
      }
      entry.cleanup();
    }
    multiRecordersRef.current.clear();
    setRecordingNow(false);
  }, [stopPreRollBanks]);

  // Track browser/window minimization so background previews & VU meter pause cleanly
  useEffect(() => {
    const onVis = () => setDocHidden(document.hidden);
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  // Enumerate connected Windows audio input devices (microphones) and listen for plug/unplug
  const refreshMicDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const inputs: AudioInputOption[] = all
        .filter((d) => d.kind === 'audioinput')
        .map((d, idx) => ({
          deviceId: d.deviceId,
          label: formatMicDeviceLabel(d.label, idx),
        }));
      setMicDevices(inputs);
      setSelectedMicId((prev) => {
        const resolved = pickPreferredMicDeviceId(inputs, prev);
        if (resolved !== prev) {
          try {
            window.localStorage.setItem('dv_selected_mic_id', resolved);
          } catch {
            // ignore
          }
        }
        return resolved;
      });
    } catch {
      // ignore enumeration errors
    }
  }, []);

  useEffect(() => {
    void refreshMicDevices();
    const md = navigator.mediaDevices;
    if (!md?.addEventListener) return;
    const onChange = () => void refreshMicDevices();
    md.addEventListener('devicechange', onChange);
    return () => md.removeEventListener('devicechange', onChange);
  }, [refreshMicDevices]);

  const pushFeedRef = useRef<((role: TranscriptLine['role'], text: string) => TranscriptLine) | null>(null);
  const handlePostTradeTraderReplyRef = useRef<((line: TranscriptLine) => void) | null>(null);
  const ensureMicStreamRef = useRef<(() => Promise<boolean>) | null>(null);

  // Lightweight VU volume meter (DOM refs directly -> 0 re-renders) + continuous 1.5s-pause VAD
  // voice chunker for near-real-time (~2s) B3 cloud transcription decoupled from video recording!
  useEffect(() => {
    const paintMicBar = (pct: number, active: boolean) => {
      const widthStr = active ? `${Math.max(4, pct)}%` : '0%';
      const isHot = pct > 65;
      for (const el of [micBarSetupRef.current, micBarCockpitRef.current]) {
        if (!el) continue;
        el.style.width = widthStr;
        el.classList.toggle('bg-amber-500', isHot);
        el.classList.toggle('bg-emerald-500', !isHot);
      }
      if (micPctTextRef.current) {
        micPctTextRef.current.textContent = active ? `${pct}%` : 'OFF';
      }
    };

    const vadEligible = Boolean(
      sessionActive &&
        micStreamActive &&
        !micMuted &&
        micStreamRef.current &&
        (desktopMode || speechUnsupportedRef.current || tracked.inPosition)
    );

    if (!micStreamActive || micMuted || !micStreamRef.current || (previewHidden && !vadEligible)) {
      paintMicBar(0, false);
      setLiveVoicePhase('idle');
      return;
    }
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    let closed = false;
    let ctx: AudioContext | null = null;
    let timerId: number | null = null;
    let vadState = createInitialVoiceVadState();

    const startVadChunkRecorder = () => {
      if (vadActiveRecRef.current || localDictateRecorderRef.current || !micStreamRef.current) return;
      const tracks = micStreamRef.current.getAudioTracks().filter((t) => t.readyState === 'live');
      if (tracks.length === 0 || typeof MediaRecorder === 'undefined') return;
      try {
        const audioStream = new MediaStream(tracks);
        const preferredMimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
        const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
        const recorder = new MediaRecorder(
          audioStream,
          mimeType ? { mimeType, audioBitsPerSecond: 48_000 } : { audioBitsPerSecond: 48_000 }
        );
        const chunks: Blob[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.start(500);
        vadActiveRecRef.current = { recorder, chunks };
      } catch {
        vadActiveRecRef.current = null;
      }
    };

    const stopVadChunkRecorder = async (shouldTranscribe: boolean) => {
      const entry = vadActiveRecRef.current;
      vadActiveRecRef.current = null;
      if (!entry) return;
      const { recorder, chunks } = entry;
      if (recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const safety = window.setTimeout(resolve, 900);
          recorder.onstop = () => {
            window.clearTimeout(safety);
            resolve();
          };
          try {
            recorder.stop();
          } catch {
            window.clearTimeout(safety);
            resolve();
          }
        });
      }
      if (!shouldTranscribe || closed || chunks.length === 0) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size < 450) return;

      vadInFlightRef.current += 1;
      setLiveVoicePhase('transcribing');
      try {
        const authHeaders = await getFirebaseAuthHeaders();
        const idToken = authHeaders.Authorization?.replace(/^Bearer\s+/i, '') || null;
        const { text } = await transcribeAudioBlobWithFallback(blob, { idToken });
        const cleaned = (text || '').trim();
        const nowTs = Date.now();
        if (!closed && cleaned && !isDuplicateLiveVoiceLine(cleaned, recentLiveVoiceLinesRef.current, nowTs)) {
          recentLiveVoiceLinesRef.current = [
            ...recentLiveVoiceLinesRef.current.slice(-14),
            { text: cleaned, tsMs: nowTs },
          ];
          const line = pushFeedRef.current?.('trader', cleaned);
          if (line) {
            setOpenTrade((prev) => (prev ? { ...prev, transcript: [...prev.transcript, line] } : prev));
            const activeBId = bundleActiveIdRef.current;
            const pendingBId = pendingBundlePostTradeRef.current?.bundleId ?? null;
            if (trackedRef.current.inPosition || activeBId != null) {
              trackedRef.current = {
                ...trackedRef.current,
                transcript: [...trackedRef.current.transcript, line].slice(-100),
              };
              if (activeBId != null) {
                const prevList = bundleTranscriptMapRef.current.get(activeBId) ?? [];
                bundleTranscriptMapRef.current.set(activeBId, [...prevList, line].slice(-100));
              }
            } else if (pendingBId != null) {
              const prevList = bundleTranscriptMapRef.current.get(pendingBId) ?? [];
              bundleTranscriptMapRef.current.set(pendingBId, [...prevList, line].slice(-100));
              const alreadyOp = bundleCreatedOpMapRef.current.get(pendingBId);
              if (alreadyOp && onUpdateOperation) {
                const mergedLines = [...(alreadyOp.live_transcript ?? []), line].slice(-100);
                const updatedOp: Operation = { ...alreadyOp, protocolo_verbal: true, live_transcript: mergedLines };
                bundleCreatedOpMapRef.current.set(pendingBId, updatedOp);
                void onUpdateOperation(alreadyOp.id, {
                  protocolo_verbal: true,
                  live_transcript: mergedLines,
                });
              }
            } else if (pendingPostTradeRef.current) {
              handlePostTradeTraderReplyRef.current?.(line);
            } else {
              // Keep rolling 25s pre-entry spoken reasoning buffer to attach to the next trade
              const cutoff = nowTs - 25_000;
              preEntryVoiceBufferRef.current = [
                ...preEntryVoiceBufferRef.current.filter((item) => item.tsMs >= cutoff),
                { line, tsMs: nowTs },
              ].slice(-20);
            }
          }
        }
      } catch {
        // Non-fatal transient transcription failure; post-trade fallback still covers it
      } finally {
        vadInFlightRef.current = Math.max(0, vadInFlightRef.current - 1);
        if (!closed && vadInFlightRef.current === 0) {
          setLiveVoicePhase(vadState.speaking ? 'listening' : 'idle');
        }
      }
    };

    try {
      ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(micStreamRef.current);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.65;
      source.connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      timerId = window.setInterval(() => {
        if (closed) return;
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / data.length);
        if (!previewHidden) {
          const pct = Math.min(100, Math.round(rms * 320));
          paintMicBar(pct, true);
        }
        if (vadEligible && !localDictateRecorderRef.current) {
          const step = stepVoiceVad(vadState, rms, Date.now());
          vadState = step.next;
          if (step.action === 'speech_started') {
            startVadChunkRecorder();
            if (vadInFlightRef.current === 0) setLiveVoicePhase('listening');
          } else if (step.action === 'flush_clip') {
            void stopVadChunkRecorder(true);
          } else if (step.action === 'discard_clip') {
            void stopVadChunkRecorder(false);
            if (vadInFlightRef.current === 0) setLiveVoicePhase('idle');
          }
        }
      }, 100);
    } catch {
      paintMicBar(0, false);
    }
    return () => {
      closed = true;
      if (timerId != null) window.clearInterval(timerId);
      void stopVadChunkRecorder(false);
      if (ctx) void ctx.close().catch(() => {});
      paintMicBar(0, false);
      setLiveVoicePhase('idle');
    };
  }, [
    desktopMode,
    micMuted,
    micStreamActive,
    micStreamVersion,
    onUpdateOperation,
    previewHidden,
    sessionActive,
    tracked.inPosition,
  ]);

  // Helper to create a lightweight 24 kbps audio-only MediaRecorder on the active mic stream
  const createAudioOnlyRecorder = useCallback((stream: MediaStream): { recorder: MediaRecorder; chunks: Blob[] } | null => {
    const audioTracks = stream.getAudioTracks().filter((t) => t.readyState === 'live');
    if (audioTracks.length === 0 || typeof MediaRecorder === 'undefined') return null;
    try {
      const audioStream = new MediaStream(audioTracks);
      const preferredMimes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
      const mimeType = preferredMimes.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      const recorder = new MediaRecorder(
        audioStream,
        mimeType ? { mimeType, audioBitsPerSecond: 48_000 } : { audioBitsPerSecond: 48_000 }
      );
      const chunks: Blob[] = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.start(1000);
      return { recorder, chunks };
    } catch {
      return null;
    }
  }, []);

  const stopAudioOnlyRecorder = useCallback(
    async (entry: { recorder: MediaRecorder; chunks: Blob[] } | null): Promise<Blob | null> => {
      if (!entry) return null;
      const { recorder, chunks } = entry;
      if (recorder.state !== 'inactive') {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 1200);
          recorder.onstop = () => {
            window.clearTimeout(timer);
            resolve();
          };
          try {
            recorder.stop();
          } catch {
            window.clearTimeout(timer);
            resolve();
          }
        });
      }
      if (chunks.length === 0) return null;
      return new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
    },
    []
  );

  const startLocalTradeVoiceCapture = useCallback(() => {
    // Keep mic open and record continuous audio throughout every trade (Desktop AND Web)
    // so everything the trader says feeds live_transcript, ficha técnica and all reports!
    if (localVoiceRecorderRef.current) return;
    if (micMutedRef.current) return;
    if (!micStreamRef.current) {
      // Auto-open microphone on trade entry when not manually muted
      void ensureMicStreamRef.current?.().then((ok) => {
        if (ok && micStreamRef.current && !micMutedRef.current && !localVoiceRecorderRef.current) {
          localVoiceRecorderRef.current = createAudioOnlyRecorder(micStreamRef.current);
        }
      });
      return;
    }
    // Snapshot the latest 15s circular pre-roll voice blob (if valid) so reasoning spoken while
    // placing orders in the book is automatically attached to the trade!
    const livePre = voicePreRollRecRef.current;
    if (livePre) {
      voicePreRollRecRef.current = null;
      if (livePre.chunks.length > 0) {
        const snap = new Blob(livePre.chunks, { type: livePre.recorder.mimeType || 'audio/webm' });
        pendingPreEntryAudioRef.current = snap.size >= 400 ? snap : lastVoicePreRollBlobRef.current;
      } else {
        pendingPreEntryAudioRef.current = lastVoicePreRollBlobRef.current;
      }
      try {
        if (livePre.recorder.state !== 'inactive') livePre.recorder.stop();
      } catch {
        // ignore
      }
    } else if (lastVoicePreRollBlobRef.current) {
      pendingPreEntryAudioRef.current = lastVoicePreRollBlobRef.current;
    }
    lastVoicePreRollBlobRef.current = null;
    localVoiceRecorderRef.current = createAudioOnlyRecorder(micStreamRef.current);
  }, [createAudioOnlyRecorder]);

  // Rolling 15s circular voice pre-roll (single tiny 48 kbps audio-only MediaRecorder rotated every 15s).
  // Runs ONLY while session is active, mic is live & unmuted, and flat (0% video/GPU overhead).
  useEffect(() => {
    if (!sessionActive || !micStreamActive || micMuted || (!desktopMode && !speechUnsupportedRef.current)) {
      if (voicePreRollRecRef.current) {
        try {
          if (voicePreRollRecRef.current.recorder.state !== 'inactive') {
            voicePreRollRecRef.current.recorder.stop();
          }
        } catch {
          // ignore
        }
        voicePreRollRecRef.current = null;
      }
      lastVoicePreRollBlobRef.current = null;
      return;
    }

    let cancelled = false;
    const rotate = () => {
      if (cancelled || !micStreamRef.current || micMutedRef.current) return;
      if (localVoiceRecorderRef.current || localDictateRecorderRef.current) return;
      const prev = voicePreRollRecRef.current;
      voicePreRollRecRef.current = null;
      if (prev) {
        void stopAudioOnlyRecorder(prev).then((blob) => {
          if (!cancelled && blob && blob.size >= 400) {
            lastVoicePreRollBlobRef.current = blob;
          }
        });
      }
      voicePreRollRecRef.current = createAudioOnlyRecorder(micStreamRef.current);
    };

    rotate();
    const timerId = window.setInterval(rotate, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(timerId);
      if (voicePreRollRecRef.current) {
        try {
          if (voicePreRollRecRef.current.recorder.state !== 'inactive') {
            voicePreRollRecRef.current.recorder.stop();
          }
        } catch {
          // ignore
        }
        voicePreRollRecRef.current = null;
      }
    };
  }, [createAudioOnlyRecorder, desktopMode, micMuted, micStreamActive, sessionActive, stopAudioOnlyRecorder]);

  const stopMicStream = useCallback(() => {
    manualMicWantRef.current = false;
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore
      }
      recognitionRef.current = null;
    }
    if (localVoiceRecorderRef.current) {
      try {
        if (localVoiceRecorderRef.current.recorder.state !== 'inactive') {
          localVoiceRecorderRef.current.recorder.stop();
        }
      } catch {
        // ignore
      }
      localVoiceRecorderRef.current = null;
    }
    if (localDictateRecorderRef.current) {
      try {
        if (localDictateRecorderRef.current.recorder.state !== 'inactive') {
          localDictateRecorderRef.current.recorder.stop();
        }
      } catch {
        // ignore
      }
      localDictateRecorderRef.current = null;
      setLocalDictating(false);
    }
    if (voicePreRollRecRef.current) {
      try {
        if (voicePreRollRecRef.current.recorder.state !== 'inactive') {
          voicePreRollRecRef.current.recorder.stop();
        }
      } catch {
        // ignore
      }
      voicePreRollRecRef.current = null;
    }
    lastVoicePreRollBlobRef.current = null;
    pendingPreEntryAudioRef.current = null;
    setMicListening(false);
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    setMicStreamActive(false);
    setMicMuted(false);
    for (const el of [micBarSetupRef.current, micBarCockpitRef.current]) {
      if (el) el.style.width = '0%';
    }
    if (micPctTextRef.current) micPctTextRef.current.textContent = 'OFF';
  }, []);

  const stopAllScreens = useCallback(() => {
    stopRecorderCleanupOnly();
    screensRef.current.forEach((sc) => {
      sc.stream.getTracks().forEach((t) => t.stop());
    });
    screensRef.current = [];
    setScreens([]);
  }, [stopRecorderCleanupOnly]);

  useEffect(() => {
    return () => {
      if (previewRec?.url) {
        URL.revokeObjectURL(previewRec.url);
      }
    };
  }, [previewRec]);

  useEffect(() => {
    return () => {
      if (pendingLotSpeechRef.current?.timer != null) {
        window.clearTimeout(pendingLotSpeechRef.current.timer);
        pendingLotSpeechRef.current = null;
      }
      if (pendingPostTradeRef.current) {
        if (pendingPostTradeRef.current.finalizeTimer != null) {
          window.clearTimeout(pendingPostTradeRef.current.finalizeTimer);
        }
        if (pendingPostTradeRef.current.fallbackTimer != null) {
          window.clearTimeout(pendingPostTradeRef.current.fallbackTimer);
        }
        pendingPostTradeRef.current = null;
      }
      stopAllScreens();
      stopMicStream();
      stopSpeaking();
      disposeLocalSpeechWorker();
      if (ocrWorkerRef.current) {
        void ocrWorkerRef.current.terminate();
        ocrWorkerRef.current = null;
      }
    };
  }, [stopAllScreens, stopMicStream]);

  const nowTime = () => {
    const d = new Date();
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  };
  const nowIso = () => {
    const d = new Date(Date.now() - new Date().getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 19);
  };

  const pushFeed = useCallback((role: TranscriptLine['role'], text: string) => {
    const entry: TranscriptLine = { time: nowTime(), role, text };
    setFeed((prev) => [...prev.slice(-90), entry]);
    if (role === 'ia' && voiceEnabledRef.current) {
      speakPtBr(text, { interrupt: true });
    }
    return entry;
  }, []);
  pushFeedRef.current = pushFeed;

  const registerVideoRef = useCallback((id: string, el: HTMLVideoElement | null) => {
    if (el) {
      videoRefs.current.set(id, el);
    } else {
      videoRefs.current.delete(id);
    }
  }, []);

  const removeScreen = useCallback(
    (id: string) => {
      setScreens((prev) => {
        const target = prev.find((s) => s.id === id);
        if (target) {
          target.stream.getTracks().forEach((t) => t.stop());
        }
        return prev.filter((s) => s.id !== id);
      });
    },
    []
  );

  const createSlotRecorderEntry = useCallback(
    (screen: CapturedScreen, isPrimary: boolean): ActiveSlotRecorder | null => {
      try {
        const slotCfg = sensorSlotsRef.current.find((sl) => sl.slot === screen.slot);
        const slotLabel = slotCfg ? `T${screen.slot} ${slotCfg.name}` : screen.label;
        const profile = computeScreenRecordingProfile(screen.slot, slotLabel, isPrimary);
        const created = createSingleScreenRecordingStream(
          () => videoRefs.current.get(screen.id) ?? null,
          screen.stream,
          slotCfg?.rois ?? [],
          profile,
          profile.withAudio
            ? () => [
                ...(micStreamRef.current ? micStreamRef.current.getAudioTracks() : []),
                ...screensRef.current.flatMap((s) => s.stream.getAudioTracks()),
              ]
            : undefined,
          { preferDirectOnDesktop: desktopMode }
        );
        const mimeType = pickSupportedVideoMime(profile.withAudio);
        const rec = new MediaRecorder(created.stream, {
          mimeType,
          videoBitsPerSecond: profile.videoBitsPerSecond,
        });
        const entry: ActiveSlotRecorder = {
          slot: screen.slot,
          slotLabel,
          isPrimary,
          resolution: created.resolution,
          fps: profile.fps,
          recorder: rec,
          chunks: [],
          cleanup: created.cleanup,
          syncAudioTracks: created.syncAudioTracks,
        };
        rec.ondataavailable = (evt) => {
          if (evt.data && evt.data.size > 0) entry.chunks.push(evt.data);
        };
        rec.start(1000);
        return entry;
      } catch {
        return null;
      }
    },
    [desktopMode]
  );

  const startSlotRecorder = useCallback(
    (screen: CapturedScreen, isPrimary: boolean): boolean => {
      if (multiRecordersRef.current.has(screen.slot)) return true;
      const entry = createSlotRecorderEntry(screen, isPrimary);
      if (!entry) return false;
      multiRecordersRef.current.set(screen.slot, entry);
      return true;
    },
    [createSlotRecorderEntry]
  );

  const startAutoRecorder = useCallback((): { started: boolean; preRollSec: number } => {
    // Zero-Video Electron path: when the native Windows D3D11/MediaFoundation GOP ring engine
    // is running, pin the trade in 0ms with ZERO Chromium MediaRecorder overhead!
    if (shouldUseNativeExternalRecorder({ desktopMode, nativeVideoStatus: nativeVideoStatusRef.current })) {
      const pinKey = `pin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      nativeVideoPinKeyRef.current = pinKey;
      const preRollSec = Math.round(nativeVideoStatusRef.current?.ringBufferedSec ?? 30);
      setRecordingNow(true);
      void fetch(DEFAULT_NATIVE_VIDEO_PIN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tradeKey: pinKey,
          workspaceId: workspaceRef.current.id,
          entryMs: Date.now(),
        }),
      }).catch(() => {});
      return { started: true, preRollSec };
    }

    const activeScreens = screensRef.current
      .filter((s) => s.stream.getVideoTracks().some((t) => t.readyState === 'live'))
      .sort((a, b) => a.slot - b.slot);
    if (activeScreens.length === 0) return { started: false, preRollSec: 0 };

    const primarySlot = pickPrimaryRecordingSlot(
      sensorSlotsRef.current,
      activeScreens.map((s) => s.slot)
    );
    const targetScreens = selectRecordingScreens(activeScreens, primarySlot, lightRecordModeRef.current);

    const alreadyActive = hasActiveRecorder();
    if (alreadyActive) {
      peakRecordedScreensRef.current = Math.max(peakRecordedScreensRef.current, targetScreens.length);
      for (const s of targetScreens) {
        if (!multiRecordersRef.current.has(s.slot)) {
          startSlotRecorder(s, s.slot === primarySlot);
        }
      }
      return { started: true, preRollSec: 0 };
    }

    // Promote the best 20s pre-roll bank seamlessly (0ms gap at trade entry!) and immediately
    // discard the standby bank so active-trade CPU stays strictly 1x.
    const now = Date.now();
    const aAge = preRollARef.current ? now - preRollARef.current.startedMs : null;
    const bAge = preRollBRef.current ? now - preRollBRef.current.startedMs : null;
    const chosenKey = pickPreRollBank(aAge, bAge, PRE_ROLL_TARGET_MS);
    if (chosenKey) {
      const chosenBank = chosenKey === 'A' ? preRollARef.current : preRollBRef.current;
      const otherBank = chosenKey === 'A' ? preRollBRef.current : preRollARef.current;
      preRollARef.current = null;
      preRollBRef.current = null;
      setPreRollReady(false);
      discardRecorderBank(otherBank);
      if (chosenBank && chosenBank.recorders.size > 0) {
        const preRollSec = Math.max(0, Math.round((now - chosenBank.startedMs) / 1000));
        multiRecordersRef.current = chosenBank.recorders;
        for (const s of targetScreens) {
          if (!multiRecordersRef.current.has(s.slot)) {
            startSlotRecorder(s, s.slot === primarySlot);
          }
        }
        peakRecordedScreensRef.current = Math.max(peakRecordedScreensRef.current, multiRecordersRef.current.size);
        setRecordingNow(true);
        startLocalTradeVoiceCapture();
        return { started: true, preRollSec };
      }
    }

    let startedCount = 0;
    for (const s of targetScreens) {
      if (startSlotRecorder(s, s.slot === primarySlot)) {
        startedCount += 1;
      }
    }
    if (startedCount === 0) return { started: false, preRollSec: 0 };
    peakRecordedScreensRef.current = Math.max(peakRecordedScreensRef.current, startedCount);
    setRecordingNow(true);
    startLocalTradeVoiceCapture();
    return { started: true, preRollSec: 0 };
  }, [desktopMode, discardRecorderBank, hasActiveRecorder, startLocalTradeVoiceCapture, startSlotRecorder]);

  const stopAutoRecorderAndGetBlobs = useCallback(async (): Promise<{
    tracks: RecordedSlotTrack[];
    screenCount: number;
  }> => {
    const entries = Array.from(multiRecordersRef.current.values()).sort((a, b) => a.slot - b.slot);
    multiRecordersRef.current.clear();
    const screenCount = Math.max(1, peakRecordedScreensRef.current || entries.length || screensRef.current.length || 1);
    peakRecordedScreensRef.current = 0;

    if (entries.length === 0) {
      setRecordingNow(false);
      return { tracks: [], screenCount };
    }

    const results = await Promise.all(
      entries.map(
        (entry) =>
          new Promise<RecordedSlotTrack | null>((resolve) => {
            let settled = false;
            let safetyTimer: number | null = null;
            const finish = () => {
              if (settled) return;
              settled = true;
              if (safetyTimer != null) window.clearTimeout(safetyTimer);
              const mime = entry.recorder.mimeType || 'video/webm';
              const blob = entry.chunks.length > 0 ? new Blob(entry.chunks, { type: mime }) : null;
              entry.chunks = [];
              entry.cleanup();
              if (!blob || blob.size === 0) {
                resolve(null);
                return;
              }
              resolve({
                slot: entry.slot,
                slotLabel: entry.slotLabel,
                isPrimary: entry.isPrimary,
                resolution: entry.resolution,
                fps: entry.fps,
                blob,
              });
            };
            if (entry.recorder.state === 'inactive') {
              finish();
              return;
            }
            safetyTimer = window.setTimeout(finish, 3000);
            entry.recorder.onstop = finish;
            try {
              // Flush any buffered frames immediately (essential for fast <2s scalps/replays)
              if (entry.recorder.state === 'recording') {
                try {
                  entry.recorder.requestData();
                } catch {
                  // ignore if not supported
                }
              }
              entry.recorder.stop();
            } catch {
              finish();
            }
          })
      )
    );
    setRecordingNow(false);
    const tracks = results.filter((t): t is RecordedSlotTrack => Boolean(t));
    return { tracks, screenCount: Math.max(tracks.length, screenCount) };
  }, []);

  const handleChooseSaveFolder = useCallback(async () => {
    const dir = await pickSaveDirectory();
    if (!dir) return;
    saveDirRef.current = dir;
    setSaveFolderName(dir.name);
    notify(`Pasta "${dir.name}" conectada! Os replays também serão salvos lá em .webm.`, 'ok');
  }, [notify]);

  const queueReplayUpload = useCallback(
    (created: Operation | null, tracks: RecordedSlotTrack[], screenCount = 1) => {
      const valid = tracks.filter((t) => t.blob && t.blob.size > 0);
      if (valid.length === 0) return;
      const baseFileName = created ? buildReplayFileName(created) : buildSessionReplayFileName(screenCount);
      const namedTracks = valid.map((t) => ({
        ...t,
        fileName: buildSlotReplayFileName(baseFileName, t.slot),
      }));
      const primary = namedTracks.find((t) => t.isPrimary) ?? namedTracks[0];
      const totalBytes = namedTracks.reduce((acc, t) => acc + t.blob.size, 0);
      const count = namedTracks.length;
      const item: LocalRecording = {
        id: makeSafeId('rec'),
        opId: created?.id ?? null,
        fileName: baseFileName,
        blob: primary.blob,
        tracks: namedTracks,
        sizeMb: (totalBytes / (1024 * 1024)).toFixed(1),
        screenCount: count,
      };
      setRecordings((prev) => [item, ...prev.slice(0, 9)]);

      if (created?.id) {
        void saveTradeVideos(
          created.id,
          namedTracks.map((t) => ({
            slot: t.slot,
            slotLabel: t.slotLabel,
            isPrimary: t.isPrimary,
            fileName: t.fileName,
            blob: t.blob,
            resolution: t.resolution,
            fps: t.fps,
          }))
        );
      }
      const desktopApi = getDesktopApi();
      if (desktopApi) {
        const wsId = workspaceRef.current.id;
        void Promise.all(
          namedTracks.map(async (t) => {
            const buf = new Uint8Array(await t.blob.arrayBuffer());
            const res = await desktopApi.saveReplayFile({
              workspaceId: wsId,
              opId: created?.id ?? null,
              slot: t.slot,
              slotLabel: t.slotLabel,
              isPrimary: t.isPrimary,
              fileName: t.fileName,
              bytes: buf,
              resolution: t.resolution,
              fps: t.fps,
            });
            return res.ok;
          })
        ).then((oks) => {
          const saved = oks.filter(Boolean).length;
          if (saved > 0) {
            pushFeed('sistema', `${saved} replay(s) HD salvos automaticamente na pasta local do Windows.`);
          }
        });
      } else if (saveDirRef.current) {
        const dir = saveDirRef.current;
        const dirName = dir.name;
        void Promise.all(namedTracks.map((t) => writeVideoToDirectory(dir, t.fileName, t.blob))).then((oks) => {
          const saved = oks.filter(Boolean).length;
          if (saved > 0) {
            pushFeed('sistema', `${saved} vídeo(s) HD salvo(s) na pasta "${dirName}".`);
          }
        });
      }

      pushFeed(
        'sistema',
        created?.id
          ? `Replay HD salvo na aba Replays (${count} ${count === 1 ? 'vídeo' : 'vídeos separados'} · ${item.sizeMb} MB).`
          : `Gravação manual salva (${count} ${count === 1 ? 'vídeo' : 'vídeos separados'} · ${item.sizeMb} MB).`
      );
    },
    [pushFeed]
  );

  // Idle dual A/B pre-roll recording disabled to prevent heavy CPU encoding while flat.
  // Recording starts cleanly on demand the instant a trade opens (inside startAutoRecorder).
  useEffect(() => {
    stopPreRollBanks();
    setPreRollReady(false);
  }, [sessionActive, screens.length, stopPreRollBanks]);

  // Sequential, non-overloading background AI Ficha auto-fill dispatcher
  const pumpBackgroundAiQueue = useCallback(() => {
    if (
      !onBackgroundAnalyzeOperation ||
      !canDispatchBackgroundAi({
        enabled: autoAiFichaRef.current,
        inPosition: trackedRef.current.inPosition,
        hasPendingPostTrade: Boolean(pendingPostTradeRef.current),
        inFlight: bgAiInFlightRef.current,
        queueLength: bgAiQueueRef.current.length,
      })
    ) {
      return;
    }
    const nextOp = bgAiQueueRef.current.shift();
    if (!nextOp) return;
    bgAiInFlightRef.current = true;
    void onBackgroundAnalyzeOperation(nextOp)
      .then((ok) => {
        if (ok) {
          pushFeed('sistema', 'Ficha técnica preenchida em segundo plano pela IA (revisável em Replays).');
        }
      })
      .finally(() => {
        bgAiInFlightRef.current = false;
        window.setTimeout(() => pumpBackgroundAiQueue(), 1200);
      });
  }, [onBackgroundAnalyzeOperation, pushFeed]);

  const enqueueBackgroundAiFicha = useCallback(
    (op: Operation) => {
      if (!autoAiFichaRef.current || !onBackgroundAnalyzeOperation) return;
      if (!bgAiQueueRef.current.some((q) => q.id === op.id)) {
        bgAiQueueRef.current.push(op);
      }
      window.setTimeout(() => pumpBackgroundAiQueue(), 900);
    },
    [onBackgroundAnalyzeOperation, pumpBackgroundAiQueue]
  );

  // Idle-Only 0-token Whisper transcription queue: NEVER competes with live trading CPU or Windows TTS!
  const pumpIdleWhisperQueue = useCallback(() => {
    if (idleWhisperRunningRef.current) return;
    if (idleWhisperQueueRef.current.length === 0) return;
    // Block transcription while in position or while numeric trade bundle reconstruction is running
    if (trackedRef.current.inPosition || bundleInPositionRef.current || bundleDrainingRef.current) {
      return;
    }
    const lastCloseMs = Math.max(lastClosedTradeMsRef.current ?? 0, bundleLastClosedMsRef.current);
    const head = idleWhisperQueueRef.current[0];
    // During an active session, wait 15s flat unless the post-trade window already finished (skipCooldown)
    if (
      sessionActiveRef.current &&
      !head?.skipCooldown &&
      lastCloseMs > 0 &&
      Date.now() - lastCloseMs < 15_000
    ) {
      return;
    }

    const next = idleWhisperQueueRef.current.shift();
    if (!next) return;
    setPendingAudioCount(idleWhisperQueueRef.current.length);
    idleWhisperRunningRef.current = true;

    void (async () => {
      try {
        const authHeaders = await getFirebaseAuthHeaders();
        const idToken = authHeaders.Authorization?.replace(/^Bearer\s+/i, '') || null;
        const parts: string[] = [];
        let usedEngine: 'cloud' | 'local' = 'local';

        if (next.preEntryBlob && next.preEntryBlob.size >= 400) {
          const preRes = await transcribeAudioBlobWithFallback(next.preEntryBlob, {
            idToken,
            onProgress: (prog) => setLocalSttState(prog),
          });
          if (preRes.text) {
            parts.push(`[Pré-entrada] ${preRes.text}`);
            usedEngine = preRes.engine;
          }
        }
        if (next.audioBlob && next.audioBlob.size >= 400) {
          const mainRes = await transcribeAudioBlobWithFallback(next.audioBlob, {
            idToken,
            onProgress: (prog) => setLocalSttState(prog),
          });
          if (mainRes.text) {
            parts.push(mainRes.text);
            usedEngine = mainRes.engine;
          }
        }

        const spoken = parts.join(' ').trim();
        if (spoken) {
          const existingLines = next.transcript ?? [];
          const existingNorm = existingLines
            .filter((t) => t.role === 'trader')
            .map((t) => t.text.toLowerCase().trim())
            .join(' ');
          const alreadyCovered = existingNorm.length >= spoken.length * 0.7 && existingNorm.includes(spoken.toLowerCase().slice(0, 24));
          const line = alreadyCovered ? null : pushFeed('trader', spoken);
          const nextTranscript = line ? [...existingLines, line].slice(-100) : existingLines.slice(-100);
          const fullTraderText = nextTranscript
            .filter((t) => t.role === 'trader')
            .map((t) => t.text)
            .join(' ');
          const cls = classifyPostTradeAnswer(fullTraderText || spoken);
          const nextFicha = { ...(next.ficha ?? {}) };
          if (cls.emocional_palavra && !nextFicha.emocional_palavra) {
            nextFicha.emocional_palavra = cls.emocional_palavra;
          }
          if (cls.emocional && !nextFicha.emocional) {
            nextFicha.emocional = cls.emocional;
          }
          if (cls.sentimentos.length > 0 && (!nextFicha.sentimentos || nextFicha.sentimentos.length === 0)) {
            nextFicha.sentimentos = cls.sentimentos;
          }
          if (cls.boa_operacao != null && nextFicha.boa_operacao == null) {
            nextFicha.boa_operacao = cls.boa_operacao;
          }
          const updatedOp: Operation = {
            ...next.op,
            protocolo_verbal: true,
            live_transcript: nextTranscript,
            ficha: nextFicha,
          };
          if (onUpdateOperation) {
            await onUpdateOperation(next.op.id, {
              protocolo_verbal: true,
              live_transcript: nextTranscript,
              ficha: nextFicha,
            });
          }
          const emoTag = cls.emocional_palavra ? ` (${cls.emocional_palavra})` : '';
          const srcTag = usedEngine === 'cloud' ? 'IA B3' : 'local (0 tokens)';
          pushFeed('sistema', `Transcrição ${srcTag} salva${emoTag}.`);
          enqueueBackgroundAiFicha(updatedOp);
        } else {
          enqueueBackgroundAiFicha(next.op);
        }
      } catch (err) {
        pushFeed(
          'sistema',
          err instanceof Error
            ? `Transcrição indisponível: ${err.message}`
            : 'Transcrição indisponível neste momento.'
        );
        enqueueBackgroundAiFicha(next.op);
      } finally {
        idleWhisperRunningRef.current = false;
        setPendingAudioCount(idleWhisperQueueRef.current.length);
        window.setTimeout(() => {
          if (!idleWhisperRunningRef.current) setLocalSttState(null);
        }, 2500);
        if (idleWhisperQueueRef.current.length > 0) {
          window.setTimeout(() => pumpIdleWhisperQueue(), 600);
        }
      }
    })();
  }, [enqueueBackgroundAiFicha, onUpdateOperation, pushFeed]);

  // Periodically check whether the trader is idle so queued audio transcribes automatically with zero lag
  useEffect(() => {
    if (pendingAudioCount <= 0) return;
    const id = window.setInterval(() => {
      pumpIdleWhisperQueue();
    }, 2500);
    return () => window.clearInterval(id);
  }, [pendingAudioCount, pumpIdleWhisperQueue]);

  const enqueueIdleWhisperAudio = useCallback(
    (
      op: Operation,
      audioBlob: Blob | null,
      transcript?: TranscriptLine[],
      ficha?: Operation['ficha'],
      opts?: { skipCooldown?: boolean; preEntryBlob?: Blob | null }
    ) => {
      idleWhisperQueueRef.current.push({
        op,
        audioBlob,
        preEntryBlob: opts?.preEntryBlob ?? null,
        transcript: [...(transcript ?? op.live_transcript ?? [])],
        ficha: { ...(ficha ?? op.ficha ?? {}) },
        skipCooldown: opts?.skipCooldown,
      });
      setPendingAudioCount(idleWhisperQueueRef.current.length);
      pushFeed('sistema', 'Áudio salvo — transcrição B3 automática será feita quando você ficar zerado.');
      pumpIdleWhisperQueue();
    },
    [pumpIdleWhisperQueue, pushFeed]
  );

  // Finalizes the pending post-trade recording window (10s after trader's answer, or on next trade / session stop)
  const finalizePendingPostTrade = useCallback(async () => {
    const pending = pendingPostTradeRef.current;
    if (!pending) return;
    pendingPostTradeRef.current = null;
    setPostTradeTailActive(false);
    if (pending.finalizeTimer != null) window.clearTimeout(pending.finalizeTimer);
    if (pending.fallbackTimer != null) window.clearTimeout(pending.fallbackTimer);

    const voiceRecEntry = localVoiceRecorderRef.current;
    localVoiceRecorderRef.current = null;
    const preEntryBlob = pendingPreEntryAudioRef.current;
    pendingPreEntryAudioRef.current = null;

    const activeNativePin = nativeVideoPinKeyRef.current;
    if (activeNativePin) {
      nativeVideoPinKeyRef.current = null;
      setRecordingNow(false);
      const baseFileName = buildReplayFileName(pending.op).replace(/\.webm$/i, '_MOSAIC.mp4');
      void fetch(DEFAULT_NATIVE_VIDEO_FLUSH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tradeKey: activeNativePin,
          workspaceId: workspaceRef.current.id,
          opId: pending.op.id,
          fileName: baseFileName,
          flushMs: Date.now(),
        }),
      })
        .then(async (resp) => {
          if (resp.ok) {
            pushFeed('sistema', 'Replays nativos salvos: Boleta Full HD 24fps + telas auxiliares HD 10fps.');
          }
        })
        .catch(() => {});
    }

    const recordedResult = hasActiveRecorder() ? await stopAutoRecorderAndGetBlobs() : null;
    if (recordedResult && recordedResult.tracks.length > 0) {
      queueReplayUpload(pending.op, recordedResult.tracks, recordedResult.screenCount);
    }

    if (voiceRecEntry || preEntryBlob) {
      void (voiceRecEntry ? stopAudioOnlyRecorder(voiceRecEntry) : Promise.resolve(null)).then((audioBlob) => {
        if (audioBlob || preEntryBlob) {
          enqueueIdleWhisperAudio(pending.op, audioBlob, pending.transcript, pending.ficha, {
            skipCooldown: true,
            preEntryBlob,
          });
        } else {
          enqueueBackgroundAiFicha(pending.op);
        }
      });
      return;
    }

    enqueueBackgroundAiFicha(pending.op);
  }, [
    enqueueBackgroundAiFicha,
    enqueueIdleWhisperAudio,
    hasActiveRecorder,
    queueReplayUpload,
    stopAudioOnlyRecorder,
    stopAutoRecorderAndGetBlobs,
  ]);

  const beginPostTradeWindow = useCallback(
    (created: Operation) => {
      // When relying on offline Whisper (Electron Desktop), close the post-trade window in 14s
      // so the trader has time to answer aloud and transcription runs automatically without waiting 30s.
      const windowMs =
        desktopMode || speechUnsupportedRef.current
          ? POST_ANSWER_TAIL_MS + 4000
          : POST_ANSWER_FALLBACK_TIMEOUT_MS;
      const fallbackTimer = window.setTimeout(() => {
        void finalizePendingPostTrade();
      }, windowMs);
      pendingPostTradeRef.current = {
        op: created,
        transcript: [...(created.live_transcript ?? [])],
        ficha: { ...(created.ficha ?? {}) },
        openedAtMs: Date.now(),
        answered: false,
        finalizeTimer: null,
        fallbackTimer,
      };
      setPostTradeTailActive(true);
    },
    [desktopMode, finalizePendingPostTrade]
  );

  const handlePostTradeTraderReply = useCallback(
    (line: TranscriptLine) => {
      const pending = pendingPostTradeRef.current;
      if (!pending) return;
      pending.transcript = [...pending.transcript, line].slice(-100);
      const cls = classifyPostTradeAnswer(line.text);
      const hasClassifiedAnswer = cls.emocional_palavra != null || cls.boa_operacao != null;
      const nextFicha = { ...pending.ficha };
      if (cls.emocional_palavra) nextFicha.emocional_palavra = cls.emocional_palavra;
      if (cls.emocional) nextFicha.emocional = cls.emocional;
      if (cls.sentimentos.length > 0) nextFicha.sentimentos = cls.sentimentos;
      if (cls.boa_operacao != null) nextFicha.boa_operacao = cls.boa_operacao;
      pending.ficha = nextFicha;
      pending.op = {
        ...pending.op,
        live_transcript: pending.transcript,
        ficha: nextFicha,
      };
      if (onUpdateOperation) {
        void onUpdateOperation(pending.op.id, {
          live_transcript: pending.transcript,
          ficha: nextFicha,
        });
      }
      // Do not let an unclassified ambient phrase spoken at the exact second of close (<2.5s)
      // consume the post-trade answer slot before the trader actually answers the prompt.
      const elapsedSinceClose = Date.now() - pending.openedAtMs;
      if (!pending.answered && (hasClassifiedAnswer || elapsedSinceClose >= 2500)) {
        pending.answered = true;
        if (pending.fallbackTimer != null) {
          window.clearTimeout(pending.fallbackTimer);
          pending.fallbackTimer = null;
        }
        const emoTag = cls.emocional_palavra ? ` (${cls.emocional_palavra})` : '';
        pushFeed('sistema', `Resposta pós-trade salva${emoTag} — encerrando gravação em 10s.`);
        pending.finalizeTimer = window.setTimeout(() => {
          void finalizePendingPostTrade();
        }, POST_ANSWER_TAIL_MS);
      }
    },
    [finalizePendingPostTrade, onUpdateOperation, pushFeed]
  );
  handlePostTradeTraderReplyRef.current = handlePostTradeTraderReply;

  const toggleManualRecording = useCallback(async () => {
    if (hasActiveRecorder()) {
      const { tracks, screenCount } = await stopAutoRecorderAndGetBlobs();
      queueReplayUpload(null, tracks, screenCount);
      notify(`Gravação salva (${tracks.length} ${tracks.length === 1 ? 'vídeo HD' : 'vídeos HD separados'}).`, 'ok');
      return;
    }
    if (screensRef.current.length === 0) {
      notify('Conecte pelo menos uma tela antes de iniciar a gravação.', 'warn');
      return;
    }
    const { started } = startAutoRecorder();
    if (started) {
      const count = screensRef.current.length;
      pushFeed('sistema', `Gravação multi-tela HD iniciada (${describeMultiScreenLayout(count)}).`);
      notify(`Gravando ${describeMultiScreenLayout(count)}! Adicione mais telas quando quiser.`, 'ok');
    } else {
      notify('Não foi possível iniciar a gravação neste navegador.', 'err');
    }
  }, [hasActiveRecorder, notify, pushFeed, queueReplayUpload, startAutoRecorder, stopAutoRecorderAndGetBlobs]);

  const ensureMicStream = useCallback(
    async (overrideDeviceId?: string): Promise<boolean> => {
      const requestedDeviceId =
        overrideDeviceId !== undefined ? overrideDeviceId : selectedMicIdRef.current;
      const switchingDevice = overrideDeviceId !== undefined;
      if (
        !switchingDevice &&
        micStreamRef.current &&
        micStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live')
      ) {
        syncAllRecorderAudio();
        setMicStreamActive(true);
        setMicError(null);
        return true;
      }
      if (switchingDevice && micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        const msg = 'Navegador sem suporte a captura de microfone (getUserMedia).';
        setMicError(msg);
        return false;
      }
      try {
        let stream: MediaStream;
        const audioConstraints: MediaTrackConstraints = {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(requestedDeviceId ? { deviceId: { ideal: requestedDeviceId } } : {}),
        };
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: false,
          });
        } catch (constraintErr) {
          const cName = constraintErr instanceof Error ? constraintErr.name : '';
          if (
            cName === 'OverconstrainedError' ||
            cName === 'ConstraintNotSatisfiedError' ||
            cName === 'TypeError' ||
            cName === 'NotFoundError'
          ) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          } else {
            throw constraintErr;
          }
        }
        micStreamRef.current = stream;
        setMicStreamActive(true);
        setMicStreamVersion((v) => v + 1);
        setMicMuted(false);
        micMutedRef.current = false;
        setMicError(null);
        try {
          window.localStorage.setItem('dv_mic_auto_enabled', '1');
        } catch {
          // ignore
        }
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
          t.addEventListener('ended', () => {
            setMicStreamActive(false);
          });
        });
        syncAllRecorderAudio();
        void refreshMicDevices();
        // Never eagerly preload ~150MB local Whisper WASM while online: cloud B3 VAD transcription
        // handles speech in ~2s with 0% local RAM/CPU, loading Whisper lazily only if offline.
        const activeLabel = stream.getAudioTracks()[0]?.label;
        pushFeed(
          'sistema',
          activeLabel
            ? `Microfone conectado (${activeLabel}) — voz contínua ativa (transcrição em ~2s).`
            : 'Microfone conectado — voz contínua ativa (transcrição em ~2s).'
        );
        return true;
      } catch (err) {
        const errName = err instanceof Error ? err.name : '';
        const raw = err instanceof Error ? err.message : String(err ?? '');
        const low = raw.toLowerCase();
        const msg =
          errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || low.includes('denied') || low.includes('notallowed')
            ? 'Permissão de microfone negada. Libere o acesso ao microfone nas configurações do Windows / navegador.'
            : errName === 'NotFoundError' || errName === 'DevicesNotFoundError' || low.includes('not found')
              ? 'Nenhum microfone detectado no Windows. Conecte um headset/microfone e clique em Ativar mic.'
              : 'Não foi possível acessar o microfone. Verifique se ele não está em uso exclusivo por outro app.';
        setMicError(msg);
        setMicStreamActive(false);
        notify(msg, 'warn');
        return false;
      }
    },
    [notify, pushFeed, refreshMicDevices]
  );
  ensureMicStreamRef.current = () => ensureMicStream();

  const handleSelectMicDevice = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      selectedMicIdRef.current = deviceId;
      try {
        window.localStorage.setItem('dv_selected_mic_id', deviceId);
      } catch {
        // ignore
      }
      if (micStreamRef.current) {
        await ensureMicStream(deviceId);
      }
    },
    [ensureMicStream]
  );

  // Manual push-to-dictate via 0-token local Whisper (for Desktop notes anytime)
  const toggleLocalDictation = useCallback(async () => {
    if (localDictateRecorderRef.current) {
      const entry = localDictateRecorderRef.current;
      localDictateRecorderRef.current = null;
      setLocalDictating(false);
      const blob = await stopAudioOnlyRecorder(entry);
      if (!blob) return;
      try {
        const authHeaders = await getFirebaseAuthHeaders();
        const idToken = authHeaders.Authorization?.replace(/^Bearer\s+/i, '') || null;
        const { text, engine } = await transcribeAudioBlobWithFallback(blob, {
          idToken,
          onProgress: (p) => setLocalSttState(p),
        });
        if (text) {
          const line = pushFeed('trader', text);
          setOpenTrade((prev) => (prev ? { ...prev, transcript: [...prev.transcript, line] } : prev));
          if (trackedRef.current.inPosition) {
            trackedRef.current = {
              ...trackedRef.current,
              transcript: [...trackedRef.current.transcript, line].slice(-100),
            };
          } else if (pendingPostTradeRef.current) {
            handlePostTradeTraderReply(line);
          }
          notify(
            engine === 'cloud'
              ? 'Nota transcrita (IA B3 · 0% CPU local).'
              : 'Nota transcrita localmente (offline · 0 tokens).',
            'ok'
          );
        } else {
          notify('Nenhuma fala detectada no áudio gravado.', 'warn');
        }
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Falha na transcrição.', 'warn');
      } finally {
        window.setTimeout(() => setLocalSttState(null), 2500);
      }
      return;
    }

    const ok = await ensureMicStream();
    if (!ok || !micStreamRef.current) return;
    if (micMutedRef.current) {
      micMutedRef.current = false;
      setMicMuted(false);
      micStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = true;
      });
    }
    const rec = createAudioOnlyRecorder(micStreamRef.current);
    if (!rec) {
      notify('Não foi possível iniciar o ditado neste microfone.', 'warn');
      return;
    }
    localDictateRecorderRef.current = rec;
    setLocalDictating(true);
    notify('Falando... clique novamente em "Parar ditado" para transcrever.', 'ok');
  }, [
    createAudioOnlyRecorder,
    ensureMicStream,
    handlePostTradeTraderReply,
    notify,
    pushFeed,
    stopAudioOnlyRecorder,
  ]);

  const addScreen = useCallback(async (targetSlot?: 1 | 2 | 3 | 4, autoRouteByLabel = false): Promise<boolean> => {
    setCaptureError(null);
    setCaptureBlockedByFrame(false);

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      const msg =
        'Este navegador não permite captura de tela aqui. Abra o Diário Vivo em uma nova aba do Chrome ou Edge.';
      setCaptureError(msg);
      setCaptureBlockedByFrame(true);
      notify(msg, 'err');
      return false;
    }

    const usedSlots = new Set<number>(screensRef.current.map((s) => s.slot));
    let slotNum: 1 | 2 | 3 | 4 | undefined = targetSlot;
    if (!slotNum) {
      const nextEnabled = sensorSlotsRef.current.find((sl) => sl.enabled && !usedSlots.has(sl.slot));
      if (nextEnabled) {
        slotNum = nextEnabled.slot;
      } else {
        slotNum = ([1, 2, 3, 4] as const).find((n) => !usedSlots.has(n));
      }
    }
    if (!slotNum) {
      notify('Todos os 4 slots já estão conectados.', 'warn');
      return false;
    }

    const requestedSlot = slotNum;
    const initialCfg = sensorSlotsRef.current.find((sl) => sl.slot === requestedSlot);
    const initialLabel = initialCfg ? `Tela ${requestedSlot} · ${initialCfg.name}` : `Tela ${requestedSlot}`;

    try {
      setGuidedSlot(requestedSlot);
      const isPrimaryCandidate =
        requestedSlot === 1 ||
        Boolean(
          initialCfg?.rois?.some(
            (r) => r.kind === 'qtd' || r.kind === 'medio' || r.kind === 'res_aberto'
          )
        );
      // Lightweight HD capture: 1080p @ 10 FPS primary (crisp ROI/OCR), 720p @ 4 FPS aux monitors
      const displayMediaOptions = {
        video: isPrimaryCandidate
          ? {
              frameRate: { ideal: 10, max: 12 },
              width: { ideal: 1920 },
              height: { ideal: 1080 },
              displaySurface: 'monitor',
            }
          : {
              frameRate: { ideal: 4, max: 6 },
              width: { ideal: 1280 },
              height: { ideal: 720 },
              displaySurface: 'monitor',
            },
        audio: false,
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include',
      } as DisplayMediaStreamOptions;
      const stream = await navigator.mediaDevices.getDisplayMedia(displayMediaOptions);
      const videoTrack = stream.getVideoTracks()[0];
      const settings = videoTrack?.getSettings() ?? {};
      const deviceLabel = (videoTrack?.label || '').trim();
      const id = makeSafeId('scr');

      // Auto-route monitor to its previously saved slot when connecting sequentially
      let resolvedSlot: 1 | 2 | 3 | 4 = requestedSlot;
      let autoRouted = false;
      if (autoRouteByLabel && deviceLabel) {
        const savedLabels = loadSavedSlotLabels(workspaceRef.current.id);
        const matchEntry = (Object.entries(savedLabels) as Array<[string, string]>).find(
          ([k, lbl]) => lbl === deviceLabel && !usedSlots.has(Number(k))
        );
        if (matchEntry) {
          const matchedNum = Number(matchEntry[0]) as 1 | 2 | 3 | 4;
          const matchedCfg = sensorSlotsRef.current.find((sl) => sl.slot === matchedNum);
          if (matchedCfg && matchedNum !== requestedSlot) {
            resolvedSlot = matchedNum;
            autoRouted = true;
          }
        }
      }

      if (deviceLabel) {
        saveSlotLabel(workspaceRef.current.id, resolvedSlot, deviceLabel);
      }

      const slotCfg = sensorSlotsRef.current.find((sl) => sl.slot === resolvedSlot);
      const label = slotCfg ? `Tela ${resolvedSlot} · ${slotCfg.name}` : `Tela ${resolvedSlot}`;

      // Stop any previous stream attached to the same slot
      const prevOnSlot = screensRef.current.find((s) => s.slot === resolvedSlot);
      if (prevOnSlot) {
        prevOnSlot.stream.getTracks().forEach((t) => t.stop());
      }

      const newScreen: CapturedScreen = {
        id,
        slot: resolvedSlot,
        label,
        deviceLabel,
        stream,
        width: Number(settings.width ?? 0),
        height: Number(settings.height ?? 0),
      };

      if (videoTrack) {
        videoTrack.addEventListener('ended', () => {
          setScreens((prev) => prev.filter((s) => s.id !== id));
          pushFeed('sistema', `Compartilhamento de ${label} encerrado.`);
        });
      }

      const updatedScreens = [...screensRef.current.filter((s) => s.slot !== resolvedSlot), newScreen].sort(
        (a, b) => a.slot - b.slot
      );
      screensRef.current = updatedScreens;
      setScreens(updatedScreens);
      peakRecordedScreensRef.current = Math.max(peakRecordedScreensRef.current, updatedScreens.length);
      syncAllRecorderAudio();
      setAiError(null);
      setCaptureError(null);
      setCaptureBlockedByFrame(false);
      pushFeed(
        'sistema',
        `${label} conectada${autoRouted ? ' (slot reconhecido automaticamente)' : ''} (${describeMultiScreenLayout(updatedScreens.length)}).`
      );

      if (hasActiveRecorder()) {
        if (startSlotRecorder(newScreen, false)) {
          pushFeed('sistema', `${label} iniciou gravação HD independente na operação atual.`);
        }
      }

      notify(
        autoRouted
          ? `Monitor reconhecido e encaixado em ${label}! (${updatedScreens.length}/4 telas)`
          : `${label} conectada! Total: ${updatedScreens.length}/4 telas.`,
        'ok'
      );
      return true;
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err ?? '');
      const lower = raw.toLowerCase();
      const inIframe = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();

      if (lower.includes('permissions policy') || lower.includes('disallowed') || (inIframe && lower.includes('denied'))) {
        const isDevHost = typeof window !== 'undefined' && window.location.hostname.startsWith('ais-dev-');
        const msg = isDevHost
          ? 'A prévia embutida bloqueia captura de tela (restrição de iframe). Para compartilhar seus monitores, publique/compartilhe o app e abra o link publicado no Chrome (ou abra o link dev na conta dona do projeto).'
          : 'A janela de prévia bloqueou a captura de tela (restrição de iframe). Clique em "Abrir em nova aba" para compartilhar seus monitores normalmente.';
        setCaptureError(msg);
        setCaptureBlockedByFrame(true);
        notify(msg, 'warn');
      } else if (lower.includes('cancel') || lower.includes('permission denied') || lower.includes('notallowederror')) {
        const msg = `Captura de ${initialLabel} cancelada. Clique em "Conectar" no slot quando quiser vincular este monitor.`;
        setCaptureError(msg);
        notify(msg, 'warn');
      } else {
        const msg = raw || 'Não foi possível capturar a tela selecionada.';
        setCaptureError(msg);
        notify(msg, 'err');
      }
      return false;
    } finally {
      setGuidedSlot(null);
    }
  }, [notify, pushFeed, startAutoRecorder]);

  const swapScreenSlot = useCallback(
    (slotA: 1 | 2 | 3 | 4) => {
      const sorted = screensRef.current.slice().sort((a, b) => a.slot - b.slot);
      if (sorted.length < 2) return;
      const idxA = sorted.findIndex((s) => s.slot === slotA);
      if (idxA === -1) return;
      const partner = sorted[(idxA + 1) % sorted.length];
      if (!partner || partner.slot === slotA) return;
      const slotB = partner.slot;

      const updated = screensRef.current
        .map((s) => {
          if (s.slot === slotA) {
            const cfg = sensorSlotsRef.current.find((sl) => sl.slot === slotB);
            return { ...s, slot: slotB, label: cfg ? `Tela ${slotB} · ${cfg.name}` : `Tela ${slotB}` };
          }
          if (s.slot === slotB) {
            const cfg = sensorSlotsRef.current.find((sl) => sl.slot === slotA);
            return { ...s, slot: slotA, label: cfg ? `Tela ${slotA} · ${cfg.name}` : `Tela ${slotA}` };
          }
          return s;
        })
        .sort((a, b) => a.slot - b.slot);

      swapSavedSlotLabels(workspaceRef.current.id, slotA, slotB);
      screensRef.current = updated;
      setScreens(updated);
      notify(`Telas ${slotA} e ${slotB} trocadas (ordem memorizada)!`, 'ok');
    },
    [notify]
  );

  const connectPendingPresetSlots = useCallback(async () => {
    const queue = sensorSlotsRef.current.filter(
      (sl) => !screensRef.current.some((sc) => sc.slot === sl.slot)
    );
    if (queue.length === 0) {
      notify('Todos os 4 slots já estão conectados!', 'ok');
      return;
    }
    let connected = 0;
    for (let i = 0; i < queue.length; i++) {
      if (i > 0) {
        // Brief pause lets Chrome tear down the previous monitor picker cleanly before opening the next one
        await new Promise((resolve) => window.setTimeout(resolve, 70));
      }
      const pendingNow = sensorSlotsRef.current.find(
        (sl) => !screensRef.current.some((sc) => sc.slot === sl.slot)
      );
      if (!pendingNow) break;
      const ok = await addScreen(pendingNow.slot, true);
      if (!ok) {
        if (connected > 0) {
          setCaptureError(null);
          notify(
            `Pronto (${screensRef.current.length}/4 telas). Clique em "Conectar" no próximo slot para adicionar outro monitor.`,
            'ok'
          );
        }
        break;
      }
      connected++;
    }
    if (connected === queue.length && connected > 0) {
      notify(`Todas as ${screensRef.current.length}/4 telas conectadas com sucesso!`, 'ok');
    }
  }, [addScreen, notify]);

  const connectDesktopSlot = useCallback(
    async (
      slotNum: 1 | 2 | 3 | 4,
      display: DesktopDisplaySource,
      options?: { persistBinding?: boolean; silent?: boolean }
    ): Promise<boolean> => {
      try {
        const slotCfg = sensorSlotsRef.current.find((sl) => sl.slot === slotNum);
        const isPrimaryOcr =
          slotNum === 1 ||
          Boolean(
            slotCfg?.rois?.some(
              (r) =>
                r.kind === 'qtd' ||
                r.kind === 'medio' ||
                r.kind === 'res_aberto' ||
                r.kind === 'ultimo'
            )
          );
        const stream = await captureDesktopDisplayStream(display, { isPrimaryOcr });
        const videoTrack = stream.getVideoTracks()[0];
        const settings = videoTrack?.getSettings() ?? {};
        const id = makeSafeId('scr');
        const label = slotCfg ? `Tela ${slotNum} · ${slotCfg.name}` : `Tela ${slotNum}`;

        const prevOnSlot = screensRef.current.find((s) => s.slot === slotNum);
        if (prevOnSlot) {
          prevOnSlot.stream.getTracks().forEach((t) => t.stop());
        }

        const newScreen: CapturedScreen = {
          id,
          slot: slotNum,
          label,
          deviceLabel: display.name,
          stream,
          width: Number(settings.width ?? display.width ?? 0),
          height: Number(settings.height ?? display.height ?? 0),
        };

        if (videoTrack) {
          videoTrack.addEventListener('ended', () => {
            setScreens((prev) => prev.filter((s) => s.id !== id));
          });
        }

        const updatedScreens = [...screensRef.current.filter((s) => s.slot !== slotNum), newScreen].sort(
          (a, b) => a.slot - b.slot
        );
        screensRef.current = updatedScreens;
        setScreens(updatedScreens);
        peakRecordedScreensRef.current = Math.max(peakRecordedScreensRef.current, updatedScreens.length);
        syncAllRecorderAudio();
        setCaptureError(null);
        setCaptureBlockedByFrame(false);

        if (hasActiveRecorder()) {
          startSlotRecorder(newScreen, false);
        }

        if (options?.persistBinding) {
          const nextSlots = sensorSlotsRef.current.map((s) =>
            s.slot === slotNum
              ? {
                  ...s,
                  enabled: true,
                  desktopDisplayId: display.displayId,
                  desktopDisplayName: display.name,
                  desktopBounds: {
                    x: display.x,
                    y: display.y,
                    width: display.width,
                    height: display.height,
                  },
                }
              : s
          );
          sensorSlotsRef.current = nextSlots;
          void onUpdateWorkspace(workspaceRef.current.id, { sensor_slots: nextSlots });
        }

        if (!options?.silent) {
          notify(`${label} vinculada ao monitor "${display.name}" (conexão automática salva)!`, 'ok');
        }
        return true;
      } catch (err) {
        if (!options?.silent) {
          const msg = err instanceof Error ? err.message : 'Falha ao capturar monitor no Windows.';
          setCaptureError(msg);
          notify(msg, 'err');
        }
        return false;
      }
    },
    [hasActiveRecorder, notify, onUpdateWorkspace, startSlotRecorder, syncAllRecorderAudio]
  );

  const handleBindDesktopDisplay = useCallback(
    async (slotNum: 1 | 2 | 3 | 4, displayId: string) => {
      if (!displayId) {
        const existing = screensRef.current.find((s) => s.slot === slotNum);
        if (existing) {
          existing.stream.getTracks().forEach((t) => t.stop());
          const rem = screensRef.current.filter((s) => s.slot !== slotNum);
          screensRef.current = rem;
          setScreens(rem);
        }
        const nextSlots = sensorSlotsRef.current.map((s) => {
          if (s.slot !== slotNum) return s;
          const { desktopDisplayId: _a, desktopDisplayName: _b, desktopBounds: _c, ...rest } = s;
          return rest;
        });
        sensorSlotsRef.current = nextSlots;
        await onUpdateWorkspace(workspaceRef.current.id, { sensor_slots: nextSlots });
        notify(`Monitor desvinculado da Tela ${slotNum}.`, 'ok');
        return;
      }
      const target = desktopDisplays.find((d) => d.displayId === displayId);
      if (!target) return;
      await connectDesktopSlot(slotNum, target, { persistBinding: true, silent: false });
    },
    [connectDesktopSlot, desktopDisplays, notify, onUpdateWorkspace]
  );

  // Diário Vivo Desktop: automatically load Windows monitors and reconnect saved workspace slots with ZERO clicks
  useEffect(() => {
    const desktopApi = getDesktopApi();
    if (!desktopApi) return;
    let cancelled = false;

    const bootstrapDesktop = async () => {
      try {
        const [info, displays, winDisp] = await Promise.all([
          desktopApi.getInfo().catch(() => null),
          desktopApi.listDisplays().catch(() => []),
          desktopApi.getWindowDisplay ? desktopApi.getWindowDisplay().catch(() => null) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        if (info?.replaysRootDir) {
          setDesktopReplaysDir(info.replaysRootDir);
        }
        setDesktopDisplays(displays);
        if (winDisp?.displayId) {
          setWindowDisplayId(winDisp.displayId);
        }

        if (desktopAutoConnectedWsRef.current === workspace.id || displays.length === 0) {
          return;
        }
        desktopAutoConnectedWsRef.current = workspace.id;

        // Release streams from a prior workspace cleanly before reconnecting the new workspace's monitors
        if (screensRef.current.length > 0 && !sessionActiveRef.current) {
          screensRef.current.forEach((sc) => sc.stream.getTracks().forEach((t) => t.stop()));
          screensRef.current = [];
          setScreens([]);
        }

        const plan = resolveWorkspaceDesktopAssignments(sensorSlotsRef.current, displays);
        if (plan.length === 0) return;

        let okCount = 0;
        const failedItems: typeof plan = [];
        for (let i = 0; i < plan.length; i++) {
          const item = plan[i];
          if (cancelled) break;
          if (screensRef.current.some((s) => s.slot === item.slot.slot)) continue;
          if (i > 0) {
            // Brief stagger avoids Windows WGC/DXGI dropping a monitor when 4 streams start simultaneously
            await new Promise((resolve) => window.setTimeout(resolve, 90));
          }
          if (cancelled) break;
          const ok = await connectDesktopSlot(item.slot.slot, item.display, {
            persistBinding: false,
            silent: true,
          });
          if (ok) okCount += 1;
          else failedItems.push(item);
        }

        // Retry any failed slot once after 700ms (with fresh display list in case sourceId refreshed)
        const stillFailed: number[] = [];
        if (!cancelled && failedItems.length > 0) {
          await new Promise((resolve) => window.setTimeout(resolve, 700));
          if (!cancelled) {
            const freshDisplays = await desktopApi.listDisplays().catch(() => displays);
            if (!cancelled && freshDisplays.length > 0) {
              setDesktopDisplays(freshDisplays);
            }
            for (const item of failedItems) {
              if (cancelled) break;
              if (screensRef.current.some((s) => s.slot === item.slot.slot)) continue;
              const freshDisp =
                freshDisplays.find((d) => d.displayId === item.display.displayId) ?? item.display;
              const ok = await connectDesktopSlot(item.slot.slot, freshDisp, {
                persistBinding: false,
                silent: true,
              });
              if (ok) okCount += 1;
              else stillFailed.push(item.slot.slot);
            }
          }
        }

        if (!cancelled && stillFailed.length > 0) {
          const slotsLabel = stillFailed.map((s) => `Tela ${s}`).join(', ');
          pushFeed('sistema', `Não foi possível reconectar automaticamente: ${slotsLabel}. Selecione o monitor no card.`);
          notify(`Falha ao reconectar ${slotsLabel} — selecione o monitor no slot.`, 'warn');
        } else if (!cancelled && okCount > 0) {
          pushFeed('sistema', `${okCount} tela(s) do workspace conectadas automaticamente pelo App Desktop.`);
          notify(`${okCount} tela(s) conectadas automaticamente!`, 'ok');
        }
      } catch {
        // Non-blocking desktop probe
      }
    };

    void bootstrapDesktop();
    const refreshWinDisp = () => {
      if (desktopApi.getWindowDisplay) {
        void desktopApi
          .getWindowDisplay()
          .then((d) => {
            if (!cancelled && d?.displayId) setWindowDisplayId(d.displayId);
          })
          .catch(() => undefined);
      }
    };
    window.addEventListener('focus', refreshWinDisp);
    window.addEventListener('resize', refreshWinDisp);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refreshWinDisp);
      window.removeEventListener('resize', refreshWinDisp);
    };
  }, [workspace.id, connectDesktopSlot, notify, pushFeed]);

  useEffect(() => {
    try {
      window.localStorage.setItem('dv_desktop_auto_minimize', autoMinimizeOnStart ? '1' : '0');
    } catch {
      // ignore
    }
  }, [autoMinimizeOnStart]);

  useEffect(() => {
    try {
      window.localStorage.setItem('dv_light_record_mode', lightRecordMode ? '1' : '0');
    } catch {
      // ignore
    }
  }, [lightRecordMode]);

  // Auto-keep microphone live on Desktop when previously enabled by the user
  useEffect(() => {
    if (!desktopMode) return;
    let shouldAuto = true;
    try {
      shouldAuto = window.localStorage.getItem('dv_mic_auto_enabled') !== '0';
    } catch {
      shouldAuto = true;
    }
    if (!shouldAuto || micStreamRef.current) return;
    const t = window.setTimeout(() => {
      if (!micStreamRef.current) {
        void ensureMicStream();
      }
    }, 900);
    return () => window.clearTimeout(t);
  }, [desktopMode, ensureMicStream]);

  const handleSaveSlotConfig = useCallback(
    async (updated: SensorSlotConfig) => {
      const nextSlots = sensorSlotsRef.current.map((s) => (s.slot === updated.slot ? updated : s));
      sensorSlotsRef.current = nextSlots;
      qtdBaselineRef.current = null;
      setHasBaseline(false);
      await onUpdateWorkspace(workspaceRef.current.id, { sensor_slots: nextSlots });
      notify(`Máscaras da Tela ${updated.slot} (${updated.name}) salvas no workspace!`, 'ok');
    },
    [notify, onUpdateWorkspace]
  );

  const getOrCreateOcrWorker = useCallback(() => {
    if (!ocrWorkerRef.current) {
      ocrWorkerRef.current = new LocalOcrWorker((status, progress) => {
        if (status === 'recognizing text') return;
        if (status !== 'ready' && progress < 0.99) {
          setOcrProgress({ status, progress });
        } else {
          setOcrProgress(null);
        }
      });
    }
    return ocrWorkerRef.current;
  }, []);

  const getVideoForBoletaSlot = useCallback((slotNum: 1 | 2 | 3 | 4): HTMLVideoElement | null => {
    const sc = screensRef.current.find((s) => s.slot === slotNum);
    if (!sc) return null;
    const el = videoRefs.current.get(sc.id) ?? null;
    if (!el || el.readyState < 2 || el.videoWidth <= 0 || el.videoHeight <= 0) return null;
    return el;
  }, []);

  const runPostTradeOfficialAudit = useCallback(
    async (createdOp: Operation, beforeCrop: string | null) => {
      const waitMs = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
      await waitMs(1600);

      // Optional Visual Report Crop (only if user explicitly configured ROI 'relatorio_ops')
      const relTarget = findBoletaRoi(sensorSlotsRef.current, 'relatorio_ops');
      if (!relTarget || !onUpdateOperation) return;

      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt === 1) {
          await waitMs(1800);
        }
        const relVideo = getVideoForBoletaSlot(relTarget.slot.slot);
        if (!relVideo) break;
        const afterCrop = cropRoiFromVideo(relVideo, relTarget.roi, relTarget.slot.rois, 1600, 0.92);
        if (!afterCrop) break;

        try {
          const authHeaders = await getFirebaseAuthHeaders();
          const resp = await fetch('/api/ai/read-profit-report-row', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...authHeaders },
            body: JSON.stringify({
              beforeImageDataUrl: beforeCrop,
              afterImageDataUrl: afterCrop,
              expectedTrade: {
                ativo: createdOp.corretora?.ativo ?? createdOp.corretora?.ativo_base ?? null,
                lado: createdOp.corretora?.lado ?? createdOp.side_visual ?? null,
                qtd: createdOp.corretora?.qtd ?? null,
                res_pontos: createdOp.corretora?.res_pontos ?? null,
                res_bruto: createdOp.corretora?.res_bruto ?? null,
                res_liquido: createdOp.corretora?.res_liquido ?? null,
              },
              workspace: workspaceRef.current,
            }),
          });
          if (!resp.ok) break;
          const json = (await resp.json()) as { model?: string; row?: VisualAuditRow };
          if (!json.row) {
            if (attempt === 0) continue;
            break;
          }

          if (json.row.nova_linha_detectada === false) {
            if (attempt === 0) continue;
            break;
          }

          const validated = validateVisualAuditMatch(createdOp, json.row, workspaceRef.current);
          if (validated.valid && validated.patch) {
            await onUpdateOperation(createdOp.id, validated.patch);
            const mepVal = validated.patch.ficha?.mep;
            const menVal = validated.patch.ficha?.men;
            const mepLabel =
              typeof mepVal === 'number'
                ? `+${mepVal.toFixed(1)} pts`
                : '—';
            const menLabel =
              typeof menVal === 'number'
                ? `${menVal.toFixed(1)} pts`
                : '—';
            pushFeed(
              'sistema',
              `Carimbo Oficial Profit (Visual REL): MEP ${mepLabel} | MEN ${menLabel}.`
            );
            notify(`MEP/MEN oficiais do Profit carimbados: ${mepLabel} / ${menLabel}`, 'ok');
            return;
          }

          if (attempt === 0) continue;
          break;
        } catch {
          break;
        }
      }
    },
    [getVideoForBoletaSlot, notify, onUpdateOperation, pushFeed]
  );

  const captureCompositeFrameNow = useCallback((): string | null => {
    const active = screensRef.current.slice().sort((a, b) => a.slot - b.slot);
    if (active.length === 0) return null;
    const sources = active.map((s) => {
      const slotCfg = sensorSlotsRef.current.find((sl) => sl.slot === s.slot);
      return {
        label: slotCfg ? `T${s.slot} ${slotCfg.name}` : s.label,
        video: videoRefs.current.get(s.id) ?? null,
        rois: slotCfg?.rois ?? [],
      };
    });
    return captureMultiScreenKeyframeDataUrl(sources, 1280, 0.72);
  }, []);

  const captureCompositeFrameAsync = useCallback((): Promise<string | null> => {
    const active = screensRef.current.slice().sort((a, b) => a.slot - b.slot);
    if (active.length === 0) return Promise.resolve(null);
    const sources = active.map((s) => {
      const slotCfg = sensorSlotsRef.current.find((sl) => sl.slot === s.slot);
      return {
        label: slotCfg ? `T${s.slot} ${slotCfg.name}` : s.label,
        video: videoRefs.current.get(s.id) ?? null,
        rois: slotCfg?.rois ?? [],
      };
    });
    return captureMultiScreenKeyframeDataUrlAsync(sources, 1280, 0.72);
  }, []);

  const captureLiveKeyframesForStep = useCallback(
    (
      prev: TrackedTradeState,
      next: TrackedTradeState,
      opened: boolean,
      closed: boolean,
      nowMs: number,
      iso: string
    ) => {
      const pushFrame = (moment: KeyframeMoment, imageDataUrl: string, st: TrackedTradeState, capturedMs = nowMs, capturedAt = iso) => {
        tradeKeyframesRef.current.push({
          id: makeSafeId('kf'),
          moment,
          label: KEYFRAME_MOMENT_META[moment].label,
          capturedAt,
          capturedMs,
          elapsedSec: st.elapsedSec,
          pontos: st.lastPontos,
          resultadoAberto: st.lastResultadoAberto,
          imageDataUrl,
        });
        setLiveKeyframeCount(selectBestAuditKeyframes(tradeKeyframesRef.current, 6).length);
      };

      const enqueueAsyncSnap = (
        onSnap: (dataUrl: string, bucket: TradeKeyframe[]) => void
      ) => {
        const targetBucket = tradeKeyframesRef.current;
        const p = captureCompositeFrameAsync().then((dataUrl) => {
          if (!dataUrl) return;
          onSnap(dataUrl, targetBucket);
        });
        pendingKfEncodesRef.current.push(p);
      };

      const pushToBucket = (
        bucket: TradeKeyframe[],
        moment: KeyframeMoment,
        imageDataUrl: string,
        st: TrackedTradeState,
        capturedMs = nowMs,
        capturedAt = iso
      ) => {
        bucket.push({
          id: makeSafeId('kf'),
          moment,
          label: KEYFRAME_MOMENT_META[moment].label,
          capturedAt,
          capturedMs,
          elapsedSec: st.elapsedSec,
          pontos: st.lastPontos,
          resultadoAberto: st.lastResultadoAberto,
          imageDataUrl,
        });
        if (tradeKeyframesRef.current === bucket) {
          setLiveKeyframeCount(selectBestAuditKeyframes(bucket, 6).length);
        }
      };

      // Skip periodic full-screen 1280px JPEG captures while flat to save CPU/RAM during live trading
      if (!prev.inPosition && !next.inPosition) {
        return;
      }

      // Transition Flat -> Open: save PRE_ENTRADA + ENTRADA
      if (opened) {
        tradeKfGenRef.current += 1;
        tradeKeyframesRef.current = [];
        pendingKfEncodesRef.current = [];
        savedMepPtsRef.current = null;
        savedMenPtsRef.current = null;
        const pre = pickPreEntryFrame(preEntryBufRef.current, nowMs, 4000);
        if (pre) {
          pushFrame('PRE_ENTRADA', pre.imageDataUrl, next, pre.ms, pre.capturedAt);
        }
        enqueueAsyncSnap((ent, bucket) => {
          pushToBucket(bucket, 'ENTRADA', ent, next);
        });
        return;
      }

      // Transition Open -> Closed: save SAIDA
      if (closed) {
        enqueueAsyncSnap((sai, bucket) => {
          pushToBucket(bucket, 'SAIDA', sai, prev);
        });
        return;
      }

      // While Open: update MEP, MEN, ADICAO, PARCIAL on meaningful transitions
      if (prev.inPosition && next.inPosition) {
        const added =
          prev.currentContratos != null &&
          next.currentContratos != null &&
          next.currentContratos > prev.currentContratos;
        const partial =
          prev.currentContratos != null &&
          next.currentContratos != null &&
          next.currentContratos < prev.currentContratos;
        const nowMsKf = Date.now();
        const kfMinDelta = minKeyframeDeltaForAsset(ocrAssetRef.current || workspaceRef.current.ativos?.[0]?.ticker || 'WDO');
        const newMep = shouldUpdateExtremeKeyframe('MEP', savedMepPtsRef.current, next.mep, kfMinDelta, {
          lastSavedMs: savedMepMsRef.current || null,
          nowMs: nowMsKf,
          minIntervalMs: 2500,
        });
        const newMen = shouldUpdateExtremeKeyframe('MEN', savedMenPtsRef.current, next.men, kfMinDelta, {
          lastSavedMs: savedMenMsRef.current || null,
          nowMs: nowMsKf,
          minIntervalMs: 2500,
        });

        if (added || partial || newMep || newMen) {
          if (newMep) {
            savedMepPtsRef.current = next.mep;
            savedMepMsRef.current = nowMsKf;
          }
          if (newMen) {
            savedMenPtsRef.current = next.men;
            savedMenMsRef.current = nowMsKf;
          }
          enqueueAsyncSnap((snap, bucket) => {
            if (added) pushToBucket(bucket, 'ADICAO', snap, next);
            if (partial) pushToBucket(bucket, 'PARCIAL', snap, next);
            if (newMep) pushToBucket(bucket, 'MEP', snap, next);
            if (newMen) pushToBucket(bucket, 'MEN', snap, next);
          });
        }
      }
    },
    [captureCompositeFrameAsync]
  );

  const captureQtdBaseline = useCallback(() => {
    const qtdTarget = findBoletaRoi(sensorSlotsRef.current, 'qtd');
    if (!qtdTarget) {
      notify('Marque primeiro a máscara QTD no botão ROI da tela da boleta.', 'warn');
      return false;
    }
    const video = getVideoForBoletaSlot(qtdTarget.slot.slot);
    if (!video) {
      notify(`Conecte a Tela ${qtdTarget.slot.slot} (${qtdTarget.slot.name}) para capturar a base zerado.`, 'warn');
      return false;
    }
    const cap = extractVideoRoiImageData(video, qtdTarget.roi);
    if (!cap) {
      notify('Não foi possível capturar o frame da linha Qtd.', 'err');
      return false;
    }
    if (isLikelyWhiteOccludedFrame(cap.imageData)) {
      notify('A boleta está coberta por uma janela clara. Deixe a boleta visível e tente novamente.', 'warn');
      return false;
    }
    qtdBaselineRef.current = {
      width: cap.width,
      height: cap.height,
      data: new Uint8ClampedArray(cap.imageData.data),
    };
    setHasBaseline(true);
    setOcrOccluded(false);
    notify('Base ZERADO capturada! Leituras em aberto ficam instantâneas e com 0 tokens.', 'ok');
    return true;
  }, [getVideoForBoletaSlot, notify]);

  const readLocalOcrOnce = useCallback(async () => {
    if (readingInFlightRef.current) return;
    const slots = sensorSlotsRef.current;
    const qtdTarget = findBoletaRoi(slots, 'qtd');
    if (!qtdTarget) {
      setAiError('Modo OCR Local: marque a máscara QTD na tela da boleta (botão ROI).');
      return;
    }
    const qtdVideo = getVideoForBoletaSlot(qtdTarget.slot.slot);
    if (!qtdVideo) return;
    if (qtdVideo.paused) {
      void qtdVideo.play().catch(() => undefined);
    }

    readingInFlightRef.current = true;
    setAiReading(true);
    try {
      const worker = getOrCreateOcrWorker();
      const ws = workspaceRef.current;
      const opKey = activeOpKeyRef.current;
      const activeOp = opKey ? ws.operacionais?.[opKey] ?? null : null;
      const cur = trackedRef.current;
      let activeAsset =
        (cur.inPosition && cur.ativoBase ? cur.ativoBase : null) ||
        ocrAssetRef.current ||
        ws.ativos?.[0]?.ticker ||
        'WDO';
      const nowMs = Date.now();
      const iso = nowIso();

      // Read directly from each <video> element's ROI pixels instead of copying full 1080p/1440p frames every tick!
      const raTarget = findBoletaRoi(slots, 'res_aberto');
      const rdTarget = findBoletaRoi(slots, 'res_dia');
      const medTarget = findBoletaRoi(slots, 'medio');
      const baTarget = findBoletaRoi(slots, 'bid_ask');
      const ultimoTarget = findBoletaRoi(slots, 'ultimo');

      const getSlotVideo = (slotNum: 1 | 2 | 3 | 4 | undefined): OcrFrameSource | null => {
        if (slotNum == null) return null;
        return getVideoForBoletaSlot(slotNum);
      };

      const qtdSource = getSlotVideo(qtdTarget.slot.slot) ?? qtdVideo;
      const raSource = getSlotVideo(raTarget?.slot.slot);
      const rdSource = getSlotVideo(rdTarget?.slot.slot);
      const medSource = getSlotVideo(medTarget?.slot.slot);
      const baSource = getSlotVideo(baTarget?.slot.slot);
      const ultimoSource = getSlotVideo(ultimoTarget?.slot.slot);

      const preferReplayRtd = /replay|sim/i.test(ws.name || '') || modeRef.current === 'TREINO';
      const rtdFresh =
        rtdEnabledRef.current &&
        rtdLatestPayloadRef.current != null &&
        nowMs - rtdLastOkMsRef.current < 1800;
      const rtdSel = rtdFresh
        ? selectRtdQuoteForAsset(rtdLatestPayloadRef.current, activeAsset, preferReplayRtd)
        : null;
      const rtdHasPrice = rtdSel?.quote.ult != null && Number.isFinite(rtdSel.quote.ult) && rtdSel.quote.ult > 0;
      // Skip slow Bid/Ask OCR whenever BOTH Res. Aberto and Médio ROIs are calibrated (only runs as fallback if raOut misses)
      const shouldReadBidAskInPos =
        Boolean(baTarget && baSource) && (!raTarget || !medTarget);
      const fastLastPass = Boolean(raTarget && medTarget);

      // While ALREADY in position, run Qtd + Res. Aberto + Médio (+ optional fast LAST / throttled Bid-Ask)
      // in ONE SINGLE parallel batch so we cut per-cycle latency by ~50-60% (critical for Profit One & fast wicks!).
      let qtdRes: Awaited<ReturnType<LocalOcrWorker['readQtd']>>;
      let preRaOut: { value: number | null; raw: string } | null = null;
      let preMedOut: { value: number | null; raw: string } | null = null;
      let preBaOut: { bid: number | null; ask: number | null; raw: string } | null = null;
      let preUltimoOut: { value: number | null; raw: string } | null = null;

      if (cur.inPosition) {
        // Yield a macrotask between WASM OCR reads so Windows mouse & Profit Pro clicks NEVER stutter during a trade!
        const yieldFrame = () => new Promise<void>((resolve) => window.setTimeout(resolve, 16));
        qtdRes = await worker.readQtd(qtdSource, qtdTarget.roi, qtdBaselineRef.current, false);
        await yieldFrame();
        preRaOut =
          raTarget && raSource
            ? await worker.readMoney(raSource, raTarget.roi)
            : { value: null, raw: '' };
        await yieldFrame();
        preMedOut =
          medTarget && medSource
            ? await worker.readPrice(medSource, medTarget.roi, activeAsset)
            : { value: null, raw: '' };
        if (shouldReadBidAskInPos && baTarget && baSource) {
          await yieldFrame();
          preBaOut = await worker.readBidAsk(baSource, baTarget.roi, activeAsset);
        } else {
          preBaOut = { bid: null, ask: null, raw: '' };
        }
        if (!rtdHasPrice && !fastLastPass && ultimoTarget && ultimoSource) {
          await yieldFrame();
          preUltimoOut = await worker.readPrice(ultimoSource, ultimoTarget.roi, activeAsset, false);
        } else {
          preUltimoOut = { value: null, raw: '' };
        }
      } else {
        // Ultra-light idle pre-check (<0.2ms, 0% OCR CPU when clearly flat and baseline already learned)
        const flatCap = qtdBaselineRef.current ? extractVideoRoiImageData(qtdSource, qtdTarget.roi) : null;
        const flatOcc =
          flatCap && qtdBaselineRef.current
            ? isBoletaRowOccludedBuffer(flatCap.imageData, qtdBaselineRef.current)
            : null;
        const flatSig =
          flatCap && !(flatOcc && flatOcc.occluded)
            ? detectQtdOpenSignal(flatCap.imageData, qtdBaselineRef.current)
            : null;
        if (flatSig && !flatSig.inPosition && !(flatOcc && flatOcc.occluded)) {
          qtdRes = { state: 'ZERADO', qty: 0, raw: '-', diffRatio: flatOcc?.ratioFull ?? 0, pillSide: null };
        } else {
          // Flat -> opening: allow color+digit fallback (crucial for tight dark-green/red Profit pills)
          qtdRes = await worker.readQtd(qtdSource, qtdTarget.roi, qtdBaselineRef.current, true);
        }
      }

      setLastQtdRaw(qtdRes.raw || qtdRes.state);

      if (qtdRes.state === 'OCCLUDED') {
        lastOcclusionMsRef.current = nowMs;
        if (!cur.inPosition) {
          setOcrOccluded(true);
          setAiError(null);
          return;
        }
        // While in position, don't stall forever on transient OCCLUDED — check Res. Aberto AND Médio.
        // When the trader zeroes out, Profit clears Res. Aberto ("—", null) and Médio ("—", null),
        // so both blank (or Res. Aberto == 0) confirms the position is actually flat!
        const fallbackRa = preRaOut ?? (raTarget && raSource ? await worker.readMoney(raSource, raTarget.roi) : null);
        const fallbackMedBlank = Boolean(medTarget && medSource) && preMedOut?.value == null;
        const raZero = fallbackRa?.value != null && Math.abs(fallbackRa.value) < 0.05;
        const bothBlank = Boolean(raTarget && raSource) && fallbackRa?.value == null && fallbackMedBlank;
        if (!raZero && !bothBlank) {
          setOcrOccluded(true);
          setAiError(null);
          return;
        }
        setOcrOccluded(false);
        qtdRes = { ...qtdRes, state: 'ZERADO', qty: 0, raw: 'OCCLUDED_FLAT' };
      } else {
        setOcrOccluded(false);
      }

      // Auto-learn ZERADO baseline only after any auto-minimize finished and never from a bright white window
      if (
        !qtdBaselineRef.current &&
        !cur.inPosition &&
        qtdRes.state === 'ZERADO' &&
        Date.now() >= sessionUnoccludedAtMsRef.current
      ) {
        const cap = extractVideoRoiImageData(qtdSource, qtdTarget.roi);
        if (cap && !isLikelyWhiteOccludedFrame(cap.imageData)) {
          qtdBaselineRef.current = {
            width: cap.width,
            height: cap.height,
            data: new Uint8ClampedArray(cap.imageData.data),
          };
          setHasBaseline(true);
        }
      }

      const isOpenQtd = qtdRes.state === 'COMPRA' || qtdRes.state === 'VENDA';
      let emPosicao = isOpenQtd;
      let closeDebounceNeeded = 2;
      let raRes: { value: number | null; raw: string } = { value: null, raw: '' };
      let precoMedio: number | null = null;
      let precoAtual: number | null = null;
      let lastPriceSource: LiveLastPriceSource = 'NONE';
      let openFeeSample: number | null = null;
      let resDiaAntes: number | null = null;
      let rdAntesFonte: string | null = null;
      let resDiaDepois: number | null = null;

      let tickWindowBounds: { min: number; max: number } | null = null;

      if (isOpenQtd && qtdRes.qty && qtdRes.qty > 0) {
        let raOut: { value: number | null; raw: string };
        let medOut: { value: number | null; raw: string };
        let baOut: { bid: number | null; ask: number | null; raw: string };
        let ultimoOut: { value: number | null; raw: string };

        if (preRaOut && preMedOut && preBaOut && preUltimoOut) {
          raOut = preRaOut;
          medOut = preMedOut;
          baOut = preBaOut;
          ultimoOut = preUltimoOut;
          // If Res. Aberto OCR missed on this frame and we skipped Bid/Ask, grab Bid/Ask as fallback
          if (raOut.value == null && !shouldReadBidAskInPos && baTarget && baSource) {
            baOut = await worker.readBidAsk(baSource, baTarget.roi, activeAsset);
          }
        } else {
          // Opening frame (flat -> open): run Res. Aberto, Médio, Bid/Ask, and optional fast LAST in parallel
          const [raO, medO, baO, ultO] = await Promise.all([
            raTarget && raSource
              ? worker.readMoney(raSource, raTarget.roi)
              : Promise.resolve<{ value: number | null; raw: string }>({ value: null, raw: '' }),
            medTarget && medSource
              ? worker.readPrice(medSource, medTarget.roi, activeAsset)
              : Promise.resolve<{ value: number | null; raw: string }>({ value: null, raw: '' }),
            baTarget && baSource
              ? worker.readBidAsk(baSource, baTarget.roi, activeAsset)
              : Promise.resolve<{ bid: number | null; ask: number | null; raw: string }>({ bid: null, ask: null, raw: '' }),
            !rtdHasPrice && ultimoTarget && ultimoSource
              ? worker.readPrice(ultimoSource, ultimoTarget.roi, activeAsset, fastLastPass)
              : Promise.resolve<{ value: number | null; raw: string }>({ value: null, raw: '' }),
          ]);
          raOut = raO;
          medOut = medO;
          baOut = baO;
          ultimoOut = ultO;
        }

        raRes = raOut;
        if (medOut.value != null) {
          const matchedAsset =
            !cur.inPosition && !isPlausiblePrice(medOut.value, activeAsset, cur.precoEntrada)
              ? resolveMatchedAssetForPrice(
                  medOut.value,
                  activeAsset,
                  (ws.ativos ?? []).map((a) => a.ticker)
                )
              : null;
          if (matchedAsset) {
            activeAsset = matchedAsset;
            precoMedio = medOut.value;
          } else if (isPlausiblePrice(medOut.value, activeAsset, cur.precoEntrada)) {
            precoMedio = medOut.value;
          }
        }

        // Cross-ROI guard: when flat, reject phantom Qtd reads (e.g. browser window grazing Qtd)
        // unless sibling boleta ROIs corroborate a real open position (valid Médio, non-zero RA, or explicit pill + readable RA).
        const hasExplicitQtdSide =
          (qtdRes.state === 'COMPRA' || qtdRes.state === 'VENDA') &&
          Boolean(qtdRes.raw) &&
          !qtdRes.raw.endsWith('*');
        if (
          !cur.inPosition &&
          shouldRejectUnconfirmedOcrOpen({
            hasMedioRoi: Boolean(medTarget && medSource),
            hasResAbertoRoi: Boolean(raTarget && raSource),
            precoMedio,
            resAberto: raRes.value,
            hasExplicitQtdSide,
            pillSide: qtdRes.pillSide,
          })
        ) {
          if (medOut.value == null && raOut.value == null) {
            lastOcclusionMsRef.current = nowMs;
            setOcrOccluded(true);
          }
          setAiError(null);
          return;
        }

        // Cross-ROI flat override while already in position:
        // If the colored position pill is GONE AND both Médio and Res. Aberto are empty/zero,
        // the boleta is actually ZERADO (OCR misread the '-' dash as a digit) — close cleanly instead of sticking open!
        const allOpenSignalsGone =
          cur.inPosition &&
          qtdRes.pillSide === null &&
          Boolean(medTarget && medSource) &&
          medOut.value == null &&
          Boolean(raTarget && raSource) &&
          (raOut.value == null || Math.abs(raOut.value) < 0.05);

        if (allOpenSignalsGone) {
          emPosicao = false;
          closeDebounceNeeded = 2;
          const rdClose =
            rdTarget && rdSource
              ? await worker.readMoney(rdSource, rdTarget.roi)
              : { value: null, raw: '' };
          if (rdClose.value != null) {
            resDiaDepois = rdClose.value;
            setLiveResDia(rdClose.value);
            flatRdHistRef.current = [...flatRdHistRef.current.slice(-29), { ms: nowMs, value: rdClose.value }];
          }
        } else {
          const sideForCalc = qtdRes.state === 'COMPRA' || qtdRes.state === 'VENDA' ? qtdRes.state : cur.lado;
          const medioForCalc = precoMedio ?? cur.precoEntrada;
          const rtdDirectLast =
            rtdSel?.quote.ult != null &&
            isPlausiblePrice(rtdSel.quote.ult, activeAsset, medioForCalc ?? cur.lastPrecoAtual)
              ? rtdSel.quote.ult
              : null;
          const ocrDirectLast =
            ultimoOut.value != null &&
            isPlausiblePrice(ultimoOut.value, activeAsset, medioForCalc ?? cur.lastPrecoAtual)
              ? ultimoOut.value
              : null;
          const directLast = rtdDirectLast ?? ocrDirectLast;
          const directTrusted = rtdDirectLast != null;
          const effBid = baOut.bid ?? (rtdSel?.quote.ocp != null ? rtdSel.quote.ocp : null);
          const effAsk = baOut.ask ?? (rtdSel?.quote.ovd != null ? rtdSel.quote.ovd : null);

          if (rtdDirectLast != null) {
            const boundsSinceMs = !cur.inPosition
              ? nowMs - 1800
              : Math.max(cur.startedMs ?? nowMs - 1800, (lastOcrPollMsRef.current || nowMs - 600) - 150);
            const winBounds = getRtdPriceBoundsInWindow({
              history: rtdTickHistoryRef.current,
              sinceMs: boundsSinceMs,
              quote: rtdSel?.quote,
              refPrice: medioForCalc ?? cur.lastPrecoAtual ?? rtdDirectLast,
              maxDelta: activeAsset === 'WIN' || activeAsset === 'IND' ? 1200 : 45,
            });
            if (winBounds) {
              tickWindowBounds = { min: winBounds.min, max: winBounds.max };
            }
          }

          // On the exact frame Qtd changes (partial exit or scale-in), Profit Pro repaints Qtd, Médio
          // (break-even shift), and Res. Aberto asynchronously. Skip inferLastPriceFromBoleta on that
          // transition frame so a shifted break-even Médio never creates a fake MEN/MEP spike!
          const qtyChangedOnFrame =
            cur.inPosition &&
            cur.currentContratos != null &&
            qtdRes.qty != null &&
            qtdRes.qty !== cur.currentContratos;
          const rawPLast = qtyChangedOnFrame
            ? null
            : inferLastPriceFromBoleta({
                curMedio: medioForCalc,
                resAberto: raRes.value,
                qty: qtdRes.qty,
                side: sideForCalc,
                bid: effBid,
                ask: effAsk,
                ativo: activeAsset,
                ws,
                feeCtHint: priorFeeCtRef.current,
                openFeeSamples: cur.openFeeSamples,
              });
          const tickForGuard = getTickSize(ws, activeAsset) ?? 0.5;
          const maxBoletaStep = activeAsset === 'WIN' || activeAsset === 'IND' ? 250 : Math.max(tickForGuard * 20, 10);
          const pLast =
            rawPLast != null &&
            Number.isFinite(rawPLast) &&
            (directLast == null || Math.abs(rawPLast - directLast) <= Math.max(tickForGuard * 4, 2)) &&
            (cur.lastPrecoAtual == null || Math.abs(rawPLast - cur.lastPrecoAtual) <= maxBoletaStep)
              ? rawPLast
              : null;
          const resolvedLast = resolveLiveLastPrice({
            directLast,
            directTrusted,
            boletaLast: pLast,
            bid: effBid,
            ask: effAsk,
            side: sideForCalc,
            refPrice: medioForCalc ?? cur.precoEntrada,
            lastValidPrice: cur.lastPrecoAtual,
            ativo: activeAsset,
            ws,
          });
          precoAtual = resolvedLast.price;
          lastPriceSource = resolvedLast.source;

        // Dual-source wick fusion (merges pre-LAST boleta math + RTD/LAST feed + 60–200 Hz zero-drop samples):
        // When both boleta-inferred P_Last (from Res. Aberto + Médio) and directLast agree within 2 ticks,
        // both represent actual traded B3 prints within the same ~100ms frame — feed both into min/max bounds!
        if (
          pLast != null &&
          directLast != null &&
          Number.isFinite(pLast) &&
          Number.isFinite(directLast)
        ) {
          const tick = getTickSize(ws, activeAsset) ?? 0.5;
          if (Math.abs(pLast - directLast) <= tick * 2 + 1e-6) {
            const pairMin = Math.min(pLast, directLast);
            const pairMax = Math.max(pLast, directLast);
            tickWindowBounds = tickWindowBounds
              ? {
                  min: Math.min(tickWindowBounds.min, pairMin),
                  max: Math.max(tickWindowBounds.max, pairMax),
                }
              : { min: pairMin, max: pairMax };
          }
        }

        // Fuse high-frequency zero-drop LAST samples collected between slow OCR cycles (Browser 60 FPS / Windows 160 Hz)
        const hfWinStart = Math.max(
          cur.startedMs ?? nowMs - 2500,
          lastOcrPollMsRef.current > 0 ? lastOcrPollMsRef.current - 150 : nowMs - 2000
        );
        const hfLastInWin = hfSamplesRef.current.ultimo.filter((s) => s.tsMs >= hfWinStart && s.tsMs <= nowMs + 50);
        if (hfLastInWin.length > 0) {
          const refPx = medioForCalc ?? cur.precoEntrada ?? precoAtual;
          const validHfPrices = filterPlausibleHighFreqPrices({
            samples: hfLastInWin,
            ativoBase: activeAsset,
            refPrice: refPx,
            workspace: ws,
          });
          if (validHfPrices.length > 0) {
            const hfMin = Math.min(...validHfPrices);
            const hfMax = Math.max(...validHfPrices);
            tickWindowBounds = tickWindowBounds
              ? {
                  min: Math.min(tickWindowBounds.min, hfMin),
                  max: Math.max(tickWindowBounds.max, hfMax),
                }
              : { min: hfMin, max: hfMax };
          }
        }

        // Estimate Profit's embedded fee per contract ONLY before any partial exit
        if (!cur.hadPartial && raRes.value != null) {
          openFeeSample = estimateOpenProfitFeeCt({
            resAberto: raRes.value,
            qty: qtdRes.qty,
            medio: medioForCalc,
            directLast,
            bid: effBid,
            ask: effAsk,
            side: sideForCalc,
            ativo: activeAsset,
            ws,
            priorFeeCt: priorFeeCtRef.current,
          });
        }

          if (!cur.inPosition || cur.resDiaAntes == null) {
            const pre = pickPreEntryResDia(flatRdHistRef.current, nowMs, lastClosedTradeMsRef.current);
            if (pre.value != null) {
              resDiaAntes = pre.value;
              rdAntesFonte = pre.source;
            }
          }
        }
      } else if (!isOpenQtd && cur.inPosition) {
        const raCheck =
          preRaOut ??
          (raTarget && raSource
            ? await worker.readMoney(raSource, raTarget.roi)
            : { value: null, raw: '' });
        raRes = raCheck;
        const medBlank = !medTarget || !medSource || preMedOut?.value == null;
        const raFlat = raRes.value == null || Math.abs(raRes.value) < 0.05;
        const unknownLooksFlat =
          qtdRes.state === 'UNKNOWN' &&
          qtdRes.pillSide === null &&
          ((raRes.value != null && Math.abs(raRes.value) < 0.05) || (raRes.value == null && medBlank));

        if (qtdRes.state === 'UNKNOWN' && !unknownLooksFlat) {
          // Ambiguous OCR frame with active pill or non-zero Res. Aberto: hold position safely
          emPosicao = true;
        } else {
          // Confirmed flat or blank UNKNOWN with no pill & zero/blank RA/Médio: read Res. do Dia and close cleanly
          emPosicao = false;
          const rdClose =
            rdTarget && rdSource
              ? await worker.readMoney(rdSource, rdTarget.roi)
              : { value: null, raw: '' };
          if (qtdRes.state === 'ZERADO' && raFlat && medBlank) {
            // Triple confirmation (Qtd ZERADO + Res. Aberto blank/zero + Médio blank): instant 1-read close for fast scalps/replays!
            closeDebounceNeeded = 1;
          } else if (raRes.value != null) {
            closeDebounceNeeded = Math.abs(raRes.value) < 0.05 ? 2 : 3;
          } else {
            closeDebounceNeeded = 2;
          }
          if (rdClose.value != null) {
            const safeRd =
              raRes.value != null && Math.abs(raRes.value) >= 0.05
                ? roundHalfUp(rdClose.value - raRes.value, 2)
                : rdClose.value;
            resDiaDepois = safeRd;
            setLiveResDia(safeRd);
            flatRdHistRef.current = [...flatRdHistRef.current.slice(-29), { ms: nowMs, value: safeRd }];
          }
        }
      } else {
        // Flat state: keep rolling Res. do Dia baseline every 2.8s (avoid hammering OCR every 450ms when flat or blank)
        const shouldReadRdFlat =
          qtdRes.state === 'ZERADO' &&
          rdTarget &&
          rdSource &&
          nowMs - lastRdReadMsRef.current >= 2800;
        if (shouldReadRdFlat && rdTarget && rdSource) {
          lastRdReadMsRef.current = nowMs;
          const rdFlat = await worker.readMoney(rdSource, rdTarget.roi);
          if (rdFlat.value != null) {
            setLiveResDia(rdFlat.value);
            const nextHist = [...flatRdHistRef.current.slice(-29), { ms: nowMs, value: rdFlat.value }];
            flatRdHistRef.current = nextHist;
            const missed = detectMissedScalpByResDia({
              history: nextHist,
              lastTradeClosedMs: Math.max(lastClosedTradeMsRef.current ?? 0, lastRecoveredTradeMsRef.current),
              lastOcclusionMs: lastOcclusionMsRef.current,
              nowMs,
            });
            if (missed) {
              lastRecoveredTradeMsRef.current = nowMs;
              const startIso = new Date(missed.startedMs).toISOString().slice(0, 19);
              const endIso = new Date(missed.endedMs).toISOString().slice(0, 19);
              const durSec = Math.max(1, Math.round((missed.endedMs - missed.startedMs) / 1000));
              const recObs = `Scalp recuperado automaticamente via Δ Res. do Dia após oclusão (${formatMoney(missed.resDiaAntes, ws.currency_symbol)} → ${formatMoney(missed.resDiaDepois, ws.currency_symbol)}). Revise lado/qtd/pontos pelo relatório do Profit.`;
              void onCreateOperation({
                id: makeSafeId('op'),
                workspaceId: ws.id,
                kind: 'EXECUTADA',
                mode: modeRef.current,
                operacional: activeOpKeyRef.current || null,
                started_at: startIso,
                ended_at: endIso,
                origem: 'RECUPERADO_RES_DIA',
                nota: recObs,
                corretora: {
                  ativo: activeAsset,
                  ativo_base: activeAsset,
                  opened_at: startIso,
                  closed_at: endIso,
                  delta_res_dia: missed.deltaResDia,
                  res_bruto: missed.deltaResDia,
                  res_liquido: missed.deltaResDia,
                },
              }).then((created) => {
                if (created) {
                  pushFeed('sistema', `Operação recuperada via Δ Res. do Dia (${formatMoney(missed.deltaResDia, ws.currency_symbol)}). Revise em Replays.`);
                  notify(`Scalp recuperado (${formatMoney(missed.deltaResDia, ws.currency_symbol)})!`, 'ok');
                }
              });
            }
          }
        }
      }

      const lastTag =
        lastPriceSource === 'DIRECT_CONFIRMED'
          ? '✓'
          : lastPriceSource === 'DIRECT_LAST'
            ? '*'
            : '';
      const obsParts: string[] = [
        `Qtd=${qtdRes.raw || qtdRes.state}`,
        raRes.value != null ? `RA=${formatMoney(raRes.value, ws.currency_symbol)}` : '',
        precoMedio != null ? `Méd=${precoMedio}` : '',
        precoAtual != null ? `Last=${precoAtual}${lastTag}` : '',
      ].filter(Boolean);

      // High-frequency Res. Aberto (R$) min/max observed between main OCR cycles (filtered against spikes & sign-flips)
      let hfRaMin: number | null = null;
      let hfRaMax: number | null = null;
      if (emPosicao && !cur.hadPartial) {
        const hfRaWinStart = Math.max(
          cur.startedMs ?? nowMs - 2500,
          lastOcrPollMsRef.current > 0 ? lastOcrPollMsRef.current - 150 : nowMs - 2000
        );
        const hfRaInWin = hfSamplesRef.current.res_aberto
          .filter((s) => s.tsMs >= hfRaWinStart && s.tsMs <= nowMs + 50 && Number.isFinite(s.value));
        if (hfRaInWin.length > 0) {
          const validHfRa = filterPlausibleHighFreqMoney({
            samples: hfRaInWin,
            maxContratos: cur.maxContratos ?? (qtdRes.qty || 1),
            ativoBase: activeAsset,
            workspace: ws,
            refMoney: raRes.value ?? cur.lastResultadoAberto ?? null,
          });
          if (validHfRa.length > 0) {
            hfRaMin = Math.min(...validHfRa);
            hfRaMax = Math.max(...validHfRa);
          }
        }
      }

      const snapshot: ScreenSnapshot = {
        em_posicao: emPosicao,
        ativo: activeAsset,
        ativo_base: activeAsset,
        lado:
          qtdRes.state === 'COMPRA' || qtdRes.state === 'VENDA'
            ? qtdRes.state
            : emPosicao
              ? cur.lado
              : null,
        contratos: qtdRes.qty && qtdRes.qty > 0 ? qtdRes.qty : emPosicao ? cur.currentContratos : 0,
        preco_medio: precoMedio,
        preco_atual: precoAtual,
        preco_atual_direto:
          lastPriceSource === 'DIRECT_CONFIRMED' || lastPriceSource === 'DIRECT_LAST',
        preco_atual_book_fallback: lastPriceSource === 'BOOK_FALLBACK',
        preco_min_janela: tickWindowBounds?.min ?? null,
        preco_max_janela: tickWindowBounds?.max ?? null,
        res_aberto_min_janela: hfRaMin,
        res_aberto_max_janela: hfRaMax,
        pontos_abertos: null,
        resultado_aberto: emPosicao ? raRes.value : 0,
        observacao_ia: obsParts.join(' · '),
        confianca: isOpenQtd || qtdRes.state === 'ZERADO' ? 'ALTA' : 'MEDIA',
        source: 'OCR_LOCAL',
        open_fee_sample: openFeeSample,
        res_dia_antes: resDiaAntes,
        res_dia_depois: resDiaDepois,
        rd_antes_fonte: rdAntesFonte,
      };
      lastOcrPollMsRef.current = nowMs;

      setAiError(null);
      const prevStateForKf = trackedRef.current;
      let effectiveSnapshot = snapshot;
      if (!prevStateForKf.inPosition) {
        const gateRes = evaluateInitialFlatGate(
          sessionFlatGateRef.current,
          snapshot.em_posicao,
          snapshot.lado
        );
        sessionFlatGateRef.current = gateRes.nextGate;
        if (snapshot.em_posicao && !gateRes.allowOpen) {
          effectiveSnapshot = { ...snapshot, em_posicao: false };
        }
      }
      const step = applyScreenSnapshot(prevStateForKf, effectiveSnapshot, {
        nowMs,
        nowIso: iso,
        workspace: ws,
        mode: modeRef.current,
        activeOpKey: opKey || null,
        activeOperacional: activeOp,
        closeDebounceNeeded,
        priorFeeCt: priorFeeCtRef.current,
      });

      trackedRef.current = step.nextState;
      setTracked(step.nextState);

      // Zero-token local keyframe capture (privacy-masked multi-screen composite)
      captureLiveKeyframesForStep(prevStateForKf, step.nextState, step.opened, Boolean(step.closedDraft), nowMs, iso);

      const contractsReduced =
        prevStateForKf.inPosition &&
        step.nextState.inPosition &&
        (prevStateForKf.currentContratos ?? 0) > (step.nextState.currentContratos ?? 0);
      const shouldCancelPendingLot =
        Boolean(step.closedDraft) || !step.nextState.inPosition || contractsReduced;

      if (shouldCancelPendingLot && pendingLotSpeechRef.current?.timer != null) {
        window.clearTimeout(pendingLotSpeechRef.current.timer);
        pendingLotSpeechRef.current = null;
      }

      if (step.events.length > 0) {
        setFeed((prev) => [...prev.slice(-90), ...step.events].slice(-100));
        if (voiceEnabledRef.current) {
          const iaEvents = step.events.filter((e) => e.role === 'ia');
          if (step.opened) {
            if (pendingLotSpeechRef.current?.timer != null) {
              window.clearTimeout(pendingLotSpeechRef.current.timer);
              pendingLotSpeechRef.current = null;
            }
            const shortEntry = formatShortEntrySpeech({
              lado: step.nextState.lado,
              contratos: step.nextState.currentContratos,
              ativoBase: step.nextState.ativoBase || step.nextState.ativo,
              pergunta: activeOp?.perguntas?.entrada_tecnica,
              ritmo: activeOp?.ritmo_voz_gestao,
            });
            if (shortEntry) speakPtBr(shortEntry, { interrupt: true });
          } else if (iaEvents.length > 0 && !shouldCancelPendingLot) {
            const lotParsed =
              iaEvents.length === 1 ? parseLotAdditionEvent(iaEvents[0].text) : null;
            if (lotParsed) {
              const prevPending = pendingLotSpeechRef.current;
              if (prevPending?.timer != null) {
                window.clearTimeout(prevPending.timer);
              }
              const mergedFrom = prevPending ? prevPending.from : lotParsed.from;
              const timer = window.setTimeout(() => {
                const curPending = pendingLotSpeechRef.current;
                pendingLotSpeechRef.current = null;
                if (curPending && voiceEnabledRef.current && trackedRef.current.inPosition) {
                  // Interrupt cleanly so rapid lot additions never pile up old speech
                  speakPtBr(
                    buildCoalescedLotSpeech(curPending.from, curPending.to, curPending.total),
                    { interrupt: true }
                  );
                }
              }, 450);
              pendingLotSpeechRef.current = {
                from: mergedFrom,
                to: lotParsed.to,
                total: lotParsed.total,
                timer,
              };
            } else {
              if (pendingLotSpeechRef.current?.timer != null) {
                window.clearTimeout(pendingLotSpeechRef.current.timer);
                pendingLotSpeechRef.current = null;
              }
              const spoken = iaEvents.map((e) => e.text).join('. ');
              if (spoken) speakPtBr(spoken, { interrupt: true });
            }
          }
        }
      }

      if (step.opened) {
        // Clear any stale high-frequency samples from before this trade opened
        hfSamplesRef.current = { ultimo: [], res_aberto: [] };
        // Snapshot Profit Pro RTD market context right at entry for zero-token Ficha Técnica auto-fill
        tradeEntryRtdPayloadRef.current =
          rtdEnabledRef.current && nowMs - rtdLastOkMsRef.current < 2500
            ? rtdLatestPayloadRef.current
            : null;
        // Camada 2: Capture [ANTES] snapshot of Relatório de Performance -> Operações table right at trade open
        const relTargetOpen = findBoletaRoi(sensorSlotsRef.current, 'relatorio_ops');
        const relVideoOpen = relTargetOpen ? getVideoForBoletaSlot(relTargetOpen.slot.slot) : null;
        reportBeforeCropRef.current =
          relTargetOpen && relVideoOpen
            ? cropRoiFromVideo(relVideoOpen, relTargetOpen.roi, relTargetOpen.slot.rois, 1500, 0.9)
            : null;
        // If a previous trade was still in its 10s post-answer recording tail, flush & save it cleanly first!
        if (pendingPostTradeRef.current) {
          await finalizePendingPostTrade();
        }
        const { started, preRollSec } = startAutoRecorder();
        if (started) {
          const preTag = preRollSec > 0 ? ` · pré-roll ${preRollSec}s` : '';
          pushFeed(
            'sistema',
            `Gravando operação (${describeMultiScreenLayout(screensRef.current.length)}${preTag}).`
          );
        }
      }

      if (step.closedDraft) {
        // Immediately isolate Res. do Dia baseline for any fast back-to-back next trade:
        // discard all pre-trade-close flat readings so Trade N+1 never inherits Trade N's pre-entry Res. Dia!
        lastClosedTradeMsRef.current = nowMs;
        const closedRd = resDiaDepois ?? prevStateForKf.resDiaDepois ?? null;
        flatRdHistRef.current =
          closedRd != null && Number.isFinite(closedRd) ? [{ ms: nowMs, value: closedRd }] : [];

        const rtdPayloadForFicha =
          tradeEntryRtdPayloadRef.current ??
          (rtdEnabledRef.current && nowMs - rtdLastOkMsRef.current < 2500
            ? rtdLatestPayloadRef.current
            : null);
        tradeEntryRtdPayloadRef.current = null;
        const rtdFichaPatch = rtdPayloadForFicha
          ? deriveFichaFromRtd({
              payload: rtdPayloadForFicha,
              ativoBase: step.closedDraft.corretora?.ativo_base || activeAsset,
              lado:
                step.closedDraft.corretora?.lado === 'COMPRA' ||
                step.closedDraft.corretora?.lado === 'VENDA'
                  ? step.closedDraft.corretora.lado
                  : null,
              entryPrice: step.closedDraft.corretora?.preco_entrada ?? null,
              preferReplay: /replay|sim/i.test(ws.name || '') || modeRef.current === 'TREINO',
              workspace: ws,
            })
          : {};
        const draftToSave =
          Object.keys(rtdFichaPatch).length > 0
            ? {
                ...step.closedDraft,
                ficha: {
                  ...rtdFichaPatch,
                  ...(step.closedDraft.ficha ?? {}),
                },
              }
            : step.closedDraft;

        const dRd = draftToSave.corretora?.delta_res_dia;
        if (dRd != null) setLastDeltaResDia(dRd);
        const detCost = draftToSave.corretora?.profit_custo_detectado;
        const detQtd = draftToSave.corretora?.qtd ?? 0;
        const feeSrc = draftToSave.corretora?.fee_detect_source || '';
        if (
          detCost != null &&
          detQtd > 0 &&
          [
            'OPEN_RA_MEDIAN',
            'OPEN_RA_SINGLE',
            'EXACT_TICK_ZERO_FEE',
            'DEFAULT_FEE_SNAP',
            'WS_LEARNED_FEE',
            'FEE_RECOVERED_QTD',
          ].includes(feeSrc)
        ) {
          priorFeeCtRef.current = Number((detCost / detQtd).toFixed(4));
        }

        const closedBucket = tradeKeyframesRef.current;
        const closedPending = pendingKfEncodesRef.current.slice();
        tradeKfGenRef.current += 1;
        tradeKeyframesRef.current = [];
        pendingKfEncodesRef.current = [];
        savedMepPtsRef.current = null;
        savedMenPtsRef.current = null;
        setLiveKeyframeCount(0);
        setOpenTrade(null);

        const beforeReportCrop = reportBeforeCropRef.current;
        reportBeforeCropRef.current = null;
        hfSamplesRef.current = { ultimo: [], res_aberto: [] };

        // Persist closed trade asynchronously so Firestore network RTT (300-1200ms) NEVER blocks
        // the live OCR sensor from catching a back-to-back trade opening 1-2s later!
        void (async () => {
          try {
            if (closedPending.length > 0) {
              await Promise.allSettled(closedPending);
            }
            const framesToSave = selectBestAuditKeyframes(closedBucket, 6);
            const created = await onCreateOperation(draftToSave);
            if (created && framesToSave.length > 0) {
              void saveTradeKeyframes(created.id, framesToSave);
            }
            if (created) {
              // Keep recording + listening until 10s AFTER the trader answers the post-trade question!
              beginPostTradeWindow(created);
              pushFeed('sistema', 'Aguardando resposta pós-trade (gravação encerra 10s após sua resposta).');
              // Fire 3-Layer Official Profit MEP/MEN Audit asynchronously (Camada 1 UIA -> Camada 2 Visual Report Crop)
              void runPostTradeOfficialAudit(created, beforeReportCrop);
            }
            notify('Trade encerrado! Responda em voz alta — gravação encerra 10s após a resposta.', 'ok');
          } catch (saveErr) {
            console.error('Erro ao salvar operação encerrada:', saveErr);
            notify('Erro ao salvar operação no diário. Verifique sua conexão.', 'err');
          }
        })();
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Erro no OCR Local.');
    } finally {
      readingInFlightRef.current = false;
      setAiReading(false);
    }
  }, [
    beginPostTradeWindow,
    captureLiveKeyframesForStep,
    finalizePendingPostTrade,
    getOrCreateOcrWorker,
    getVideoForBoletaSlot,
    notify,
    onCreateOperation,
    onUpdateOperation,
    pushFeed,
    runPostTradeOfficialAudit,
    startAutoRecorder,
  ]);

  const triggerSingleRead = useCallback(() => {
    void readLocalOcrOnce();
  }, [readLocalOcrOnce]);

  // Balanced live sensor loop (browser fallback): DISABLED automatically when Desktop Capture-Only Lossless Mode is active!
  useEffect(() => {
    if (!sessionActive || !aiEnabled || screens.length === 0 || bundleModeActive) return;
    // Keep strictly 1 lightweight worker instead of spawning 2 parallel WASM workers so Profit Pro stays smooth
    void getOrCreateOcrWorker().ensureReady().catch(() => undefined);
    let cancelled = false;
    let timerId: number | null = null;
    const tick = async () => {
      if (cancelled || bundleModeActiveRef.current) return;
      if (sessionActiveRef.current && aiEnabledRef.current) {
        const t0 = performance.now();
        await readLocalOcrOnce();
        lastOcrCycleMsRef.current = performance.now() - t0;
      }
      if (!cancelled && !bundleModeActiveRef.current) {
        // Adaptive backpressure guarantees >=70% idle main thread so Windows mouse & Profit Pro never lag
        const dur = lastOcrCycleMsRef.current;
        const nextDelay = trackedRef.current.inPosition
          ? Math.max(950, Math.round(dur * 3))
          : Math.max(700, Math.round(dur * 2));
        timerId = window.setTimeout(() => void tick(), nextDelay);
      }
    };
    timerId = window.setTimeout(() => void tick(), 150);
    return () => {
      cancelled = true;
      if (timerId != null) window.clearTimeout(timerId);
    };
  }, [sessionActive, aiEnabled, screens.length, bundleModeActive, getOrCreateOcrWorker, readLocalOcrOnce]);

  // Persist Turbo 160 Hz toggle & monitor mapping preferences
  useEffect(() => {
    try {
      window.localStorage.setItem('dv_hf_turbo_enabled', hfTurboEnabled ? '1' : '0');
    } catch {
      // ignore
    }
  }, [hfTurboEnabled]);

  useEffect(() => {
    try {
      window.localStorage.setItem('dv_hf_monitor_map', JSON.stringify(hfMonitorMap));
    } catch {
      // ignore
    }
  }, [hfMonitorMap]);

  const recordHfDecodedSample = useCallback((sample: HighFreqDecodedSample) => {
    const arr = hfSamplesRef.current[sample.kind];
    const minKeepMs = trackedRef.current.inPosition
      ? Math.min(trackedRef.current.startedMs ?? sample.tsMs - 20_000, sample.tsMs - 15_000)
      : sample.tsMs - 15_000;
    const pruned = arr.length > 520 ? arr.filter((item) => item.tsMs >= minKeepMs).slice(-480) : arr;
    pruned.push(sample);
    hfSamplesRef.current[sample.kind] = pruned;
  }, []);

  const drainHighFreqQueue = useCallback(() => {
    if (hfDrainingRef.current) return;
    hfDrainingRef.current = true;
    void (async () => {
      try {
        const worker = getOrCreateOcrWorker();
        if (!worker.isReady()) return;
        while (sessionActiveRef.current && aiEnabledRef.current) {
          const item = hfQueueRef.current.shift();
          if (!item) break;
          const activeAsset = (ocrAssetRef.current || workspaceRef.current.ativos?.[0]?.ticker || 'WDO').trim();
          if (item.kind === 'ultimo') {
            const res = await worker.readPriceFromBuffer(item.buffer, activeAsset, item.hash);
            if (res.value != null) {
              recordHfDecodedSample({
                kind: 'ultimo',
                tsMs: item.tsMs,
                value: res.value,
                source: res.source,
                origin: item.source,
              });
            }
          } else {
            const res = await worker.readMoneyFromBuffer(item.buffer, item.hash);
            if (res.value != null) {
              recordHfDecodedSample({
                kind: 'res_aberto',
                tsMs: item.tsMs,
                value: res.value,
                source: res.source,
                origin: item.source,
              });
            }
          }
        }
      } catch {
        // Ignore transient background decode errors
      } finally {
        hfDrainingRef.current = false;
        if (hfQueueRef.current.length() > 0 && sessionActiveRef.current && aiEnabledRef.current) {
          window.setTimeout(() => drainHighFreqQueue(), 15);
        }
      }
    })();
  }, [getOrCreateOcrWorker, recordHfDecodedSample]);

  const ingestHighFreqBuffer = useCallback(
    (
      kind: HighFreqRoiKind,
      buffer: RgbaBuffer,
      hash: string,
      tsMs: number,
      origin: 'BROWSER_RVFC' | 'WINDOWS_GDI'
    ) => {
      const worker = ocrWorkerRef.current;
      if (worker) {
        const fast = worker.tryFastDecodeBuffer(kind, buffer, hash);
        if (fast) {
          recordHfDecodedSample({
            kind,
            tsMs,
            value: fast.value,
            source: fast.source,
            origin,
          });
          return;
        }
      }
      // Always enqueue while in position (zero-drop!); while flat, warm FastDigitReader every ~280ms
      const inPos = trackedRef.current.inPosition;
      if (!inPos && tsMs - hfLastFlatWarmupMsRef.current[kind] < 280) {
        return;
      }
      hfLastFlatWarmupMsRef.current[kind] = tsMs;
      const queued = hfQueueRef.current.enqueue(kind, buffer, hash, tsMs, origin);
      if (queued) {
        drainHighFreqQueue();
      }
    },
    [drainHighFreqQueue, recordHfDecodedSample]
  );

  // Browser 30-60 FPS zero-drop collector for LAST + Res. Aberto (skipped when Desktop Lossless Bundle Mode is active)
  useEffect(() => {
    if (!sessionActive || !aiEnabled || screens.length === 0 || bundleModeActive) {
      hfQueueRef.current.reset(true);
      hfLastBrowserHashRef.current = { ultimo: '', res_aberto: '' };
      return;
    }
    let cancelled = false;
    let rafId: number | null = null;
    const activeRvfcCleanups: Array<() => void> = [];
    const lastSampleMsByKind: Record<HighFreqRoiKind, number> = { ultimo: 0, res_aberto: 0 };

    const sampleKindFromVideo = (kind: HighFreqRoiKind) => {
      // Lightweight ~4 Hz sampling while IN POSITION, 0 Hz while flat; prioritize sub-ms FastDigitReader
      if (!trackedRef.current.inPosition) return;
      const nowPerf = performance.now();
      if (nowPerf - lastSampleMsByKind[kind] < 240) return;
      lastSampleMsByKind[kind] = nowPerf;
      if (hfTurboEnabledRef.current && bridgeReachableRef.current && hfActualHzRef.current >= 20) {
        return;
      }
      const target = findBoletaRoi(sensorSlotsRef.current, kind);
      if (!target) return;
      const vid = getVideoForBoletaSlot(target.slot.slot);
      if (!vid) return;
      const vw = vid.videoWidth;
      const vh = vid.videoHeight;
      const sx = Math.max(0, Math.floor(target.roi.x * vw));
      const sy = Math.max(0, Math.floor(target.roi.y * vh));
      const sw = Math.max(8, Math.min(vw - sx, Math.ceil(target.roi.w * vw)));
      const sh = Math.max(8, Math.min(vh - sy, Math.ceil(target.roi.h * vh)));

      let canvas = hfCropCanvasesRef.current[kind];
      if (!canvas) {
        canvas = document.createElement('canvas');
        hfCropCanvasesRef.current[kind] = canvas;
      }
      if (canvas.width !== sw || canvas.height !== sh) {
        canvas.width = sw;
        canvas.height = sh;
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(vid, sx, sy, sw, sh, 0, 0, sw, sh);
      const imgData = ctx.getImageData(0, 0, sw, sh);
      const buf: RgbaBuffer = { data: imgData.data, width: sw, height: sh };
      const hash = computeRoiChangeHash(buf, kind === 'res_aberto');
      if (hash && hash !== hfLastBrowserHashRef.current[kind]) {
        hfLastBrowserHashRef.current[kind] = hash;
        const worker = ocrWorkerRef.current;
        const tsNow = Date.now();
        if (worker) {
          const fast = worker.tryFastDecodeBuffer(kind, buf, hash);
          if (fast) {
            recordHfDecodedSample({
              kind,
              tsMs: tsNow,
              value: fast.value,
              source: fast.source,
              origin: 'BROWSER_RVFC',
            });
            return;
          }
        }
        // Only queue async Tesseract warmup when queue is nearly empty so live OCR never stalls
        if (hfQueueRef.current.length() < 3 && tsNow - hfLastFlatWarmupMsRef.current[kind] >= 750) {
          hfLastFlatWarmupMsRef.current[kind] = tsNow;
          const cloned: RgbaBuffer = {
            data: new Uint8ClampedArray(imgData.data),
            width: sw,
            height: sh,
          };
          ingestHighFreqBuffer(kind, cloned, hash, tsNow, 'BROWSER_RVFC');
        }
      }
    };

    const runPass = () => {
      if (cancelled) return;
      if (sessionActiveRef.current && aiEnabledRef.current) {
        sampleKindFromVideo('ultimo');
        sampleKindFromVideo('res_aberto');
      }
    };

    // Prefer requestVideoFrameCallback on the LAST / Res. Aberto video(s) for exact frame-synchronized 30-60 FPS capture
    const ultimoSlot = findBoletaRoi(sensorSlotsRef.current, 'ultimo')?.slot.slot;
    const raSlot = findBoletaRoi(sensorSlotsRef.current, 'res_aberto')?.slot.slot;
    const uniqueSlots = [...new Set([ultimoSlot, raSlot].filter((s): s is 1 | 2 | 3 | 4 => s != null))];

    let boundRvfc = false;
    for (const slotNum of uniqueSlots) {
      const vid = getVideoForBoletaSlot(slotNum) as (HTMLVideoElement & {
        requestVideoFrameCallback?: (cb: () => void) => number;
        cancelVideoFrameCallback?: (id: number) => void;
      }) | null;
      if (vid && typeof vid.requestVideoFrameCallback === 'function') {
        boundRvfc = true;
        let handle = 0;
        const onFrame = () => {
          if (cancelled) return;
          if (slotNum === ultimoSlot) sampleKindFromVideo('ultimo');
          if (slotNum === raSlot) sampleKindFromVideo('res_aberto');
          if (!cancelled && vid.requestVideoFrameCallback) {
            handle = vid.requestVideoFrameCallback(onFrame);
          }
        };
        handle = vid.requestVideoFrameCallback(onFrame);
        activeRvfcCleanups.push(() => {
          try {
            vid.cancelVideoFrameCallback?.(handle);
          } catch {
            // ignore
          }
        });
      }
    }

    if (!boundRvfc) {
      const onRaf = () => {
        if (cancelled) return;
        runPass();
        rafId = window.requestAnimationFrame(onRaf);
      };
      rafId = window.requestAnimationFrame(onRaf);
    }

    return () => {
      cancelled = true;
      if (rafId != null) window.cancelAnimationFrame(rafId);
      for (const cleanup of activeRvfcCleanups) cleanup();
    };
  }, [sessionActive, aiEnabled, screens.length, bundleModeActive, sensorSlots, getVideoForBoletaSlot, ingestHighFreqBuffer]);

  // Finalize post-trade recording/audio for a Desktop Bundle trade and attach it to the reconstructed Operation
  const finalizePendingBundleRecording = useCallback(async () => {
    const pending = pendingBundlePostTradeRef.current;
    if (!pending) return;
    pendingBundlePostTradeRef.current = null;
    setPostTradeTailActive(false);
    if (pending.fallbackTimer != null) window.clearTimeout(pending.fallbackTimer);

    const voiceRecEntry = localVoiceRecorderRef.current;
    localVoiceRecorderRef.current = null;
    const preEntryBlob = pendingPreEntryAudioRef.current;
    pendingPreEntryAudioRef.current = null;

    const recordedResult = hasActiveRecorder() ? await stopAutoRecorderAndGetBlobs() : null;
    const audioBlob = voiceRecEntry ? await stopAudioOnlyRecorder(voiceRecEntry) : null;
    const nativePinKey = nativeVideoPinKeyRef.current;
    if (nativePinKey) {
      nativeVideoPinKeyRef.current = null;
      setRecordingNow(false);
    }

    const createdOp = bundleCreatedOpMapRef.current.get(pending.bundleId);
    if (createdOp) {
      bundleCreatedOpMapRef.current.delete(pending.bundleId);
      if (nativePinKey) {
        const mp4Name = buildReplayFileName(createdOp).replace(/\.webm$/i, '_MOSAIC.mp4');
        void fetch(DEFAULT_NATIVE_VIDEO_FLUSH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tradeKey: nativePinKey,
            workspaceId: workspaceRef.current.id,
            opId: createdOp.id,
            fileName: mp4Name,
            flushMs: Date.now(),
          }),
        }).catch(() => {});
      }
      if (recordedResult && recordedResult.tracks.length > 0) {
        queueReplayUpload(createdOp, recordedResult.tracks, recordedResult.screenCount);
      }
      if (audioBlob || preEntryBlob) {
        enqueueIdleWhisperAudio(createdOp, audioBlob, undefined, undefined, {
          skipCooldown: true,
          preEntryBlob,
        });
      } else {
        enqueueBackgroundAiFicha(createdOp);
      }
      return;
    }

    if ((recordedResult && recordedResult.tracks.length > 0) || audioBlob || preEntryBlob || nativePinKey) {
      bundleRecordingsMapRef.current.set(pending.bundleId, {
        tracks: recordedResult?.tracks ?? [],
        screenCount: recordedResult?.screenCount ?? 0,
        audioBlob,
        preEntryBlob,
        nativeVideoPinKey: nativePinKey,
      });
    }
  }, [
    enqueueBackgroundAiFicha,
    enqueueIdleWhisperAudio,
    hasActiveRecorder,
    queueReplayUpload,
    stopAudioOnlyRecorder,
    stopAutoRecorderAndGetBlobs,
  ]);

  // Offline High-Precision Bundle Reconstructor: decodes 5-mask raw GDI frames strictly when IDLE (0% live CPU!)
  const drainSealedBundles = useCallback(
    async (forceNow = false) => {
      if (bundleDrainingRef.current) return;
      if (!forceNow && bundleInPositionRef.current) return;
      if (
        !forceNow &&
        sessionActiveRef.current &&
        bundleLastClosedMsRef.current > 0 &&
        Date.now() - bundleLastClosedMsRef.current < 2500
      ) {
        return;
      }

      bundleDrainingRef.current = true;
      setProcessingBundleNow(true);

      const waitIfTrading = async () => {
        while (!forceNow && bundleInPositionRef.current && sessionActiveRef.current) {
          getOrCreateOcrWorker().setOfflineDrainMode(false);
          await new Promise((r) => window.setTimeout(r, 400));
        }
      };
      const yieldUiFrame = () => new Promise<void>((r) => window.setTimeout(r, 4));

      type UnifiedFrame = { tsMs: number; hash: string; width: number; height: number; buf: RgbaBuffer | null };

      let workerRef: ReturnType<typeof getOrCreateOcrWorker> | null = null;
      try {
        const worker = getOrCreateOcrWorker();
        workerRef = worker;
        await worker.ensureReady();
        worker.setOfflineDrainMode(true);

        while (true) {
          await waitIfTrading();
          const resp = await fetch(DEFAULT_BUNDLE_POP_URL, { method: 'GET', cache: 'no-store' });
          if (resp.status === 204) {
            setPendingBundlesCount(0);
            break;
          }
          if (!resp.ok) break;

          const contentType = (resp.headers.get('content-type') || '').toLowerCase();
          let bundleId = 0;
          let side: 'COMPRA' | 'VENDA' = 'COMPRA';
          let startedMs = 0;
          let closedMs = 0;
          let remaining = 0;
          let rtdTicksBySym: WindowsSealedBundlePayload['rtdTicksBySym'] = {};
          let rtdEntrySnapshot: WindowsSealedBundlePayload['rtdEntrySnapshot'] = {};
          let rdBeforeFrames: UnifiedFrame[] = [];
          let rdAfterFrames: UnifiedFrame[] = [];
          let qtdFrames: UnifiedFrame[] = [];
          let medioFrames: UnifiedFrame[] = [];
          let resAbertoFrames: UnifiedFrame[] = [];
          let ultimoFrames: UnifiedFrame[] = [];

          if (contentType.includes('application/octet-stream')) {
            remaining = Number(resp.headers.get('x-bundle-remaining') || '0') || 0;
            const rawArr = await resp.arrayBuffer();
            const dvbd = await parseDvbdBundleArrayBuffer(rawArr);
            if (!dvbd) {
              setPendingBundlesCount(remaining);
              break;
            }
            bundleId = dvbd.bundleId;
            side = dvbd.side;
            startedMs = dvbd.startedMs;
            closedMs = dvbd.closedMs;
            rtdTicksBySym = dvbd.rtdTicksBySym;
            rtdEntrySnapshot = dvbd.rtdEntrySnapshot;
            const mapDvbd = (arr: typeof dvbd.rdBefore): UnifiedFrame[] =>
              arr.map((f) => ({ tsMs: f.tsMs, hash: f.hash, width: f.width, height: f.height, buf: f.buffer }));
            rdBeforeFrames = mapDvbd(dvbd.rdBefore);
            rdAfterFrames = mapDvbd(dvbd.rdAfter);
            qtdFrames = mapDvbd(dvbd.frames.qtd);
            medioFrames = mapDvbd(dvbd.frames.medio);
            resAbertoFrames = mapDvbd(dvbd.frames.res_aberto);
            ultimoFrames = mapDvbd(dvbd.frames.ultimo);
          } else {
            const data = (await resp.json()) as WindowsBundlePopResponse;
            if (!data.ok || !data.bundle) {
              setPendingBundlesCount(0);
              break;
            }
            remaining = data.remaining;
            const b = data.bundle;
            bundleId = b.bundleId;
            side = b.side;
            startedMs = b.startedMs;
            closedMs = b.closedMs;
            rtdTicksBySym = b.rtdTicksBySym ?? {};
            rtdEntrySnapshot = b.rtdEntrySnapshot ?? {};
            const mapJson = (arr: typeof b.rdBefore): UnifiedFrame[] =>
              arr.map((f) => ({
                tsMs: f.tsMs,
                hash: f.hash,
                width: f.width,
                height: f.height,
                buf: decodeBase64RgbaBuffer(f.rgbaB64, f.width, f.height),
              }));
            rdBeforeFrames = mapJson(b.rdBefore);
            rdAfterFrames = mapJson(b.rdAfter);
            qtdFrames = mapJson(b.frames.qtd);
            medioFrames = mapJson(b.frames.medio);
            resAbertoFrames = mapJson(b.frames.res_aberto);
            ultimoFrames = mapJson(b.frames.ultimo);
          }

          setPendingBundlesCount(remaining);
          const activeAsset = (
            ocrAssetRef.current ||
            workspaceRef.current.ativos?.[0]?.ticker ||
            'WDO'
          ).trim();
          const activeAssetBase = resolveBaseTicker(workspaceRef.current, activeAsset) || activeAsset.toUpperCase();

          let ocrOpsSinceYield = 0;
          const maybeYield = async () => {
            ocrOpsSinceYield += 1;
            if (ocrOpsSinceYield >= 6) {
              ocrOpsSinceYield = 0;
              await yieldUiFrame();
            }
          };

          const rdBeforeValues: number[] = [];
          for (const fr of rdBeforeFrames.slice(-3)) {
            await waitIfTrading();
            if (!fr.buf) continue;
            const res = await worker.readMoneyFromBuffer(fr.buf, fr.hash, 'res_dia');
            fr.buf = null;
            if (res.value != null && Number.isFinite(res.value)) {
              rdBeforeValues.push(res.value);
            }
            await maybeYield();
          }

          const rdAfterValues: number[] = [];
          for (const fr of rdAfterFrames.slice(0, 3)) {
            await waitIfTrading();
            if (!fr.buf) continue;
            const res = await worker.readMoneyFromBuffer(fr.buf, fr.hash, 'res_dia');
            fr.buf = null;
            if (res.value != null && Number.isFinite(res.value)) {
              rdAfterValues.push(res.value);
            }
            await maybeYield();
          }

          const qtdSamples: DecodedQtdPoint[] = [];
          for (const idx of selectBundleDecodeIndices(qtdFrames, 18)) {
            const fr = qtdFrames[idx];
            await waitIfTrading();
            if (!fr.buf) continue;
            const res = await worker.readQtdFromBuffer(fr.buf, true, fr.hash);
            fr.buf = null;
            if ((res.state === 'COMPRA' || res.state === 'VENDA') && res.qty != null && res.qty > 0) {
              const explicitSide = res.raw && !res.raw.endsWith('*') ? res.state : null;
              qtdSamples.push({ tsMs: fr.tsMs, qty: res.qty, side: explicitSide });
            }
            await maybeYield();
          }

          // Align Médio OCR picks directly to Qtd transitions (+140ms repaint lag)
          const medioSamples: DecodedNumericPoint[] = [];
          for (const idx of selectMedioIndicesForQtdTransitions(medioFrames, qtdSamples, 12)) {
            const fr = medioFrames[idx];
            await waitIfTrading();
            if (!fr.buf) continue;
            const res = await worker.readPriceFromBuffer(fr.buf, activeAsset, fr.hash, 'medio');
            fr.buf = null;
            if (res.value != null && res.value > 0) {
              medioSamples.push({ tsMs: fr.tsMs, value: res.value });
            }
            await maybeYield();
          }

          // Two-phase 90 Hz decoding with immediate buffer release after Phase 1/2
          const decodeHighFreqStream = async (
            frames: UnifiedFrame[],
            kind: 'res_aberto' | 'ultimo'
          ): Promise<DecodedNumericPoint[]> => {
            const decodedMap = new Map<number, DecodedNumericPoint>();
            const unresolved: Array<{ idx: number; hash: string }> = [];

            for (let i = 0; i < frames.length; i++) {
              const fr = frames[i];
              if (!fr.buf) continue;
              const fast = worker.tryFastDecodeBuffer(kind, fr.buf, fr.hash);
              if (fast) {
                decodedMap.set(i, { tsMs: fr.tsMs, value: fast.value });
                fr.buf = null;
              } else {
                unresolved.push({ idx: i, hash: fr.hash });
              }
            }

            if (unresolved.length > 0) {
              const keyPositions = selectBundleDecodeIndices(unresolved, 24);
              const trainedSet = new Set<number>();
              for (const pos of keyPositions) {
                const origIdx = unresolved[pos].idx;
                trainedSet.add(origIdx);
                const fr = frames[origIdx];
                if (!fr.buf) continue;
                await waitIfTrading();
                if (kind === 'res_aberto') {
                  const res = await worker.readMoneyFromBuffer(fr.buf, fr.hash, 'res_aberto');
                  if (res.value != null && Number.isFinite(res.value)) {
                    decodedMap.set(origIdx, { tsMs: fr.tsMs, value: res.value });
                  }
                } else {
                  const res = await worker.readPriceFromBuffer(fr.buf, activeAsset, fr.hash, 'ultimo');
                  if (res.value != null && res.value > 0) {
                    decodedMap.set(origIdx, { tsMs: fr.tsMs, value: res.value });
                  }
                }
                fr.buf = null;
                await maybeYield();
              }

              for (const item of unresolved) {
                if (trainedSet.has(item.idx)) continue;
                const fr = frames[item.idx];
                if (!fr.buf) continue;
                const fast = worker.tryFastDecodeBuffer(kind, fr.buf, fr.hash);
                fr.buf = null;
                if (fast) {
                  decodedMap.set(item.idx, { tsMs: fr.tsMs, value: fast.value });
                }
              }
            }

            for (let i = 0; i < frames.length; i++) frames[i].buf = null;

            const out: DecodedNumericPoint[] = [];
            for (let i = 0; i < frames.length; i++) {
              const pt = decodedMap.get(i);
              if (pt) out.push(pt);
            }
            return out;
          };

          const resAbertoSamples = await decodeHighFreqStream(resAbertoFrames, 'res_aberto');

          // Zero OCR on 'ultimo' when exact in-process RTD ticks already cover this asset (or its mini/full sibling)
          const preferReplay = modeRef.current === 'TREINO';
          const siblingAssetBase =
            activeAssetBase === 'WDO'
              ? 'DOL'
              : activeAssetBase === 'DOL'
                ? 'WDO'
                : activeAssetBase === 'WIN'
                  ? 'IND'
                  : activeAssetBase === 'IND'
                    ? 'WIN'
                    : null;
          const matchedRtdPrimary = extractMatchedRtdUltimoSamples({
            rtdTicksBySym,
            rtdEntrySnapshot,
            ativoBase: activeAssetBase,
            preferReplay,
            startedMs,
            closedMs,
          });
          const matchedRtdSibling = siblingAssetBase
            ? extractMatchedRtdUltimoSamples({
                rtdTicksBySym,
                rtdEntrySnapshot,
                ativoBase: siblingAssetBase,
                preferReplay,
                startedMs,
                closedMs,
              })
            : null;
          let ultimoSamples: DecodedNumericPoint[];
          if (
            (matchedRtdPrimary && matchedRtdPrimary.samples.length >= 2) ||
            (matchedRtdSibling && matchedRtdSibling.samples.length >= 2)
          ) {
            ultimoSamples = [];
            for (let i = 0; i < ultimoFrames.length; i++) ultimoFrames[i].buf = null;
          } else {
            ultimoSamples = await decodeHighFreqStream(ultimoFrames, 'ultimo');
          }

          const curOpKey = activeOpKeyRef.current || null;
          const curOpObj = curOpKey ? workspaceRef.current.operacionais?.[curOpKey] ?? null : null;
          const liveSpokenForBundle = bundleTranscriptMapRef.current.get(bundleId) ?? [];
          bundleTranscriptMapRef.current.delete(bundleId);

          const reconstructed = reconstructTradeFromBundle({
            bundleId,
            side,
            startedMs,
            closedMs,
            ativo: activeAsset,
            ativoBase: activeAssetBase,
            rdBeforeValues,
            rdAfterValues,
            qtdSamples,
            medioSamples,
            resAbertoSamples,
            ultimoSamples,
            rtdTicksBySym,
            rtdEntrySnapshot,
            preferReplay,
            workspace: workspaceRef.current,
            mode: modeRef.current,
            activeOpKey: curOpKey,
            activeOperacional: curOpObj,
            priorFeeCt: priorFeeCtRef.current,
            extraTranscript: liveSpokenForBundle,
          });

          if (reconstructed.draft && liveSpokenForBundle.some((t) => t.role === 'trader')) {
            reconstructed.draft = {
              ...reconstructed.draft,
              protocolo_verbal: true,
            };
          }

          if (reconstructed.rdAfter != null) {
            setLiveResDia(reconstructed.rdAfter);
          }
          if (reconstructed.rdBefore != null && reconstructed.rdAfter != null) {
            setLastDeltaResDia(roundHalfUp(reconstructed.rdAfter - reconstructed.rdBefore, 2));
          }

          if (reconstructed.draft) {
            const created = await onCreateOperation(reconstructed.draft);
            if (created) {
              const ptsVal = created.corretora?.res_pontos ?? null;
              const ptsTxt = ptsVal != null ? `${ptsVal > 0 ? '+' : ''}${ptsVal} pts` : '';
              const mepTxt = created.ficha?.mep != null ? ` · MEP ${created.ficha.mep}` : '';
              const menTxt = created.ficha?.men != null ? ` / MEN ${created.ficha.men}` : '';
              pushFeed(
                'sistema',
                `Operação #${bundleId} reconstruída com precisão: ${created.corretora?.lado || side} ${created.corretora?.qtd ?? 1} ${created.corretora?.ativo_base || activeAsset} ${ptsTxt}${mepTxt}${menTxt}`
              );

              const savedRec = bundleRecordingsMapRef.current.get(bundleId);
              if (savedRec) {
                bundleRecordingsMapRef.current.delete(bundleId);
                if (savedRec.nativeVideoPinKey) {
                  const mp4Name = buildReplayFileName(created).replace(/\.webm$/i, '_MOSAIC.mp4');
                  void fetch(DEFAULT_NATIVE_VIDEO_FLUSH_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      tradeKey: savedRec.nativeVideoPinKey,
                      workspaceId: workspaceRef.current.id,
                      opId: created.id,
                      fileName: mp4Name,
                      flushMs: Date.now(),
                    }),
                  }).catch(() => {});
                }
                if (savedRec.tracks.length > 0) {
                  queueReplayUpload(created, savedRec.tracks, savedRec.screenCount);
                }
                if (savedRec.audioBlob || savedRec.preEntryBlob) {
                  enqueueIdleWhisperAudio(created, savedRec.audioBlob, undefined, undefined, {
                    skipCooldown: true,
                    preEntryBlob: savedRec.preEntryBlob ?? null,
                  });
                } else {
                  enqueueBackgroundAiFicha(created);
                }
              } else if (pendingBundlePostTradeRef.current?.bundleId === bundleId) {
                bundleCreatedOpMapRef.current.set(bundleId, created);
              } else {
                enqueueBackgroundAiFicha(created);
              }
            }
          } else {
            pushFeed('sistema', `Aviso: pacote #${bundleId} sem dados suficientes para criar registro.`);
          }

          if (remaining === 0) break;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'erro inesperado';
        pushFeed('sistema', `Aviso ao processar operação em fila (${msg}).`);
      } finally {
        if (workerRef) workerRef.setOfflineDrainMode(false);
        bundleDrainingRef.current = false;
        setProcessingBundleNow(false);
        pumpIdleWhisperQueue();
      }
    },
    [
      enqueueBackgroundAiFicha,
      enqueueIdleWhisperAudio,
      getOrCreateOcrWorker,
      onCreateOperation,
      pumpIdleWhisperQueue,
      pushFeed,
      queueReplayUpload,
    ]
  );

  // Desktop Capture-Only Lossless Engine (0% OCR & 0% Whisper CPU during live trades!)
  useEffect(() => {
    const canUseBundleMode =
      desktopMode &&
      bridgeReachable &&
      boletaCalib.hasQtd &&
      sessionActive &&
      aiEnabled &&
      screens.length > 0;

    if (!canUseBundleMode) {
      setBundleModeActive(false);
      if (desktopMode && sessionActive && aiEnabled && !bridgeReachable) {
        setBundleEngineError((prev) => prev || 'Conector nativo offline na porta 8765');
      } else if (desktopMode && sessionActive && aiEnabled && !boletaCalib.hasQtd) {
        setBundleEngineError('Calibre a máscara Qtd Conta para ativar 90 Hz');
      } else {
        setBundleEngineError(null);
      }
      bundleModeActiveRef.current = false;
      bundleInPositionRef.current = false;
      bundleActiveIdRef.current = null;
      if (bridgeReachable && desktopMode) {
        void fetch(DEFAULT_BUNDLE_CONFIG_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false, rois: {} }),
        }).catch(() => {});
      }
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let retryTimer: number | null = null;
    let startAttempts = 0;

    const pickMonitorForSlot = (
      monitors: WindowsHfMonitor[],
      slotNum: 1 | 2 | 3 | 4,
      vw: number,
      vh: number
    ): WindowsHfMonitor | null => {
      const slotCfg = sensorSlotsRef.current.find((s) => s.slot === slotNum);
      const dispList = desktopDisplaysRef.current;
      const matchedDisp = slotCfg?.desktopDisplayId
        ? dispList.find((d) => d.displayId === slotCfg.desktopDisplayId)
        : null;
      if (matchedDisp && monitors.length > 0) {
        const sf = matchedDisp.scaleFactor || 1;
        let bestMon = monitors[0];
        let bestDist = Number.POSITIVE_INFINITY;
        for (const m of monitors) {
          const dRaw = Math.abs(m.left - matchedDisp.x) + Math.abs(m.top - matchedDisp.y);
          const dScaled =
            Math.abs(m.left - Math.round(matchedDisp.x * sf)) +
            Math.abs(m.top - Math.round(matchedDisp.y * sf));
          const dist = Math.min(dRaw, dScaled);
          if (dist < bestDist) {
            bestDist = dist;
            bestMon = m;
          }
        }
        if (bestDist <= 64) return bestMon;
      }
      return pickMatchingWindowsMonitor(monitors, vw, vh, hfMonitorMap[slotNum]);
    };

    const scheduleRetry = (reason: string) => {
      if (cancelled) return;
      setBundleModeActive(false);
      bundleModeActiveRef.current = false;
      setBundleEngineError(reason);
      // Fast retry (1.5s) during startup, then continuous 5s retry while flat/idle so slow Defender/PyInstaller startup never permanently strands the session in browser OCR
      const delayMs = startAttempts < 4 ? 1500 : 5000;
      retryTimer = window.setTimeout(() => {
        if (cancelled) return;
        if (startAttempts >= 4 && (trackedRef.current.inPosition || bundleInPositionRef.current)) {
          scheduleRetry(reason);
          return;
        }
        void startBundleEngine();
      }, delayMs);
    };

    const startBundleEngine = async () => {
      startAttempts += 1;
      try {
        // Wait for Diário Vivo auto-minimize to clear Monitor 1 before probing pixels!
        const waitMs = sessionUnoccludedAtMsRef.current - Date.now();
        if (waitMs > 0) {
          await new Promise((r) => window.setTimeout(r, Math.min(waitMs, 900)));
          if (cancelled) return;
        }

        const monResp = await fetch(DEFAULT_HF_MONITORS_URL, { method: 'GET', cache: 'no-store' });
        if (!monResp.ok || cancelled) {
          scheduleRetry(`Monitores HTTP ${monResp.status}`);
          return;
        }
        const monData = (await monResp.json()) as WindowsHfMonitorsPayload;
        if (!monData.ok || !Array.isArray(monData.monitors) || monData.monitors.length === 0) {
          scheduleRetry('Nenhum monitor Windows retornado pelo conector');
          return;
        }
        setHfWindowsMonitors(monData.monitors);

        // Pixel-verified monitor match via /bundle-probe: compares live <video> Qtd crop against
        // every Windows GDI monitor (<2ms) so DPI scaling or multi-monitor ordering can NEVER watch the wrong screen!
        let verifiedSlotMonitors = new Map<number, WindowsHfMonitor>();
        const qtdTarget = findBoletaRoi(sensorSlotsRef.current, 'qtd');
        if (qtdTarget) {
          const qtdVid = getVideoForBoletaSlot(qtdTarget.slot.slot);
          const videoCrop = qtdVid ? extractVideoRoiImageData(qtdVid, qtdTarget.roi) : null;
          if (videoCrop && !isLikelyWhiteOccludedFrame(videoCrop.imageData)) {
            try {
              const probeResp = await fetch(DEFAULT_BUNDLE_PROBE_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  relRect: {
                    x: qtdTarget.roi.x,
                    y: qtdTarget.roi.y,
                    w: qtdTarget.roi.w,
                    h: qtdTarget.roi.h,
                  },
                }),
              });
              if (probeResp.ok && !cancelled) {
                const probeJson = (await probeResp.json()) as WindowsBundleProbeResponse;
                if (probeJson.ok && Array.isArray(probeJson.probes) && probeJson.probes.length > 0) {
                  let bestIdx: number | null = null;
                  let bestMae = Number.POSITIVE_INFINITY;
                  for (const item of probeJson.probes) {
                    const gdiBuf = decodeBase64RgbaBuffer(item.rgbaB64, item.width, item.height);
                    if (!gdiBuf) continue;
                    const mae = computeRgbaSimilarityMae(videoCrop.imageData, gdiBuf);
                    if (mae < bestMae) {
                      bestMae = mae;
                      bestIdx = item.monitorIndex;
                    }
                  }
                  if (bestIdx != null && bestMae <= 42) {
                    const matchedMon = monData.monitors.find((m) => m.index === bestIdx);
                    if (matchedMon) {
                      verifiedSlotMonitors.set(qtdTarget.slot.slot, matchedMon);
                    }
                  }
                }
              }
            } catch {
              // Older connector without /bundle-probe: falls through cleanly to coordinate matching
            }
          }
        }

        const roisPayload: Record<string, { left: number; top: number; width: number; height: number }> = {};
        for (const kind of ['qtd', 'medio', 'res_aberto', 'res_dia', 'ultimo'] as const) {
          const target = findBoletaRoi(sensorSlotsRef.current, kind);
          if (!target) continue;
          const vid = getVideoForBoletaSlot(target.slot.slot);
          const vw = vid?.videoWidth ?? 1920;
          const vh = vid?.videoHeight ?? 1080;
          const mon =
            verifiedSlotMonitors.get(target.slot.slot) ??
            pickMonitorForSlot(monData.monitors, target.slot.slot, vw, vh);
          if (mon) {
            roisPayload[kind] = mapSlotRoiToWindowsRect(target.roi, mon);
          }
        }
        if (!roisPayload.qtd || cancelled) {
          scheduleRetry('Falha ao mapear máscara Qtd para o monitor Windows');
          return;
        }

        const cfgResp = await fetch(DEFAULT_BUNDLE_CONFIG_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: true,
            idleHz: TURBO_IDLE_HZ,
            activeHz: TURBO_IN_POSITION_HZ,
            rois: roisPayload,
            reset: false,
          }),
        });
        if (!cfgResp.ok || cancelled) {
          scheduleRetry(`Conector desatualizado ou recusou /bundle-config (HTTP ${cfgResp.status})`);
          return;
        }
        const cfgJson = (await cfgResp.json()) as { ok?: boolean; enabled?: boolean; connectorVersion?: string };
        if (!cfgJson.ok || !cfgJson.enabled || cancelled) {
          scheduleRetry('Conector não ativou a captura nativa');
          return;
        }

        setBundleEngineError(null);
        if (cfgJson.connectorVersion) {
          setBundleDiag((prev) => ({ ...prev, connectorVersion: cfgJson.connectorVersion }));
        }
        bundleModeActiveRef.current = true;
        setBundleModeActive(true);
        // Pre-warm only 1 single OCR worker quietly and read initial Res. Dia once while idle
        const rdTargetInit = findBoletaRoi(sensorSlotsRef.current, 'res_dia');
        const rdVidInit = rdTargetInit ? getVideoForBoletaSlot(rdTargetInit.slot.slot) : null;
        void getOrCreateOcrWorker()
          .ensureReady()
          .then(async () => {
            if (cancelled || !rdTargetInit || !rdVidInit || bundleInPositionRef.current) return;
            const rdOut = await getOrCreateOcrWorker().readMoney(rdVidInit, rdTargetInit.roi);
            if (!cancelled && rdOut.value != null && Number.isFinite(rdOut.value)) {
              setLiveResDia(rdOut.value);
            }
          })
          .catch(() => {});

        const pollStatus = async () => {
          if (cancelled) return;
          try {
            const stResp = await fetch(DEFAULT_BUNDLE_STATUS_URL, { method: 'GET', cache: 'no-store' });
            if (stResp.ok && !cancelled) {
              const st = (await stResp.json()) as WindowsBundleStatusPayload;
              if (st.ok && st.enabled) {
                const nextHz = Math.round(st.actualHz || 0);
                setHfActualHz((prev) => (prev === nextHz ? prev : nextHz));
                const nextSealed = st.sealedCount || 0;
                setPendingBundlesCount((prev) => (prev === nextSealed ? prev : nextSealed));
                setBundleDiag((prev) => {
                  const nextVer = st.connectorVersion;
                  const nextPhase = st.phase;
                  const nextErr = st.lastError;
                  const nextBuy = st.lastBuyPx;
                  const nextRed = st.lastRedPx;
                  const nextBright = st.lastBrightPx;
                  if (
                    prev &&
                    prev.connectorVersion === nextVer &&
                    prev.phase === nextPhase &&
                    prev.lastError === nextErr &&
                    prev.lastBuyPx === nextBuy &&
                    prev.lastRedPx === nextRed &&
                    prev.lastBrightPx === nextBright
                  ) {
                    return prev;
                  }
                  return {
                    connectorVersion: nextVer,
                    phase: nextPhase,
                    lastError: nextErr,
                    lastBuyPx: nextBuy,
                    lastRedPx: nextRed,
                    lastBrightPx: nextBright,
                  };
                });

                const wasInPos = bundleInPositionRef.current;
                const nowInPos = Boolean(st.inPosition);
                const curOpKey = activeOpKeyRef.current || null;
                const curOpObj = curOpKey ? workspaceRef.current.operacionais?.[curOpKey] ?? null : null;

                if (!wasInPos && nowInPos) {
                  // ENTRY detected instantaneously via lossless RGB pill detector (0% OCR!)
                  if (pendingBundlePostTradeRef.current) {
                    await finalizePendingBundleRecording();
                  }
                  bundleInPositionRef.current = true;
                  bundleActiveIdRef.current = st.activeBundleId;

                  // Seed this trade's live voice transcript with any pre-entry reasoning spoken in the last 25s
                  if (st.activeBundleId != null) {
                    const preCutoff = Date.now() - 25_000;
                    const recentPre = preEntryVoiceBufferRef.current
                      .filter((item) => item.tsMs >= preCutoff)
                      .map((item) => ({
                        ...item.line,
                        text: item.line.text.startsWith('[Pré-entrada]')
                          ? item.line.text
                          : `[Pré-entrada] ${item.line.text}`,
                      }));
                    preEntryVoiceBufferRef.current = [];
                    bundleTranscriptMapRef.current.set(st.activeBundleId, recentPre);
                  }

                  const activeAsset = (
                    ocrAssetRef.current ||
                    workspaceRef.current.ativos?.[0]?.ticker ||
                    'WDO'
                  ).trim();
                  const openState: TrackedTradeState = {
                    ...emptyTrackedTrade(),
                    inPosition: true,
                    startedMs: st.startedMs || Date.now(),
                    startedAt: new Date(st.startedMs || Date.now()).toISOString(),
                    ativo: activeAsset,
                    ativoBase: activeAsset,
                    lado: st.side,
                    operacionalKey: curOpKey,
                    lastObservacao: 'Capturando 90 Hz sem perda (OCR após zerar)',
                  };
                  trackedRef.current = openState;
                  setTracked(openState);

                  startAutoRecorder();
                  startLocalTradeVoiceCapture();
                  const entryLabel = st.side === 'COMPRA' ? 'Compra' : 'Venda';
                  pushFeed('ia', `${entryLabel} detectada (${activeAsset}). Captura 90 Hz ativa.`);
                  if (curOpObj?.perguntas?.entrada_tecnica) {
                    const shortQ = shortenLiveQuestion(curOpObj.perguntas.entrada_tecnica, 6);
                    if (shortQ) pushFeed('ia', shortQ);
                  }
                } else if (wasInPos && !nowInPos) {
                  // EXIT detected instantaneously via 3-tick 90 Hz flat (~33ms)!
                  const closedId = bundleActiveIdRef.current;
                  bundleInPositionRef.current = false;
                  bundleActiveIdRef.current = null;
                  const closedAt = st.lastClosedMs || Date.now();
                  bundleLastClosedMsRef.current = closedAt;
                  lastClosedTradeMsRef.current = closedAt;

                  const flatState = emptyTrackedTrade();
                  trackedRef.current = flatState;
                  setTracked(flatState);

                  const postQ = normalizeShortPostTradePrompt(
                    curOpObj?.perguntas?.pos_trade_sentimento ?? 'Como você se sentiu?'
                  );
                  pushFeed('ia', postQ);

                  if (closedId != null) {
                    const fallbackTimer = window.setTimeout(() => {
                      void finalizePendingBundleRecording();
                    }, POST_ANSWER_TAIL_MS + 4000);
                    pendingBundlePostTradeRef.current = {
                      bundleId: closedId,
                      fallbackTimer,
                    };
                    setPostTradeTailActive(true);
                  }
                } else if (nowInPos && trackedRef.current.inPosition && trackedRef.current.startedMs) {
                  const elapsed = Math.max(0, Math.floor((Date.now() - trackedRef.current.startedMs) / 1000));
                  if (elapsed !== trackedRef.current.elapsedSec) {
                    const updated = { ...trackedRef.current, elapsedSec: elapsed };
                    trackedRef.current = updated;
                    setTracked(updated);
                  }
                }

                // Drain sealed bundles promptly when trader has been flat >= 2.5 seconds
                if (
                  st.sealedCount > 0 &&
                  !nowInPos &&
                  !bundleDrainingRef.current &&
                  Date.now() - bundleLastClosedMsRef.current >= 2500
                ) {
                  void drainSealedBundles(false);
                }
              }
            }
          } catch {
            // Ignore transient localhost poll error
          } finally {
            if (!cancelled) {
              pollTimer = window.setTimeout(
                () => void pollStatus(),
                bundleInPositionRef.current ? 250 : 350
              );
            }
          }
        };

        void pollStatus();
      } catch (err) {
        scheduleRetry(err instanceof Error ? err.message : 'Conector indisponível para captura nativa');
      }
    };

    void startBundleEngine();

    return () => {
      cancelled = true;
      if (pollTimer != null) window.clearTimeout(pollTimer);
      if (retryTimer != null) window.clearTimeout(retryTimer);
    };
  }, [
    desktopMode,
    bridgeReachable,
    boletaCalib.hasQtd,
    sessionActive,
    aiEnabled,
    screens.length,
    sensorSlots,
    hfMonitorMap,
    bundleRetryNonce,
    getVideoForBoletaSlot,
    getOrCreateOcrWorker,
    startAutoRecorder,
    startLocalTradeVoiceCapture,
    finalizePendingBundleRecording,
    drainSealedBundles,
    pushFeed,
  ]);

  // Zero-Lag Desktop GPU Relief: when the native .NET AOT engine is handling BOTH Boleta capture
  // and 4-screen mosaic recording during a live session, suspend Chromium's redundant desktopCapturer
  // <video> tracks so the integrated GPU and Windows DWM have zero Electron decode overhead.
  useEffect(() => {
    const shouldSuspendElectronVideo =
      desktopMode &&
      sessionActive &&
      bundleModeActive &&
      Boolean(nativeVideoStatus?.running) &&
      editingSlot === null;

    const applyTrackState = (enabled: boolean) => {
      for (const sc of screens) {
        sc.stream.getVideoTracks().forEach((t) => {
          if (t.readyState === 'live' && t.enabled !== enabled) {
            t.enabled = enabled;
          }
        });
        const el = videoRefs.current.get(sc.id);
        if (el) {
          if (!enabled) {
            if (!el.paused) el.pause();
          } else {
            el.play().catch(() => {});
          }
        }
      }
    };

    if (!shouldSuspendElectronVideo) {
      applyTrackState(true);
      return;
    }

    // Brief 2.5s grace delay lets initial Res. Dia OCR read finish before suspending tracks
    const timer = window.setTimeout(() => {
      applyTrackState(false);
    }, 2500);

    return () => {
      window.clearTimeout(timer);
      applyTrackState(true);
    };
  }, [desktopMode, sessionActive, bundleModeActive, nativeVideoStatus?.running, editingSlot, screens]);

  // Windows Native Turbo GDI Capture (legacy fallback when Desktop Lossless Bundle Mode is NOT active)
  useEffect(() => {
    if (
      bundleModeActive ||
      !rtdEnabled ||
      !bridgeReachable ||
      !hfTurboEnabled ||
      !sessionActive ||
      !aiEnabled ||
      screens.length === 0
    ) {
      if (!bundleModeActive) {
        setHfActualHz(0);
        hfRoisPayloadRef.current = {};
        if (bridgeReachable && (!hfTurboEnabled || !sessionActive || !aiEnabled)) {
          void fetch(DEFAULT_HF_CONFIG_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: false, hz: TURBO_IDLE_HZ, rois: {} }),
          }).catch(() => {});
        }
      }
      return;
    }

    let cancelled = false;
    let pollTimer: number | null = null;
    let lastHzUiMs = 0;

    const configureAndStart = async () => {
      try {
        const monResp = await fetch(DEFAULT_HF_MONITORS_URL, { method: 'GET', cache: 'no-store' });
        if (!monResp.ok || cancelled) return;
        const monData = (await monResp.json()) as WindowsHfMonitorsPayload;
        if (!monData.ok || !Array.isArray(monData.monitors) || monData.monitors.length === 0) return;
        setHfWindowsMonitors(monData.monitors);

        const roisPayload: Record<string, { left: number; top: number; width: number; height: number }> = {};
        for (const kind of ['ultimo', 'res_aberto'] as const) {
          const target = findBoletaRoi(sensorSlotsRef.current, kind);
          if (!target) continue;
          const vid = getVideoForBoletaSlot(target.slot.slot);
          const vw = vid?.videoWidth ?? 1920;
          const vh = vid?.videoHeight ?? 1080;
          const prefIdx = hfMonitorMap[target.slot.slot];
          const mon = pickMatchingWindowsMonitor(monData.monitors, vw, vh, prefIdx);
          if (mon) {
            roisPayload[kind] = mapSlotRoiToWindowsRect(target.roi, mon);
          }
        }
        if (Object.keys(roisPayload).length === 0 || cancelled) return;
        hfRoisPayloadRef.current = roisPayload;

        await fetch(DEFAULT_HF_CONFIG_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: true,
            hz: computeTurboTargetHz(trackedRef.current.inPosition),
            rois: roisPayload,
          }),
        });

        const pullFrames = async () => {
          if (cancelled) return;
          try {
            const resp = await fetch(`${DEFAULT_HF_FRAMES_URL}?sinceSeq=${hfLastWindowSeqRef.current}`, {
              method: 'GET',
              cache: 'no-store',
            });
            if (resp.ok && !cancelled) {
              const data = (await resp.json()) as WindowsHfFramesPayload;
              if (data.ok) {
                const nowMs = Date.now();
                if (nowMs - lastHzUiMs >= 900) {
                  lastHzUiMs = nowMs;
                  setHfActualHz(Math.round(data.actualHz || 0));
                }
                if (Array.isArray(data.frames) && data.frames.length > 0) {
                  for (const frame of data.frames) {
                    if (frame.seq > hfLastWindowSeqRef.current) {
                      hfLastWindowSeqRef.current = frame.seq;
                    }
                    const buf = decodeBase64RgbaBuffer(frame.rgbaB64, frame.width, frame.height);
                    if (buf) {
                      ingestHighFreqBuffer(frame.kind, buf, frame.hash, frame.tsMs, 'WINDOWS_GDI');
                    }
                  }
                } else if (data.latestSeq > hfLastWindowSeqRef.current) {
                  hfLastWindowSeqRef.current = data.latestSeq;
                }
              }
            }
          } catch {
            // Ignore transient connector poll errors
          } finally {
            if (!cancelled) {
              const delay = trackedRef.current.inPosition ? 80 : 220;
              pollTimer = window.setTimeout(() => void pullFrames(), delay);
            }
          }
        };
        void pullFrames();
      } catch {
        // Older connector script without /hf-monitors: browser 60 FPS collector stays active seamlessly!
      }
    };

    void configureAndStart();

    return () => {
      cancelled = true;
      if (pollTimer != null) window.clearTimeout(pollTimer);
    };
  }, [
    bundleModeActive,
    rtdEnabled,
    bridgeReachable,
    hfTurboEnabled,
    sessionActive,
    aiEnabled,
    screens.length,
    sensorSlots,
    hfMonitorMap,
    getVideoForBoletaSlot,
    ingestHighFreqBuffer,
  ]);

  // Dynamically switch Windows Turbo GDI rate (legacy fallback): 30 Hz when flat -> 90 Hz immediately upon entering a trade
  useEffect(() => {
    if (bundleModeActive || !rtdEnabled || !bridgeReachable || !hfTurboEnabled || !sessionActive || !aiEnabled) return;
    const rois = hfRoisPayloadRef.current;
    if (!rois || Object.keys(rois).length === 0) return;
    void fetch(DEFAULT_HF_CONFIG_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        hz: computeTurboTargetHz(tracked.inPosition),
        rois,
      }),
    }).catch(() => {});
  }, [bundleModeActive, tracked.inPosition, rtdEnabled, bridgeReachable, hfTurboEnabled, sessionActive, aiEnabled]);

  const handleDownloadBlob = (blob: Blob, fileName: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const localToday = new Date();
  const todayKey = `${localToday.getFullYear()}-${String(localToday.getMonth() + 1).padStart(2, '0')}-${String(localToday.getDate()).padStart(2, '0')}`;
  const todayOps = operations.filter(
    (o) => o.origem !== 'DEMO' && (o.started_at || '').slice(0, 10) === todayKey
  );
  const todayNet = todayOps.reduce((acc, o) => acc + (Number(o.corretora?.res_liquido ?? 0) || 0), 0);
  const todayFinCount = todayOps.filter((o) => o.corretora?.res_liquido != null).length;
  const maxLoss = Number(workspace.max_loss_day ?? 0);
  const goalDay = Number(workspace.goal_day ?? 0);
  const lossPct = maxLoss > 0 && todayNet < 0 ? Math.min(100, (Math.abs(todayNet) / maxLoss) * 100) : 0;
  const goalPct = goalDay > 0 && todayNet > 0 ? Math.min(100, (todayNet / goalDay) * 100) : 0;

  const activeOpObj = activeOpKey ? workspace.operacionais?.[activeOpKey] : null;
  const todayCheckin = checkins.find((c) => c.date === todayKey);
  const targetDurationSec = Number(activeOpObj?.duracao_esperada_seg ?? 0);
  const timeExceeded = tracked.inPosition && targetDurationSec > 0 && tracked.elapsedSec > targetDurationSec;

  const startVoiceRecognition = useCallback(
    (showToast = false) => {
      if (desktopMode) {
        speechUnsupportedRef.current = true;
        if (showToast) {
          notify('Microfone ativo — áudio gravado no replay + transcrição local offline (0 tokens).', 'ok');
        }
        return;
      }
      if (recognitionRef.current || speechUnsupportedRef.current) return;
      const Ctor = getSpeechRecognitionCtor();
      if (!Ctor) {
        speechUnsupportedRef.current = true;
        if (showToast) {
          notify('Microfone ativo — transcrição local offline (0 tokens) será usada ao encerrar o trade.', 'ok');
        }
        return;
      }
      try {
        const rec = new Ctor();
        rec.lang = 'pt-BR';
        rec.continuous = true;
        rec.interimResults = false;
        rec.onresult = (evt) => {
          for (let i = evt.resultIndex; i < evt.results.length; i++) {
            const res = evt.results[i];
            if (res?.isFinal && res[0]?.transcript) {
              const spoken = res[0].transcript.trim();
              if (!spoken) continue;
              // Discard microphone pickup of the app's own PT-BR TTS announcements,
              // while letting genuine post-trade emotional answers ("Fiquei tranquilo", "Segui o plano") pass through.
              const awaitingPostTrade = Boolean(!trackedRef.current.inPosition && pendingPostTradeRef.current);
              const postCls = awaitingPostTrade ? classifyPostTradeAnswer(spoken) : null;
              const allowPostTradeAnswer = Boolean(
                postCls && (postCls.emocional_palavra != null || postCls.boa_operacao != null)
              );
              if (isLikelyTtsEcho(spoken, undefined, Date.now(), { allowPostTradeAnswer })) continue;
              const line = pushFeed('trader', spoken);
              setOpenTrade((prev) => (prev ? { ...prev, transcript: [...prev.transcript, line] } : prev));
              if (trackedRef.current.inPosition) {
                const isExitAnnounce = EXIT_ANNOUNCE_RE.test(spoken);
                trackedRef.current = {
                  ...trackedRef.current,
                  transcript: [...trackedRef.current.transcript, line].slice(-100),
                  ...(isExitAnnounce
                    ? { pendingHesitMs: Date.now(), pendingHesitText: spoken }
                    : {}),
                };
              } else if (pendingPostTradeRef.current) {
                handlePostTradeTraderReply(line);
              }
            }
          }
        };
        rec.onerror = (evt) => {
          if (evt.error === 'not-allowed' || evt.error === 'service-not-allowed' || evt.error === 'audio-capture') {
            speechUnsupportedRef.current = true;
            manualMicWantRef.current = false;
            setMicError('Permissão ou captura de microfone indisponível para transcrição de voz.');
            if (showToast) notify(`Microfone: ${evt.error}. Verifique a permissão de áudio no Windows.`, 'warn');
          } else if (evt.error === 'network') {
            speechUnsupportedRef.current = true;
            manualMicWantRef.current = false;
            pushFeed('sistema', 'Usando transcrição local offline (0 tokens) ao encerrar operações.');
          } else if (evt.error !== 'no-speech' && evt.error !== 'aborted') {
            if (showToast) notify(`Microfone: ${evt.error}.`, 'warn');
          }
          setMicListening(false);
        };
        rec.onend = () => {
          setMicListening(false);
          recognitionRef.current = null;
          // Auto-restart continuous dictation after Chrome's silent timeout while session is active
          if (
            !speechUnsupportedRef.current &&
            (sessionActiveRef.current || manualMicWantRef.current) &&
            !micMutedRef.current
          ) {
            window.setTimeout(() => {
              if (
                !speechUnsupportedRef.current &&
                (sessionActiveRef.current || manualMicWantRef.current) &&
                !micMutedRef.current &&
                !recognitionRef.current
              ) {
                startVoiceRecognition(false);
              }
            }, 600);
          }
        };
        rec.start();
        recognitionRef.current = rec;
        setMicListening(true);
        if (showToast) notify('Microfone ativo — gravando e transcrevendo sua voz ao vivo.', 'ok');
      } catch {
        if (showToast) notify('Não foi possível ativar o microfone.', 'err');
        setMicListening(false);
      }
    },
    [handlePostTradeTraderReply, notify, pushFeed]
  );

  const toggleSession = async () => {
    if (!sessionActive) {
      // Request microphone stream AND display capture inside the click gesture.
      const micPromise = ensureMicStream();
      const capturePromise =
        screensRef.current.length === 0 ? connectPendingPresetSlots() : Promise.resolve();
      // Always start every session assuming we are flat (zerado / outside any trade).
      trackedRef.current = emptyTrackedTrade();
      setTracked(emptyTrackedTrade());
      sessionFlatGateRef.current = createInitialFlatGate(true);
      tradeKeyframesRef.current = [];
      savedMepPtsRef.current = null;
      savedMenPtsRef.current = null;
      setLiveKeyframeCount(0);
      flatRdHistRef.current = [];
      hfSamplesRef.current = { ultimo: [], res_aberto: [] };
      speechUnsupportedRef.current = false;
      lastClosedTradeMsRef.current = null;
      lastRdReadMsRef.current = 0;
      setLastQtdRaw('');
      setOcrOccluded(false);

      sessionActiveRef.current = true;
      setSessionActive(true);
      setSessionStartMs(Date.now());
      setElapsedSec(0);
      setAiError(null);
      setAiEnabled(true);

      const startMsg = buildSessionStartDisciplineMessage(
        workspace.name,
        mode,
        activeOpObj?.nome ?? null,
        activeOpObj?.perguntas?.entrada_tecnica ?? null
      );
      pushFeed('sistema', startMsg.feedText);
      // pushFeed('ia', ...) already speaks focusText once via speakPtBr when voice is enabled
      pushFeed('ia', startMsg.focusText);
      if (!findBoletaRoi(sensorSlotsRef.current, 'qtd')) {
        pushFeed(
          'sistema',
          `Atenção: o workspace "${workspace.name}" ainda não tem a máscara QTD marcada (botão ROI). Sem ela, o OCR não detecta entradas e saídas.`
        );
        notify('Falta marcar a máscara QTD (botão ROI) neste workspace para detectar operações.', 'warn');
      } else {
        setAoVivoStage('cockpit');
        notify('Sessão iniciada. Foco no trading system e disciplina!', 'ok');
      }
      const [micOk] = await Promise.all([micPromise, capturePromise]);
      if (micOk && sessionActiveRef.current && !micMutedRef.current) {
        startVoiceRecognition(false);
      }
      // In Desktop mode, immediately move focus away or minimize Diário Vivo if on the boleta monitor,
      // and hold baseline/probe capture briefly so it never snapshots Diário Vivo's own white window!
      const qtdRoiForMin = findBoletaRoi(sensorSlotsRef.current, 'qtd');
      if (desktopMode && autoMinimizeOnStart && qtdRoiForMin) {
        const dApi = getDesktopApi();
        if (dApi?.minimizeWindow) {
          const boletaDisplayId = qtdRoiForMin.slot.desktopDisplayId || undefined;
          sessionUnoccludedAtMsRef.current = Date.now() + 650;
          void dApi.minimizeWindow(boletaDisplayId);
        }
      }
    } else {
      const wasBundleMode = bundleModeActiveRef.current;
      sessionActiveRef.current = false;
      sessionFlatGateRef.current = createInitialFlatGate(false);
      stopSpeaking();
      stopPreRollBanks();
      if (pendingBundlePostTradeRef.current) {
        await finalizePendingBundleRecording();
      }
      // Finalize any pending 10s post-trade recording cleanly before ending the session
      if (pendingPostTradeRef.current) {
        await finalizePendingPostTrade();
      }
      const stoppedBundleId = wasBundleMode ? bundleActiveIdRef.current : null;
      const stoppedVoiceRec = wasBundleMode ? localVoiceRecorderRef.current : null;
      const stoppedPreEntry = wasBundleMode ? pendingPreEntryAudioRef.current : null;
      if (stoppedVoiceRec) {
        localVoiceRecorderRef.current = null;
      }
      if (wasBundleMode) pendingPreEntryAudioRef.current = null;
      // Always save any active multi-screen recording before stopping tracks
      const recordedResult = hasActiveRecorder() ? await stopAutoRecorderAndGetBlobs() : null;
      const stoppedAudioBlob = stoppedVoiceRec ? await stopAudioOnlyRecorder(stoppedVoiceRec) : null;

      if (wasBundleMode) {
        if (
          stoppedBundleId != null &&
          ((recordedResult && recordedResult.tracks.length > 0) || stoppedAudioBlob || stoppedPreEntry)
        ) {
          bundleRecordingsMapRef.current.set(stoppedBundleId, {
            tracks: recordedResult?.tracks ?? [],
            screenCount: recordedResult?.screenCount ?? 0,
            audioBlob: stoppedAudioBlob,
            preEntryBlob: stoppedPreEntry,
          });
        } else if (recordedResult && recordedResult.tracks.length > 0) {
          queueReplayUpload(null, recordedResult.tracks, recordedResult.screenCount);
        }
        // Disable connector capture (synchronously seals any open/settling trade) and reconstruct all sealed bundles
        try {
          await fetch(DEFAULT_BUNDLE_CONFIG_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: false, rois: {} }),
          });
        } catch {
          // ignore
        }
        bundleInPositionRef.current = false;
        bundleActiveIdRef.current = null;
        trackedRef.current = emptyTrackedTrade();
        setTracked(emptyTrackedTrade());
        setSessionActive(false);
        setAoVivoStage('prep');
        setSessionStartMs(null);
        stopMicStream();
        pushFeed('sistema', `Sessão encerrada (${formatDuration(elapsedSec)}). Processando operações capturadas em segundo plano...`);
        void drainSealedBundles(true).then(() => {
          if (stoppedBundleId != null) {
            const leftover = bundleRecordingsMapRef.current.get(stoppedBundleId);
            if (leftover) {
              bundleRecordingsMapRef.current.delete(stoppedBundleId);
              if (leftover.tracks.length > 0) {
                queueReplayUpload(null, leftover.tracks, leftover.screenCount);
              }
            }
          }
        });
        return;
      }

      // Save any open AI-tracked trade before stopping screens (browser fallback mode)
      let createdOnStop: Operation | null = null;
      if (trackedRef.current.inPosition) {
        const exitSnap = captureCompositeFrameNow();
        if (exitSnap) {
          tradeKeyframesRef.current.push({
            id: makeSafeId('kf'),
            moment: 'SAIDA',
            label: KEYFRAME_MOMENT_META.SAIDA.label,
            capturedAt: nowIso(),
            capturedMs: Date.now(),
            elapsedSec: trackedRef.current.elapsedSec,
            pontos: trackedRef.current.lastPontos,
            resultadoAberto: trackedRef.current.lastResultadoAberto,
            imageDataUrl: exitSnap,
          });
        }
        const framesToSave = selectBestAuditKeyframes(tradeKeyframesRef.current, 6);
        tradeKeyframesRef.current = [];
        savedMepPtsRef.current = null;
        savedMenPtsRef.current = null;
        setLiveKeyframeCount(0);

        const draft = forceCloseTrackedTrade(trackedRef.current, {
          nowMs: Date.now(),
          nowIso: nowIso(),
          workspace,
          mode,
          activeOpKey: activeOpKey || null,
          extraTranscript: [{ time: nowTime(), role: 'sistema', text: 'Sessão encerrada com posição aberta.' }],
          origem: 'OCR_LOCAL',
          priorFeeCt: priorFeeCtRef.current,
        });
        trackedRef.current = emptyTrackedTrade();
        setTracked(emptyTrackedTrade());
        if (draft) {
          const created = await onCreateOperation(draft);
          if (created) {
            createdOnStop = created;
            if (framesToSave.length > 0) void saveTradeKeyframes(created.id, framesToSave);
            enqueueBackgroundAiFicha(created);
          }
        }
      }
      if (recordedResult && recordedResult.tracks.length > 0) {
        queueReplayUpload(createdOnStop, recordedResult.tracks, recordedResult.screenCount);
      }
      setSessionActive(false);
      setAoVivoStage('prep');
      setSessionStartMs(null);
      stopMicStream();
      pumpIdleWhisperQueue();
      pushFeed('sistema', `Sessão encerrada (${formatDuration(elapsedSec)}). Telas mantidas conectadas.`);
    }
  };

  const toggleMic = async () => {
    if (!micStreamRef.current || !micStreamRef.current.getAudioTracks().some((t) => t.readyState === 'live')) {
      speechUnsupportedRef.current = false;
      manualMicWantRef.current = true;
      const ok = await ensureMicStream();
      if (ok) startVoiceRecognition(true);
      return;
    }
    const nextMuted = !micMutedRef.current;
    micMutedRef.current = nextMuted;
    setMicMuted(nextMuted);
    micStreamRef.current.getAudioTracks().forEach((t) => {
      t.enabled = !nextMuted;
    });
    if (nextMuted) {
      manualMicWantRef.current = false;
      try {
        window.localStorage.setItem('dv_mic_auto_enabled', '0');
      } catch {
        // ignore
      }
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore
        }
        recognitionRef.current = null;
      }
      setMicListening(false);
      notify('Microfone silenciado (gravação e ditado pausados).', 'warn');
    } else {
      manualMicWantRef.current = true;
      try {
        window.localStorage.setItem('dv_mic_auto_enabled', '1');
      } catch {
        // ignore
      }
      startVoiceRecognition(true);
    }
  };

  const handleAction = async (action: 'COMPRA' | 'VENDA' | 'NA_PEDRA' | 'DESISTENCIA' | 'SAIDA') => {
    if (action === 'COMPRA' || action === 'VENDA') {
      if (pendingPostTradeRef.current) {
        await finalizePendingPostTrade();
      }
      if (!sessionActive) {
        setSessionActive(true);
        setSessionStartMs(Date.now());
      }
      if (screensRef.current.length > 0) {
        startAutoRecorder();
      }
      const line = pushFeed('trader', `Intenção de ${action} (${activeOpObj?.nome || 'Sem operacional'}).`);
      setOpenTrade({
        side: action,
        startedAt: nowIso(),
        startedMs: Date.now(),
        operacional: activeOpKey || null,
        transcript: [line],
      });
      if (activeOpObj?.perguntas?.entrada_tecnica) {
        const shortEntryQ = shortenLiveQuestion(activeOpObj.perguntas.entrada_tecnica, 6);
        if (shortEntryQ) {
          const q = pushFeed('ia', shortEntryQ);
          setOpenTrade((prev) => (prev ? { ...prev, transcript: [...prev.transcript, q] } : prev));
        }
      }
      return;
    }

    if (action === 'NA_PEDRA' || action === 'DESISTENCIA') {
      const kind: OperationKind = action;
      const started = openTrade?.startedAt || nowIso();
      const recordedResult = hasActiveRecorder() ? await stopAutoRecorderAndGetBlobs() : null;
      const line = pushFeed(
        'sistema',
        action === 'NA_PEDRA' ? 'Ordem ficou na pedra (não executou).' : 'Entrada cancelada / desistência.'
      );
      const created = await onCreateOperation({
        id: makeSafeId('op'),
        workspaceId: workspace.id,
        kind,
        mode,
        operacional: openTrade?.operacional ?? (activeOpKey || null),
        started_at: started,
        ended_at: nowIso(),
        side_visual: openTrade?.side ?? undefined,
        protocolo_verbal: Boolean(openTrade?.transcript?.length),
        lado_bateu: true,
        origem: 'COCKPIT_WEB',
        live_transcript: [...(openTrade?.transcript ?? []), line],
      });
      setOpenTrade(null);
      if (created && recordedResult && recordedResult.tracks.length > 0) {
        queueReplayUpload(created, recordedResult.tracks, recordedResult.screenCount);
      }
      notify(action === 'NA_PEDRA' ? 'Registrado: Na Pedra' : 'Registrado: Desistência', 'ok');
      return;
    }

    // SAIDA (Zerar) — keep recording until 10s after trader's post-trade answer
    const line = pushFeed('sistema', 'Posição zerada — operação gravada no diário.');
    const qExit = normalizeShortPostTradePrompt(activeOpObj?.perguntas?.pos_trade_sentimento);
    const qLine = pushFeed('ia', qExit);

    let created: Operation | undefined;
    if (trackedRef.current.inPosition) {
      const exitSnap = captureCompositeFrameNow();
      if (exitSnap) {
        tradeKeyframesRef.current.push({
          id: makeSafeId('kf'),
          moment: 'SAIDA',
          label: KEYFRAME_MOMENT_META.SAIDA.label,
          capturedAt: nowIso(),
          capturedMs: Date.now(),
          elapsedSec: trackedRef.current.elapsedSec,
          pontos: trackedRef.current.lastPontos,
          resultadoAberto: trackedRef.current.lastResultadoAberto,
          imageDataUrl: exitSnap,
        });
      }
      const framesToSave = selectBestAuditKeyframes(tradeKeyframesRef.current, 6);
      tradeKeyframesRef.current = [];
      savedMepPtsRef.current = null;
      savedMenPtsRef.current = null;
      setLiveKeyframeCount(0);

      const draft = forceCloseTrackedTrade(trackedRef.current, {
        nowMs: Date.now(),
        nowIso: nowIso(),
        workspace,
        mode,
        activeOpKey: activeOpKey || null,
        extraTranscript: [...(openTrade?.transcript ?? []), line, qLine],
        origem: 'OCR_LOCAL',
        priorFeeCt: priorFeeCtRef.current,
      });
      trackedRef.current = emptyTrackedTrade();
      setTracked(emptyTrackedTrade());
      if (draft) {
        created = await onCreateOperation(draft);
        if (created && framesToSave.length > 0) void saveTradeKeyframes(created.id, framesToSave);
      }
    } else {
      created = await onCreateOperation({
        id: makeSafeId('op'),
        workspaceId: workspace.id,
        kind: 'EXECUTADA',
        mode,
        operacional: openTrade?.operacional ?? (activeOpKey || null),
        started_at: openTrade?.startedAt || nowIso(),
        ended_at: nowIso(),
        side_visual: openTrade?.side,
        protocolo_verbal: Boolean(openTrade?.transcript?.length),
        lado_bateu: true,
        origem: 'COCKPIT_WEB',
        live_transcript: [...(openTrade?.transcript ?? []), line, qLine],
      });
    }

    setOpenTrade(null);
    if (created) {
      if (hasActiveRecorder()) {
        beginPostTradeWindow(created);
        pushFeed('sistema', 'Aguardando resposta pós-trade (gravação encerra 10s após sua resposta).');
      } else {
        enqueueBackgroundAiFicha(created);
      }
    }
    notify('Operação salva! Responda em voz alta para encerrar o replay em 10s.', 'ok');
  };

  const handleSendNote = (e: React.FormEvent) => {
    e.preventDefault();
    const txt = noteInput.trim();
    if (!txt) return;
    const line = pushFeed('trader', txt);
    if (openTrade) {
      setOpenTrade({ ...openTrade, transcript: [...openTrade.transcript, line] });
    }
    if (trackedRef.current.inPosition) {
      const isExitAnnounce = EXIT_ANNOUNCE_RE.test(txt);
      trackedRef.current = {
        ...trackedRef.current,
        transcript: [...trackedRef.current.transcript, line].slice(-100),
        ...(isExitAnnounce
          ? { pendingHesitMs: Date.now(), pendingHesitText: txt }
          : {}),
      };
    } else if (pendingPostTradeRef.current) {
      handlePostTradeTraderReply(line);
    }
    setNoteInput('');
  };

  const handleSaveCheckin = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingChk(true);
    try {
      await onCreateCheckin({
        id: makeSafeId('chk'),
        workspaceId: workspace.id,
        date: todayKey,
        emocional: chkEmo,
        dormiuBem: chkDormiu,
        problemaRecente: chkProblema,
        nota: chkNota.trim(),
      });
      setChkNota('');
      notify('Check-in pré-pregão salvo.', 'ok');
    } finally {
      setSavingChk(false);
    }
  };

  const costModeLabel =
    workspace.modo_custo === 'workspace' ? 'Taxa fixa WS' : workspace.modo_custo === 'profit' ? 'Espelho Profit' : 'Auto';

  return (
    <div className="space-y-4">
      {/* Sticky Top KPI & Stage Control Bar */}
      <div className="sticky top-[97px] xl:top-14 z-20 -mx-1 px-1 py-2 bg-slate-50/95 dark:bg-[#0B0F14]/95 backdrop-blur-sm border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="grid grid-cols-2 lg:grid-cols-12 gap-2.5 items-stretch">
          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] px-3.5 py-2.5 flex flex-col justify-between">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Sessão</div>
            <div className="mt-0.5 flex items-baseline justify-between gap-2">
              <span className={`text-lg font-bold font-mono tabular-nums ${sessionActive ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
                {sessionActive ? formatDuration(elapsedSec) : 'PARADO'}
              </span>
              <span
                className={`text-[11px] font-semibold truncate ${
                  tracked.inPosition
                    ? tracked.lado === 'COMPRA'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500'
                }`}
              >
                {tracked.inPosition
                  ? `${tracked.currentContratos ?? ''}${tracked.lado === 'COMPRA' ? 'C' : tracked.lado === 'VENDA' ? 'V' : ' ABERTA'}`
                  : openTrade
                    ? `${openTrade.side} aberta`
                    : 'Zerado'}
              </span>
            </div>
          </div>

          <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] px-3.5 py-2.5 flex flex-col justify-between min-w-0">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Operacional Ativo</div>
            <div className="mt-0.5 text-sm font-bold truncate text-sky-600 dark:text-sky-400">
              {activeOpObj?.nome || 'Nenhum'}
            </div>
            <div className="text-[11px] text-slate-500 truncate tabular-nums">
              {activeOpObj ? `Alvo: ${activeOpObj.duracao_esperada_seg}s · ${activeOpObj.ritmo_voz_gestao}` : 'Selecione no Cockpit'}
            </div>
          </div>

          <div className="lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] px-3.5 py-2.5 flex flex-col justify-between">
            <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Operações Hoje</div>
            <div className="mt-0.5 text-lg font-bold font-mono tabular-nums leading-tight">
              {todayOps.length}
              {workspace.max_ops_day ? (
                <span className="text-xs font-normal text-slate-500"> / {workspace.max_ops_day}</span>
              ) : null}
            </div>
            <div className="text-[11px] text-slate-500">{todayFinCount} com financeiro</div>
          </div>

          <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] px-3.5 py-2.5 flex flex-col justify-between">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">Líquido Hoje</span>
              <button
                type="button"
                onClick={onGoAjustes}
                className="text-[11px] font-medium text-sky-600 dark:text-sky-400 hover:underline"
              >
                {costModeLabel}
              </button>
            </div>
            <div
              className={`mt-0.5 text-lg font-bold font-mono tabular-nums leading-tight ${
                todayNet > 0 ? 'text-emerald-600 dark:text-emerald-400' : todayNet < 0 ? 'text-rose-600 dark:text-rose-400' : ''
              }`}
            >
              {formatMoney(todayNet, workspace.currency_symbol)}
            </div>
            {(maxLoss > 0 || goalDay > 0) && (
              <div className="mt-1 space-y-0.5">
                {todayNet < 0 && maxLoss > 0 && (
                  <div className="h-1 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-rose-500 transition-all" style={{ width: `${lossPct}%` }} />
                  </div>
                )}
                {todayNet > 0 && goalDay > 0 && (
                  <div className="h-1 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div className="h-full bg-emerald-500 transition-all" style={{ width: `${goalPct}%` }} />
                  </div>
                )}
                <div className="text-[10px] text-slate-500 font-mono tabular-nums truncate">
                  Stop: -{workspace.currency_symbol} {maxLoss} · Meta: +{workspace.currency_symbol} {goalDay}
                </div>
              </div>
            )}
          </div>

          <div className="col-span-2 lg:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-2 flex flex-col justify-between gap-1.5">
            <div
              role="group"
              aria-label="Alternar tela do Ao Vivo"
              className="grid grid-cols-2 rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-900"
            >
              <button
                type="button"
                aria-pressed={aoVivoStage === 'prep'}
                onClick={() => setAoVivoStage('prep')}
                className={`rounded-md py-1 text-[11px] font-semibold transition ${
                  aoVivoStage === 'prep'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Preparação
              </button>
              <button
                type="button"
                aria-pressed={aoVivoStage === 'cockpit'}
                onClick={() => setAoVivoStage('cockpit')}
                className={`rounded-md py-1 text-[11px] font-semibold transition ${
                  aoVivoStage === 'cockpit'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                }`}
              >
                Cockpit
              </button>
            </div>
            <button
              type="button"
              onClick={() => void toggleSession()}
              className={`w-full inline-flex items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold transition ${
                sessionActive
                  ? 'bg-rose-600 text-white hover:bg-rose-500'
                  : 'bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 hover:opacity-90'
              }`}
            >
              {sessionActive ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {sessionActive ? 'Encerrar Sessão' : 'Iniciar Sessão'}
            </button>
          </div>
        </div>
      </div>

      {/* TELA 1 — PREPARAÇÃO (kept inside viewport bounds in Cockpit mode so Chromium/Electron never freezes live video frames) */}
      <div
        aria-hidden={aoVivoStage === 'cockpit'}
        className={
          aoVivoStage === 'cockpit'
            ? 'fixed right-0 bottom-0 w-[4px] h-[4px] opacity-[0.01] pointer-events-none select-none overflow-hidden'
            : 'grid lg:grid-cols-12 gap-4'
        }
      >
        <div className="lg:col-span-8 space-y-4">
          {/* Multi-Screen Live AI Telemetry Panel */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Eye className={`w-4 h-4 ${sessionActive && screens.length > 0 && aiEnabled ? 'text-emerald-500 animate-pulse' : 'text-slate-400'}`} />
                <h2 className="text-sm font-bold">Monitoramento Multi-Tela & Olho do Sensor</h2>
                <span className="text-[11px] font-mono text-slate-500">
                  {screens.length}/4
                </span>
                {recordingNow && (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-rose-500 animate-pulse">
                    ● Gravando {describeMultiScreenLayout(screens.length)}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">

                <select
                  aria-label="Workspace ativo"
                  value={workspace.id}
                  onChange={(e) => onSwitchWorkspace(e.target.value)}
                  className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-900 dark:text-slate-100 max-w-[180px]"
                >
                  {workspaces.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
                {screens.length === 0 && (
                  <button
                    type="button"
                    disabled={guidedSlot !== null}
                    onClick={() => void addScreen(1, false)}
                    title="Conecta apenas a Tela 1 (Boleta) em 1 clique — mais rápido quando você não precisa gravar todos os monitores"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/45 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2.5 py-1 text-[11px] font-semibold hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <Monitor className="w-3 h-3" />
                    Só Tela 1 (1 clique)
                  </button>
                )}
                {pendingEnabledSlots.length > 0 && (
                  <button
                    type="button"
                    disabled={guidedSlot !== null}
                    onClick={() => void connectPendingPresetSlots()}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 px-2.5 py-1 text-[11px] font-semibold hover:bg-sky-500/20 disabled:opacity-50"
                  >
                    <Plus className="w-3 h-3" />
                    {screens.length === 0
                      ? `Conectar ${pendingEnabledSlots.length} telas`
                      : `Conectar pendentes (${pendingEnabledSlots.length})`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAdvancedToolsOpen((v) => !v)}
                  aria-expanded={advancedToolsOpen}
                  title="Ferramentas técnicas de OCR, máscaras, gravação manual e conciliação"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    advancedToolsOpen
                      ? 'border-sky-500/50 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  <SlidersHorizontal className="w-3 h-3" />
                  Avançado
                </button>
              </div>
            </div>

            {advancedToolsOpen && (
              <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 px-2.5 py-2">
                {screens.length > 0 && boletaCalib.hasQtd && (
                  <button
                    type="button"
                    onClick={captureQtdBaseline}
                    title="Capturar referência da linha Qtd quando estiver ZERADO (-)"
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                      hasBaseline
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    {hasBaseline ? 'Base OK' : 'Base Zerado'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowRoiOverlay((v) => !v)}
                  title="Mostrar ou ocultar caixas ROI e tarjas de privacidade"
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    showRoiOverlay
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-500'
                  }`}
                >
                  <Crosshair className="w-3 h-3" />
                  {showRoiOverlay ? 'Ver máscaras' : 'Máscaras ocultas'}
                </button>
                {screens.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => void toggleManualRecording()}
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                        recordingNow
                          ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-400'
                          : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Video className="w-3 h-3" />
                      {recordingNow ? 'Parar e salvar' : 'Gravar telas'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAiEnabled((v) => !v)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                        aiEnabled
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {aiEnabled ? 'OCR Ativo' : 'OCR Pausado'}
                    </button>
                    <button
                      type="button"
                      disabled={aiReading}
                      onClick={triggerSingleRead}
                      title="Testar OCR agora"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${aiReading ? 'animate-spin' : ''}`} />
                      Testar OCR
                    </button>
                    {!sessionActive && (
                      <button
                        type="button"
                        onClick={stopAllScreens}
                        title="Desconectar todas as telas compartilhadas"
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400 px-2.5 py-1 text-[11px] font-semibold hover:bg-rose-500/20"
                      >
                        <X className="w-3 h-3" />
                        Desconectar telas
                      </button>
                    )}
                  </>
                )}
                {onOpenProfitPaste && (
                  <button
                    type="button"
                    onClick={onOpenProfitPaste}
                    title="Cole (Ctrl+V) a Lista de Operações do Relatório de Performance do Profit Pro para conciliar MEP/MEN"
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/10 px-2.5 py-1 text-[11px] font-semibold text-sky-700 dark:text-sky-300 hover:bg-sky-500/20"
                  >
                    <ClipboardPaste className="w-3 h-3" />
                    Colar do Profit (MEP/MEN)
                  </button>
                )}
                {desktopMode && !bridgeReachable && (
                  <button
                    type="button"
                    disabled={restartingConnector}
                    onClick={() => {
                      const dApi = getDesktopApi();
                      if (dApi?.restartConnector) {
                        setRestartingConnector(true);
                        void dApi
                          .restartConnector()
                          .then((st) => {
                            if (st?.error) notify(st.error, 'warn');
                            else notify('Conector nativo reiniciado!', 'ok');
                          })
                          .finally(() => setRestartingConnector(false));
                      }
                    }}
                    title="Clique para reiniciar o Conector Windows Nativo"
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    <Radio className="w-3 h-3" />
                    {restartingConnector ? 'Reiniciando...' : 'Reiniciar Conector'}
                  </button>
                )}
                {!desktopMode && (
                  <>
                    <button
                      type="button"
                      onClick={() => setRtdEnabled((v) => !v)}
                      title="Conectar ao Conector Local Windows"
                      className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                        rtdEnabled && bridgeReachable
                          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <Radio className="w-3 h-3" />
                      {rtdEnabled && bridgeReachable ? 'Conector OK' : 'Conector Local'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setRtdGuideOpen(true)}
                      title="Baixar Conector Windows 1-clique"
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <Download className="w-3 h-3" />
                      Conector Windows
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Detected Profit Pro CSV Export Auto-Reconcile Banner (from local Windows Connector) */}
            {detectedExportFile && onCommitExecutions && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/45 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
                <span>
                  Novo relatório do Profit detectado na pasta monitorada: <strong>{detectedExportFile.name}</strong>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={reconcilingExport}
                    onClick={async () => {
                      setReconcilingExport(true);
                      try {
                        const rows = parseProfitText(detectedExportFile.content, workspace);
                        if (!rows.length) {
                          notify('Nenhuma operação válida encontrada nesse CSV.', 'warn');
                        } else {
                          const res = await onCommitExecutions(rows, {
                            onlyReconcile: true,
                            auditSource: 'PROFIT_CLIPBOARD_CSV',
                          });
                          notify(
                            `Camada 3 (CSV Profit): ${res.casadas} operação(ões) carimbadas com MEP/MEN oficiais${res.replayCasadas > 0 ? ` (${res.replayCasadas} de Replay)` : ''}!`,
                            'ok'
                          );
                        }
                        lastSeenExportMtimeRef.current = detectedExportFile.mtimeMs;
                        setDetectedExportFile(null);
                      } catch (err) {
                        notify(err instanceof Error ? err.message : 'Erro ao ler CSV do Profit.', 'err');
                      } finally {
                        setReconcilingExport(false);
                      }
                    }}
                    className="rounded-md bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-2.5 py-1 text-[11px] font-bold hover:opacity-90 disabled:opacity-50"
                  >
                    {reconcilingExport ? 'Conciliando...' : 'Conciliar MEP/MEN agora'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      lastSeenExportMtimeRef.current = detectedExportFile.mtimeMs;
                      setDetectedExportFile(null);
                    }}
                    className="rounded-md border border-emerald-500/40 px-2 py-1 text-[11px] font-semibold hover:bg-emerald-500/15"
                  >
                    Ignorar
                  </button>
                </div>
              </div>
            )}

            {/* Only show actionable calibration notice when QTD mask is not yet configured */}
            {!boletaCalib.hasQtd && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs">
                <span className="font-semibold text-amber-800 dark:text-amber-200">
                  Marque a máscara <strong>QTD</strong> para detectar entradas e saídas automaticamente.
                </span>
                <button
                  type="button"
                  onClick={() => setEditingSlot(screens[0]?.slot ?? 1)}
                  className="rounded-md bg-amber-500 text-slate-950 px-2.5 py-1 text-[11px] font-bold hover:opacity-90 shrink-0"
                >
                  Calibrar QTD / Boleta →
                </button>
              </div>
            )}

            {/* Subtle idle-queue processing indicator (only visible while reconstructing trades or audio offline) */}
            {(processingBundleNow || pendingBundlesCount > 0 || pendingAudioCount > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-[11px] text-sky-800 dark:text-sky-200">
                <span>
                  {processingBundleNow
                    ? 'Processando operação capturada em segundo plano (precisão máxima)...'
                    : pendingBundlesCount > 0
                      ? `${pendingBundlesCount} ${pendingBundlesCount === 1 ? 'operação capturada aguardando' : 'operações capturadas aguardando'} pausa para preenchimento da tabela.`
                      : `${pendingAudioCount} ${pendingAudioCount === 1 ? 'áudio salvo aguardando' : 'áudios salvos aguardando'} pausa para transcrição (0 tokens).`}
                </span>
              </div>
            )}

            {ocrProgress && (
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-xs text-sky-800 dark:text-sky-200 space-y-1">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span>Preparando motor OCR local no navegador (cache único)...</span>
                  <span>{Math.round(ocrProgress.progress * 100)}%</span>
                </div>
                <div className="h-1.5 rounded-full bg-sky-950/30 overflow-hidden">
                  <div
                    className="h-full bg-sky-500 transition-all"
                    style={{ width: `${Math.round(ocrProgress.progress * 100)}%` }}
                  />
                </div>
              </div>
            )}

            {ocrOccluded && (
              <div className="rounded-lg border border-amber-500/50 bg-amber-500/15 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 font-semibold">
                Boleta oculta por outra janela! Leitura congelada para não encerrar ou distorcer o trade aberto.
              </div>
            )}

            {/* Live telemetry readout grid */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] p-2.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Ativo / Lado</div>
                <div className="mt-0.5 text-xs font-bold font-mono truncate">
                  {tracked.inPosition ? (
                    <span className={tracked.lado === 'COMPRA' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {tracked.ativoBase || tracked.ativo || '—'} · {tracked.lado === 'COMPRA' ? 'C' : 'V'}
                    </span>
                  ) : (
                    <span className="text-slate-400">Zerado</span>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] p-2.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Contratos</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums">
                  {tracked.inPosition ? (
                    <>
                      {tracked.currentContratos ?? '—'}
                      {tracked.maxContratos != null &&
                      tracked.currentContratos != null &&
                      tracked.maxContratos > tracked.currentContratos ? (
                        <span className="text-[10px] font-normal text-amber-500 ml-1">
                          (máx {tracked.maxContratos})
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </div>
              </div>

              <div className={`rounded-lg border p-2.5 ${timeExceeded ? 'border-amber-500/60 bg-amber-500/10' : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14]'}`}>
                <div className="text-[10px] font-semibold uppercase text-slate-500">Tempo</div>
                <div className={`mt-0.5 text-xs font-bold font-mono tabular-nums ${timeExceeded ? 'text-amber-600 dark:text-amber-400' : ''}`}>
                  {tracked.inPosition ? formatDuration(tracked.elapsedSec) : <span className="text-slate-400">—</span>}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] p-2.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Pontos</div>
                <div
                  className={`mt-0.5 text-xs font-bold font-mono tabular-nums ${
                    (tracked.lastPontos ?? 0) > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : (tracked.lastPontos ?? 0) < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-400'
                  }`}
                >
                  {tracked.inPosition && tracked.lastPontos != null
                    ? `${tracked.lastPontos > 0 ? '+' : ''}${tracked.lastPontos}`
                    : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-2.5">
                <div className="text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">MEP (Máx +)</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  {tracked.mep != null ? `+${tracked.mep} pts` : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2.5">
                <div className="text-[10px] font-semibold uppercase text-rose-700 dark:text-rose-400">MEN (Máx -)</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                  {tracked.men != null ? `${tracked.men} pts` : '—'}
                </div>
              </div>
            </div>

            {tracked.inPosition && (tracked.precoEntrada != null || tracked.lastResultadoAberto != null) && (
              <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-600 dark:text-slate-300 px-1">
                <span>
                  Médio: <strong>{tracked.precoEntrada ?? '—'}</strong>
                </span>
                <span>
                  Atual: <strong>{tracked.lastPrecoAtual ?? '—'}</strong>
                </span>
                <span>
                  Aberto:{' '}
                  <strong
                    className={
                      (tracked.lastResultadoAberto ?? 0) > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : (tracked.lastResultadoAberto ?? 0) < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : ''
                    }
                  >
                    {formatMoney(tracked.lastResultadoAberto, workspace.currency_symbol)}
                  </strong>
                </span>
                {tracked.adicaoDetected && (
                  <span className="text-amber-600 dark:text-amber-400 font-semibold">
                    Adição de lote detectada
                  </span>
                )}
                {liveKeyframeCount > 0 && (
                  <span className="text-sky-600 dark:text-sky-400 font-semibold">
                    {liveKeyframeCount} print{liveKeyframeCount === 1 ? '' : 's'}-chave
                  </span>
                )}
              </div>
            )}

            {/* Capture diagnostic banner (e.g. iframe permissions policy) */}
            {captureError && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span className="leading-relaxed">{captureError}</span>
                {captureBlockedByFrame &&
                  typeof window !== 'undefined' &&
                  (window.location.hostname.startsWith('ais-dev-') ? (
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard?.writeText(window.location.href).then(
                          () => notify('Link copiado! Abra no perfil dono do projeto ou use o link publicado.', 'ok'),
                          () => notify('Não foi possível copiar o link.', 'warn')
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded-md bg-amber-500 text-slate-950 px-2.5 py-1 text-[11px] font-bold hover:opacity-90 shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Copiar link
                    </button>
                  ) : (
                    <a
                      href={window.location.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-md bg-amber-500 text-slate-950 px-2.5 py-1 text-[11px] font-bold hover:opacity-90 shrink-0"
                    >
                      <ExternalLink className="w-3 h-3" />
                      Abrir em nova aba
                    </a>
                  ))}
              </div>
            )}

            {/* Mic status banner if denied/missing */}
            {micError && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span>{micError}</span>
                <button
                  type="button"
                  onClick={() => void toggleMic()}
                  className="inline-flex items-center gap-1 rounded-md bg-amber-500 text-slate-950 px-2.5 py-1 text-[11px] font-bold hover:opacity-90 shrink-0"
                >
                  <Mic className="w-3 h-3" />
                  Tentar novamente
                </button>
              </div>
            )}

            {/* Guided preset connection hint */}
            {guidedSlot !== null && (
              <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-800 dark:text-sky-200 flex items-center gap-2">
                <Monitor className="w-4 h-4 animate-pulse shrink-0" />
                <span>
                  Selecione no seletor do navegador a janela da{' '}
                  <strong>
                    Tela {guidedSlot} — {sensorSlots.find((s) => s.slot === guidedSlot)?.name}
                  </strong>
                  . (Se você já compartilhou antes, o app reconhece e encaixa no slot certo automaticamente.)
                </span>
              </div>
            )}

            {/* Active Monitor Slots Grid (hides empty Tela 3 / Tela 4 behind "+ Adicionar tela") */}
            {(() => {
              const visibleSlots = sensorSlots.filter(
                (slotCfg) =>
                  slotCfg.slot === 1 ||
                  screens.some((sc) => sc.slot === slotCfg.slot) ||
                  Boolean(slotCfg.desktopDisplayId || slotCfg.desktopBounds || slotCfg.desktopDisplayName) ||
                  slotCfg.rois.length > 0 ||
                  revealedExtraSlots.includes(slotCfg.slot)
              );
              const hiddenSlots = sensorSlots.filter(
                (slotCfg) => !visibleSlots.some((v) => v.slot === slotCfg.slot)
              );
              return (
                <>
                  <div className={`grid grid-cols-1 ${visibleSlots.length >= 2 ? 'sm:grid-cols-2' : ''} gap-2.5`}>
                    {visibleSlots.map((slotCfg) => {
                      const liveScreen = screens.find((sc) => sc.slot === slotCfg.slot) ?? null;
                      return (
                        <ScreenSlotCard
                          key={slotCfg.slot}
                          slotConfig={slotCfg}
                          screen={liveScreen}
                          showRoiOverlay={showRoiOverlay}
                          isGuidedTarget={guidedSlot === slotCfg.slot}
                          canSwap={screens.length >= 2}
                          pausePreview={false}
                          isDesktopMode={desktopMode}
                          desktopDisplays={desktopDisplays}
                          onVideoRef={registerVideoRef}
                          onConnect={(slot) => void addScreen(slot, false)}
                          onDisconnect={removeScreen}
                          onSwap={swapScreenSlot}
                          onEditRoi={(slot) => setEditingSlot(slot)}
                          onBindDesktopDisplay={(slot, displayId) => void handleBindDesktopDisplay(slot, displayId)}
                        />
                      );
                    })}
                  </div>
                  {hiddenSlots.length > 0 && (
                    <div className="flex items-center justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          const next = hiddenSlots[0];
                          if (!next) return;
                          setRevealedExtraSlots((prev) =>
                            prev.includes(next.slot) ? prev : [...prev, next.slot]
                          );
                          if (!desktopMode) {
                            void addScreen(next.slot, false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 px-3 py-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:border-emerald-500/60 hover:text-emerald-600 dark:hover:text-emerald-400 transition"
                      >
                        <Monitor className="w-3.5 h-3.5" />
                        + Adicionar tela (Tela {hiddenSlots[0].slot} · {hiddenSlots[0].name})
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {desktopMode ? (
                <>
                  <strong>App Desktop Windows ativo:</strong> escolha o monitor de cada slot 1 única vez por workspace —
                  sempre que você abrir ou trocar de workspace, todas as telas conectam sozinhas sem pop-up.
                </>
              ) : (
                <>
                  Os 4 slots, as máscaras <strong>ROI</strong> e a ordem de cada monitor ficam salvos neste workspace. Por
                  segurança do Chrome, é preciso confirmar cada tela 1 vez ao iniciar — depois o app encaixa no slot salvo
                  automaticamente (use <strong>Trocar</strong> se algum monitor cair invertido).
                </>
              )}
            </p>

            {/* Latest AI observation / error */}
            {aiError ? (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
                {aiError}
              </div>
            ) : tracked.lastObservacao ? (
              <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 dark:bg-[#0B0F14] border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs">
                <span className="text-slate-700 dark:text-slate-200 truncate">
                  <strong className="text-emerald-600 dark:text-emerald-400 mr-1.5">OCR:</strong>
                  {tracked.lastObservacao}
                </span>
                <span className="text-[10px] font-mono text-slate-400 shrink-0 tabular-nums">
                  {tracked.readsCount} leituras · {tracked.lastConfianca || '—'}
                </span>
              </div>
            ) : null}
          </div>
        </div>

        {/* Right column: Check-in Pré-Pregão + compact Session Controls */}
        <div className="lg:col-span-4 space-y-3 lg:sticky lg:top-44 self-start">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold inline-flex items-center gap-1.5">
                <HeartPulse className="w-4 h-4 text-emerald-500" />
                Check-in Pré-Pregão
              </h2>
              {todayCheckin && (
                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                  Feito ({todayCheckin.emocional})
                </span>
              )}
            </div>
            <form onSubmit={(e) => void handleSaveCheckin(e)} className="space-y-2 text-xs">
              <div className="grid grid-cols-3 gap-1.5">
                {(['BOM', 'NEUTRO', 'RUIM'] as EmotionalState[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setChkEmo(st)}
                    className={`rounded-lg border py-1 font-semibold transition ${
                      chkEmo === st
                        ? st === 'BOM'
                          ? 'border-emerald-500 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : st === 'NEUTRO'
                            ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                            : 'border-rose-500 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-500'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={chkDormiu} onChange={(e) => setChkDormiu(e.target.checked)} className="accent-emerald-500" />
                  Dormi bem
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" checked={chkProblema} onChange={(e) => setChkProblema(e.target.checked)} className="accent-rose-500" />
                  Distração recente
                </label>
              </div>
              <textarea
                value={chkNota}
                onChange={(e) => setChkNota(e.target.value)}
                rows={2}
                placeholder="Lembrete de disciplina para o dia..."
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-2.5 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={savingChk}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 py-1.5 font-semibold transition"
              >
                {savingChk ? 'Salvando...' : 'Salvar Check-in do Dia'}
              </button>
            </form>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
            <h2 className="text-sm font-bold">Controle de Sessão</h2>
            {(() => {
              const qtdTarget = findBoletaRoi(sensorSlots, 'qtd');
              const qtdVideo = qtdTarget ? getVideoForBoletaSlot(qtdTarget.slot.slot) : null;
              return (
                <QtdZoomPreview
                  slot={qtdTarget?.slot.slot ?? screens[0]?.slot ?? 1}
                  roi={qtdTarget?.roi ?? null}
                  videoEl={qtdVideo}
                  lastQtdRaw={lastQtdRaw}
                  paused={guidedSlot !== null || aoVivoStage === 'cockpit' || previewHidden}
                  onCalibrate={(slot) => setEditingSlot(slot)}
                />
              );
            })()}

            <button
              type="button"
              onClick={() => void toggleSession()}
              className={`w-full inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-bold transition ${
                sessionActive
                  ? 'bg-rose-600 text-white hover:bg-rose-500'
                  : 'bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 hover:opacity-90'
              }`}
            >
              {sessionActive ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              {sessionActive ? 'Encerrar Sessão' : 'Iniciar Sessão'}
            </button>

            {desktopMode && (() => {
              const boletaSlot = findBoletaRoi(sensorSlots, 'qtd')?.slot ?? sensorSlots[0];
              const boletaDispId = boletaSlot?.desktopDisplayId || null;
              const overlapsBoleta = Boolean(windowDisplayId && boletaDispId && windowDisplayId === boletaDispId);
              return (
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={autoMinimizeOnStart}
                      onChange={(e) => setAutoMinimizeOnStart(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-700 accent-emerald-500"
                    />
                    <span>Minimizar janela ao iniciar sessão (evita cobrir a boleta)</span>
                  </label>
                  {overlapsBoleta && (
                    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200 leading-snug">
                      O Diário Vivo está no mesmo monitor da boleta (Tela {boletaSlot?.slot ?? 1}).{' '}
                      {autoMinimizeOnStart
                        ? 'Ele será minimizado automaticamente ao iniciar.'
                        : 'Arraste para outro monitor ou ative a minimização acima.'}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Microphone Device Selector + Live Signal Meter + Zero-Token Local Transcription */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="dv-mic-select" className="text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                  {micStreamActive && !micMuted ? (
                    <Mic className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <MicOff className="w-3.5 h-3.5 text-slate-400" />
                  )}
                  Microfone
                </label>
                <button
                  type="button"
                  onClick={() => void toggleMic()}
                  className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
                    micStreamActive && !micMuted
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : micMuted
                        ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {micStreamActive && !micMuted ? 'Silenciar' : micMuted ? 'Reativar' : 'Testar / Ativar'}
                </button>
              </div>
              <select
                id="dv-mic-select"
                value={selectedMicId}
                onChange={(e) => void handleSelectMicDevice(e.target.value)}
                className="w-full rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0B0F14] px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200"
              >
                <option value="">Padrão do Windows</option>
                {micDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
              <div className="space-y-1">
                <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    ref={micBarSetupRef}
                    className="h-full bg-emerald-500 transition-[width] duration-100"
                    style={{ width: micStreamActive && !micMuted ? '4%' : '0%' }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] text-slate-500">
                  <span>
                    {localSttState?.status === 'loading_model'
                      ? `Preparando Whisper local${localSttState.progressPct != null ? ` (${localSttState.progressPct}%)` : '...'}`
                      : localSttState?.status === 'transcribing'
                        ? 'Transcrevendo áudio local (0 tokens)...'
                        : desktopMode
                          ? 'Áudio salvo — transcrição automática quando zerado (0 tokens)'
                          : 'Áudio no replay + transcrição gratuita'}
                  </span>
                  {micStreamActive && !micMuted && (
                    <span className="font-mono text-emerald-600 dark:text-emerald-400">ON</span>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-medium text-slate-500">Modo do Copiloto</div>
              <div className="grid grid-cols-3 rounded-lg border border-slate-200 dark:border-slate-700 p-0.5 bg-slate-100 dark:bg-slate-900">
                {(['TREINO', 'GESTAO', 'REGISTRO'] as SessionMode[]).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMode(m)}
                    className={`rounded-md py-1 text-xs font-semibold transition ${
                      mode === m ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs' : 'text-slate-500'
                    }`}
                  >
                    {m === 'TREINO' ? 'Treino' : m === 'GESTAO' ? 'Gestão' : 'Registro'}
                  </button>
                ))}
              </div>
            </div>

            {/* Per-operation replay storage indicator (always saved in IndexedDB -> Replays tab) */}
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-2.5 space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-100">
                  <Video className={`w-3.5 h-3.5 ${recordingNow ? 'text-rose-500 animate-pulse' : 'text-emerald-500'}`} />
                  Replays por Operação
                </span>
                <span className="text-[10px] font-semibold font-mono text-slate-500">
                  {recordingNow
                    ? `Gravando ${screens.length}t...`
                    : `${recordings.length} vídeo${recordings.length === 1 ? '' : 's'}`}
                </span>
              </div>

              <div className="rounded-md bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-2.5 py-1.5 text-[11px] text-slate-600 dark:text-slate-300 leading-snug space-y-1">
                {desktopMode ? (
                  <>
                    <div>
                      <strong className="text-emerald-600 dark:text-emerald-400">Pasta local automática:</strong>{' '}
                      salvo direto no Windows e pronto na aba <strong>Replays</strong>.
                    </div>
                    {desktopReplaysDir && (
                      <div className="text-[10px] font-mono text-sky-600 dark:text-sky-400 truncate" title={desktopReplaysDir}>
                        {desktopReplaysDir}
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div>
                      <strong className="text-emerald-600 dark:text-emerald-400">Onde salva:</strong>{' '}
                      direto neste navegador (aparece pronto na aba <strong>Replays</strong>).
                    </div>
                    {saveFolderName && (
                      <div className="text-[10px] font-mono text-sky-600 dark:text-sky-400 truncate">
                        + Cópia automática em: {saveFolderName}/
                      </div>
                    )}
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {desktopMode ? (
                  <button
                    type="button"
                    onClick={() => void getDesktopApi()?.openReplaysFolder(workspace.id)}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 px-2 py-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    <FolderOpen className="w-3 h-3" />
                    Abrir pasta de Replays
                  </button>
                ) : supportsDirectoryPicker() ? (
                  <button
                    type="button"
                    onClick={() => void handleChooseSaveFolder()}
                    className="flex-1 inline-flex items-center justify-center gap-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 px-2 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200"
                  >
                    <FolderOpen className="w-3 h-3 text-sky-500" />
                    {saveFolderName ? 'Trocar pasta PC' : 'Salvar também no PC'}
                  </button>
                ) : null}
                {screens.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void toggleManualRecording()}
                    className={`flex-1 inline-flex items-center justify-center gap-1 rounded-md border py-1 px-2 text-[10px] font-bold transition ${
                      recordingNow
                        ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25'
                        : 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20'
                    }`}
                  >
                    <Video className="w-3 h-3" />
                    {recordingNow ? 'Parar e salvar' : 'Gravar agora'}
                  </button>
                )}
              </div>

              {recordings.length > 0 && (
                <div className="space-y-1.5 pt-2 border-t border-slate-200 dark:border-slate-800 max-h-32 overflow-y-auto">
                  {recordings.map((rec) => (
                    <div
                      key={rec.id}
                      className="rounded border border-slate-200 dark:border-slate-700/80 bg-white dark:bg-[#11161E] p-1.5 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2 text-[10px]">
                        <span className="font-mono truncate text-slate-700 dark:text-slate-200" title={rec.fileName}>
                          {rec.fileName}
                        </span>
                        <span className="shrink-0 font-mono text-slate-500">
                          {rec.screenCount}t · {rec.sizeMb}MB
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5 text-[10px]">
                        <button
                          type="button"
                          onClick={() => {
                            if (previewRec?.url) URL.revokeObjectURL(previewRec.url);
                            setPreviewRec({ rec, url: URL.createObjectURL(rec.blob) });
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-amber-600 dark:text-amber-400 hover:underline"
                        >
                          <Play className="w-2.5 h-2.5" />
                          Assistir
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (rec.tracks.length > 1) {
                              rec.tracks.forEach((t, idx) => {
                                window.setTimeout(() => handleDownloadBlob(t.blob, t.fileName), idx * 220);
                              });
                            } else {
                              handleDownloadBlob(rec.blob, rec.tracks[0]?.fileName ?? rec.fileName);
                            }
                          }}
                          className="inline-flex items-center gap-1 font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                        >
                          <Download className="w-2.5 h-2.5" />
                          {rec.tracks.length > 1 ? `Baixar (${rec.tracks.length})` : 'Baixar'}
                        </button>
                        {rec.opId && (
                          <button
                            type="button"
                            onClick={() => onOpenReplay(rec.opId!)}
                            className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400 hover:underline"
                          >
                            <ExternalLink className="w-2.5 h-2.5" />
                            Replays
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* TELA 2 — OPERANDO (COCKPIT): clean focused trading view with zero vertical layout shift */}
      {aoVivoStage === 'cockpit' && (
        <div className="space-y-3">
          {/* Compact Fixed-Height Live Telemetry Strip + Discrete Prep Return */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] px-4 py-2.5 space-y-2">
            <div className="flex items-center justify-between gap-2 min-h-[28px]">
              <div className="flex items-center gap-2 min-w-0 overflow-hidden">
                <Eye className={`w-4 h-4 shrink-0 ${sessionActive && screens.length > 0 && aiEnabled ? 'text-emerald-500 animate-pulse' : 'text-slate-400'}`} />
                <span className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200 shrink-0">
                  Leitura ao Vivo
                </span>
                <span className="text-[11px] font-mono text-slate-500 shrink-0">
                  {screens.length}/4 telas
                </span>
                {sessionActive && aiEnabled && (
                  <>
                    <span
                      data-testid="live-engine-badge"
                      title={
                        bundleModeActive
                          ? `Conector nativo v${bundleDiag?.connectorVersion || '—'} · ${bundleDiag?.phase || 'IDLE'}${
                              bundleDiag?.lastError ? ` · Aviso: ${bundleDiag.lastError}` : ''
                            } · px(G:${bundleDiag?.lastBuyPx ?? 0} R:${bundleDiag?.lastRedPx ?? 0} B:${bundleDiag?.lastBrightPx ?? 0})`
                          : bundleEngineError || 'Aguardando conector nativo Windows'
                      }
                      className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                        bundleModeActive
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      }`}
                    >
                      {bundleModeActive
                        ? `Nativo ${hfActualHz > 0 ? `${hfActualHz} Hz` : '30/90 Hz'}`
                        : 'OCR Navegador'}
                    </span>
                    {!bundleModeActive && (
                      <>
                        <button
                          type="button"
                          disabled={restartingConnector}
                          onClick={() => {
                            const dApi = getDesktopApi();
                            if (desktopMode && dApi?.restartConnector) {
                              setRestartingConnector(true);
                              void dApi
                                .restartConnector()
                                .then((st) => {
                                  if (st?.error) {
                                    setBundleEngineError(st.error);
                                    notify(st.error, 'warn');
                                  } else {
                                    notify('Conector 90 Hz ativado!', 'ok');
                                  }
                                  setBundleRetryNonce((n) => n + 1);
                                })
                                .catch((err) => {
                                  const msg = err instanceof Error ? err.message : 'Falha ao reiniciar conector';
                                  setBundleEngineError(msg);
                                  notify(msg, 'warn');
                                })
                                .finally(() => setRestartingConnector(false));
                            } else {
                              setBundleRetryNonce((n) => n + 1);
                            }
                          }}
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 shrink-0 transition"
                        >
                          {restartingConnector ? 'Ativando...' : 'Ativar Conector 90 Hz'}
                        </button>
                        {bundleEngineError && (
                          <span
                            title={bundleEngineError}
                            className="text-[10px] text-amber-600 dark:text-amber-400 truncate max-w-[180px]"
                          >
                            {bundleEngineError}
                          </span>
                        )}
                      </>
                    )}
                  </>
                )}
                {nativeVideoStatus?.running && (
                  <span
                    data-testid="native-video-badge"
                    title={`Buffer circular em RAM: ${nativeVideoStatus.ringBufferedSec}s (${Math.round(nativeVideoStatus.ringRamKb / 1024)} MB) · Boleta: ${nativeVideoStatus.boletaBackend}`}
                    className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-700 dark:text-sky-300 shrink-0"
                  >
                    {formatNativeVideoBadge(nativeVideoStatus)}
                  </span>
                )}
                {recordingNow && (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-rose-500 animate-pulse shrink-0">
                    ● {postTradeTailActive ? 'Pós-trade (+10s)' : 'Gravando'}
                  </span>
                )}
                {!recordingNow && (nativeVideoStatus?.running || preRollReady) && (
                  <span className="text-[10px] font-mono font-semibold text-emerald-600 dark:text-emerald-400 shrink-0">
                    · Pré-roll {nativeVideoStatus?.running ? `${Math.round(nativeVideoStatus.ringBufferedSec || 30)}s RAM` : '20s'}
                  </span>
                )}
                {liveResDia != null && (
                  <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                    · Res. Dia:{' '}
                    <strong className={liveResDia < 0 ? 'text-rose-600 dark:text-rose-400' : liveResDia > 0 ? 'text-emerald-600 dark:text-emerald-400' : ''}>
                      {formatMoney(liveResDia, workspace.currency_symbol)}
                    </strong>
                  </span>
                )}
                {(processingBundleNow || pendingBundlesCount > 0) && (
                  <span className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 shrink-0">
                    · {processingBundleNow ? 'Processando operação...' : `${pendingBundlesCount} op. na fila`}
                  </span>
                )}
                {!processingBundleNow && pendingBundlesCount === 0 && pendingAudioCount > 0 && (
                  <span className="text-[10px] font-semibold text-sky-600 dark:text-sky-400 shrink-0">
                    · {pendingAudioCount} áudio na fila
                  </span>
                )}
                {ocrProgress && (
                  <span className="text-[10px] font-mono font-semibold text-sky-600 dark:text-sky-400 shrink-0">
                    · Carregando OCR {Math.round(ocrProgress.progress * 100)}%
                  </span>
                )}
                {ocrOccluded && (
                  <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400 truncate">
                    · Boleta oculta (congelada)
                  </span>
                )}
                {aiError && !ocrOccluded && (
                  <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 truncate" title={aiError}>
                    · {aiError}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {screens.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setLightRecordMode((v) => !v)}
                    title="Gravação Leve grava apenas a tela principal (1 encoder, peso mínimo no mouse)"
                    className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                      lightRecordMode
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {lightRecordMode ? 'Gravar: 1 tela (Leve)' : `Gravar: ${screens.length} telas`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAutoAiFicha((v) => !v)}
                  title="Preenche a Ficha Técnica em segundo plano entre trades (sem sobrecarregar)"
                  className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                    autoAiFicha
                      ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-500'
                  }`}
                >
                  {autoAiFicha ? 'Ficha IA Auto' : 'Ficha IA Manual'}
                </button>
                {screens.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAiEnabled((v) => !v)}
                    className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                      aiEnabled
                        ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                        : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {aiEnabled ? 'OCR Ativo' : 'OCR Pausado'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAoVivoStage('prep')}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Monitor className="w-3 h-3" />
                  Ajustar telas / ROIs
                </button>
              </div>
            </div>

            {micError && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-800 dark:text-amber-200 flex items-center justify-between gap-2">
                <span>{micError}</span>
                <button
                  type="button"
                  onClick={() => void toggleMic()}
                  className="inline-flex items-center gap-1 rounded-md bg-amber-500 text-slate-950 px-2 py-0.5 text-[11px] font-bold hover:opacity-90 shrink-0"
                >
                  <Mic className="w-3 h-3" />
                  Tentar novamente
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Ativo / Lado</div>
                <div className="mt-0.5 text-xs font-bold font-mono truncate">
                  {tracked.inPosition ? (
                    <span className={tracked.lado === 'COMPRA' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {tracked.ativoBase || tracked.ativo || '—'} · {tracked.lado === 'COMPRA' ? 'C' : 'V'}
                    </span>
                  ) : (
                    <span className="text-slate-400">Zerado</span>
                  )}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Contratos</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums truncate whitespace-nowrap">
                  {tracked.inPosition ? (
                    <>
                      {tracked.currentContratos ?? '—'}
                      {tracked.qtdTotalGirada > (tracked.currentContratos ?? 0) ? (
                        <span className="text-[10px] font-normal text-amber-500 ml-1">
                          (giro {tracked.qtdTotalGirada})
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </div>
              </div>

              <div className={`rounded-lg border px-2.5 py-1.5 ${timeExceeded ? 'border-amber-500/60 bg-amber-500/10' : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14]'}`}>
                <div className="text-[10px] font-semibold uppercase text-slate-500">Tempo</div>
                <div className={`mt-0.5 text-xs font-bold font-mono tabular-nums ${timeExceeded ? 'text-amber-600 dark:text-amber-400' : ''}`}>
                  {tracked.inPosition ? formatDuration(tracked.elapsedSec) : <span className="text-slate-400">—</span>}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase text-slate-500">Pontos</div>
                <div
                  className={`mt-0.5 text-xs font-bold font-mono tabular-nums ${
                    (tracked.lastPontos ?? 0) > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : (tracked.lastPontos ?? 0) < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-400'
                  }`}
                >
                  {tracked.inPosition && tracked.lastPontos != null
                    ? `${tracked.lastPontos > 0 ? '+' : ''}${tracked.lastPontos}`
                    : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase text-emerald-700 dark:text-emerald-400">MEP (Máx +)</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
                  {tracked.mep != null ? `+${tracked.mep} pts` : '—'}
                </div>
              </div>

              <div className="rounded-lg border border-rose-500/30 bg-rose-500/5 px-2.5 py-1.5">
                <div className="text-[10px] font-semibold uppercase text-rose-700 dark:text-rose-400">MEN (Máx -)</div>
                <div className="mt-0.5 text-xs font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
                  {tracked.men != null ? `${tracked.men} pts` : '—'}
                </div>
              </div>
            </div>

            {/* Always-mounted fixed-height telemetry footer so entering/exiting never shifts layout vertically */}
            <div className="flex items-center gap-4 text-[11px] font-mono text-slate-600 dark:text-slate-300 px-0.5 h-5 overflow-hidden whitespace-nowrap">
              <span>
                Médio:{' '}
                <strong>
                  {tracked.inPosition && tracked.entryPriceRaw != null
                    ? roundHalfUp(tracked.entryPriceRaw, 2)
                    : tracked.inPosition && tracked.precoEntrada != null
                      ? tracked.precoEntrada
                      : '—'}
                </strong>
              </span>
              <span>
                Atual: <strong>{tracked.inPosition && tracked.lastPrecoAtual != null ? tracked.lastPrecoAtual : '—'}</strong>
              </span>
              <span>
                Aberto:{' '}
                <strong
                  className={
                    tracked.inPosition && (tracked.lastResultadoAberto ?? 0) > 0
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : tracked.inPosition && (tracked.lastResultadoAberto ?? 0) < 0
                        ? 'text-rose-600 dark:text-rose-400'
                        : ''
                  }
                >
                  {tracked.inPosition && tracked.lastResultadoAberto != null
                    ? formatMoney(tracked.lastResultadoAberto, workspace.currency_symbol)
                    : '—'}
                </strong>
              </span>
              {tracked.inPosition && tracked.adicaoDetected && (
                <span className="text-amber-600 dark:text-amber-400 font-semibold">
                  Adição de lote
                </span>
              )}
              {tracked.inPosition && liveKeyframeCount > 0 && (
                <span className="text-sky-600 dark:text-sky-400 font-semibold">
                  {liveKeyframeCount} print{liveKeyframeCount === 1 ? '' : 's'}-chave
                </span>
              )}
            </div>
          </div>

          {/* Playbook selector + Trade pad */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">Operacional Ativo & Mesa de Disparo</h2>
              <span className="text-xs text-slate-500">Selecione o setup antes do clique</span>
            </div>

            {opEntries.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {opEntries.map(([key, op]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setActiveOpKey(key)}
                    className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                      activeOpKey === key
                        ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:text-sky-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-slate-400 dark:hover:border-slate-500'
                    }`}
                  >
                    {op.nome}
                  </button>
                ))}
              </div>
            ) : (
              <div className="text-xs text-slate-500">Nenhum operacional cadastrado neste workspace.</div>
            )}

            {activeOpObj && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-3 text-xs space-y-1.5">
                <div className="font-semibold text-slate-700 dark:text-slate-200">
                  Motivadores obrigatórios ({activeOpObj.motivadores.filter((m) => m.obrigatorio).length})
                </div>
                <ul className="grid sm:grid-cols-2 gap-1 text-slate-600 dark:text-slate-400">
                  {activeOpObj.motivadores
                    .filter((m) => m.obrigatorio)
                    .map((m) => (
                      <li key={m.id} className="flex items-center gap-2">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
                        <span>{m.texto}</span>
                      </li>
                    ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
              <button
                type="button"
                onClick={() => void handleAction('COMPRA')}
                className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 p-3 text-left transition"
              >
                <div className="flex items-center gap-1.5 text-sm font-bold">
                  <ArrowUpRight className="w-4 h-4" />
                  Compra
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">Intenção C</div>
              </button>
              <button
                type="button"
                onClick={() => void handleAction('VENDA')}
                className="rounded-xl border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 p-3 text-left transition"
              >
                <div className="flex items-center gap-1.5 text-sm font-bold">
                  <ArrowDownRight className="w-4 h-4" />
                  Venda
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">Intenção V</div>
              </button>
              <button
                type="button"
                onClick={() => void handleAction('NA_PEDRA')}
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 dark:text-amber-300 p-3 text-left transition"
              >
                <div className="flex items-center gap-1.5 text-sm font-bold">
                  <Clock className="w-4 h-4" />
                  Na Pedra
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">Não executou</div>
              </button>
              <button
                type="button"
                onClick={() => void handleAction('DESISTENCIA')}
                className="rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/70 hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 p-3 text-left transition"
              >
                <div className="flex items-center gap-1.5 text-sm font-bold">
                  <Ban className="w-4 h-4" />
                  Desisti
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">Cancelada</div>
              </button>
              <button
                type="button"
                onClick={() => void handleAction('SAIDA')}
                className="col-span-2 sm:col-span-1 rounded-xl border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 text-sky-700 dark:text-sky-300 p-3 text-left transition"
              >
                <div className="flex items-center gap-1.5 text-sm font-bold">
                  <Square className="w-4 h-4" />
                  Zerar
                </div>
                <div className="text-[11px] opacity-80 mt-0.5">Gravar trade</div>
              </button>
            </div>
          </div>

          {/* Live Event / Transcript Feed */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#11161E] p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold">Registro Ao Vivo (Voz & Notas)</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const next = !voiceEnabled;
                    setVoiceEnabled(next);
                    if (!next) stopSpeaking();
                    else if (isSpeechSynthesisSupported()) speakPtBr('Voz da IA ativada.', { interrupt: true });
                  }}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                    voiceEnabled
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-500'
                  }`}
                >
                  {voiceEnabled ? <Volume2 className="w-3 h-3" /> : <VolumeX className="w-3 h-3" />}
                  {voiceEnabled ? 'Voz IA ligada' : 'Voz IA muda'}
                </button>
                <span className="text-xs text-slate-500 font-mono tabular-nums">{feed.length} eventos</span>
              </div>
            </div>
            <div
              ref={feedScrollRef}
              data-testid="live-feed-scroll"
              className="h-56 overflow-y-auto rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] p-3 space-y-2 text-xs"
            >
              {tracked.inPosition && micStreamActive && !micMuted && (
                <div
                  data-testid="live-trade-mic-open-banner"
                  className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-700 dark:text-emerald-300 flex items-center gap-2"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0" />
                  <span>Microfone aberto durante a operação — captando tudo que você fala para os relatórios</span>
                </div>
              )}
              {feed.length === 0 ? (
                <div className="text-slate-500 py-8 text-center">
                  Inicie a sessão para ativar a leitura paralela das telas e a voz da IA em tempo real.
                </div>
              ) : (
                feed.map((line, i) => (
                  <div key={`${line.time}_${i}`} className="flex gap-2.5 leading-relaxed">
                    <span className="font-mono text-slate-400 shrink-0 tabular-nums">{line.time}</span>
                    <span
                      className={`font-semibold uppercase text-[10px] mt-0.5 shrink-0 w-14 ${
                        line.role === 'trader'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : line.role === 'ia'
                            ? 'text-sky-600 dark:text-sky-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {line.role}
                    </span>
                    <span className="text-slate-800 dark:text-slate-200">{line.text}</span>
                  </div>
                ))
              )}
            </div>
            {/* Compact Live Microphone Selector + Real-time VU Meter inside Cockpit */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0F14] px-2.5 py-2 text-xs">
              <div className="flex items-center gap-1.5 shrink-0">
                {micStreamActive && !micMuted ? (
                  <Mic className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <MicOff className="w-3.5 h-3.5 text-slate-400" />
                )}
                <label htmlFor="dv-cockpit-mic-select" className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                  Mic:
                </label>
              </div>
              <select
                id="dv-cockpit-mic-select"
                aria-label="Selecionar microfone"
                value={selectedMicId}
                onChange={(e) => void handleSelectMicDevice(e.target.value)}
                onFocus={() => void refreshMicDevices()}
                className="flex-1 min-w-[160px] max-w-[280px] rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#11161E] px-2 py-1 text-[11px] text-slate-800 dark:text-slate-200 truncate"
              >
                <option value="">Padrão do Windows</option>
                {micDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label}
                  </option>
                ))}
              </select>
              <div
                className="flex items-center gap-1.5 min-w-[96px] flex-1 max-w-[150px]"
                title="Nível de voz ao vivo do microfone selecionado"
              >
                <div className="h-2 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    ref={micBarCockpitRef}
                    data-testid="cockpit-mic-vu-bar"
                    className="h-full bg-emerald-500 transition-[width] duration-100"
                    style={{ width: micStreamActive && !micMuted ? '4%' : '0%' }}
                  />
                </div>
                <span
                  ref={micPctTextRef}
                  className="text-[10px] font-mono tabular-nums text-slate-500 w-7 text-right shrink-0"
                >
                  {micStreamActive && !micMuted ? 'ON' : 'OFF'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => void toggleMic()}
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition shrink-0 ${
                  micStreamActive && !micMuted
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#11161E] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {micStreamActive && !micMuted ? 'Silenciar' : 'Ligar mic'}
              </button>
              <span
                data-testid="live-voice-phase-label"
                className={`text-[10px] hidden sm:inline font-medium ${
                  liveVoicePhase === 'listening'
                    ? 'text-emerald-600 dark:text-emerald-400 animate-pulse'
                    : liveVoicePhase === 'transcribing' || localSttState?.status === 'transcribing'
                      ? 'text-sky-600 dark:text-sky-400 animate-pulse'
                      : 'text-slate-500'
                }`}
              >
                {liveVoicePhase === 'listening'
                  ? 'Ouvindo...'
                  : liveVoicePhase === 'transcribing' || localSttState?.status === 'transcribing'
                    ? 'Transcrevendo...'
                    : localSttState?.status === 'loading_model'
                      ? `Whisper offline ${localSttState.progressPct ?? 0}%`
                      : micStreamActive && !micMuted
                        ? desktopMode
                          ? 'Voz contínua ativa (~2s após pausa)'
                          : 'Sinal ao vivo'
                        : 'Ative para captar voz'}
              </span>
            </div>

            <form onSubmit={handleSendNote} className="flex gap-2">
              <button
                type="button"
                onClick={() => void toggleMic()}
                title={
                  !micStreamActive
                    ? 'Ativar microfone (grava no vídeo e transcreve ao vivo)'
                    : micMuted
                      ? 'Reativar microfone'
                      : 'Silenciar microfone'
                }
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition shrink-0 ${
                  micStreamActive && !micMuted
                    ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                    : micMuted
                      ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                      : 'border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {micStreamActive && !micMuted ? (
                  <Mic className={`w-3.5 h-3.5 ${micListening ? 'animate-pulse' : ''}`} />
                ) : (
                  <MicOff className="w-3.5 h-3.5" />
                )}
                {micStreamActive && !micMuted
                  ? micListening
                    ? 'Mic ativo'
                    : 'Mic gravando'
                  : micMuted
                    ? 'Mic mudo'
                    : 'Ativar mic'}
              </button>
              {desktopMode && (
                <button
                  type="button"
                  onClick={() => void toggleLocalDictation()}
                  title="Ditar nota por voz (transcrição B3 na nuvem com fallback local offline)"
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition shrink-0 ${
                    localDictating
                      ? 'border-rose-500/50 bg-rose-500/15 text-rose-600 dark:text-rose-400 animate-pulse'
                      : 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300 hover:bg-sky-500/20'
                  }`}
                >
                  <Mic className="w-3.5 h-3.5" />
                  {localDictating ? 'Parar ditado' : 'Ditar B3'}
                </button>
              )}
              <input
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                placeholder="Fale no microfone ou digite o motivador, contexto ou sentimento..."
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-transparent px-3 py-2 text-xs min-w-0"
              />
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 px-3.5 py-2 text-xs font-semibold hover:opacity-90 shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                Registrar
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Inline multi-screen replay preview modal */}
      {previewRec && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-4xl rounded-xl border border-slate-700 bg-[#11161E] overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-800">
              <div className="min-w-0">
                <div className="text-sm font-bold text-slate-100 truncate">{previewRec.rec.fileName}</div>
                <div className="text-[11px] font-mono text-slate-400">
                  {describeMultiScreenLayout(previewRec.rec.screenCount)} · {previewRec.rec.sizeMb} MB
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => handleDownloadBlob(previewRec.rec.blob, previewRec.rec.fileName)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 text-slate-950 px-3 py-1.5 text-xs font-bold hover:opacity-90"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar .webm
                </button>
                <button
                  type="button"
                  onClick={() => {
                    URL.revokeObjectURL(previewRec.url);
                    setPreviewRec(null);
                  }}
                  className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="bg-black">
              <video src={previewRec.url} controls autoPlay className="w-full max-h-[70vh]" />
            </div>
          </div>
        </div>
      )}
      {/* Conector Windows (RTD + Pasta Profit) Modal */}
      {rtdGuideOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#11161E] shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Radio className="w-4 h-4 text-emerald-500" />
                <h2 className="text-sm font-bold">Conector Windows — Profit Pro RTD</h2>
              </div>
              <button
                type="button"
                onClick={() => setRtdGuideOpen(false)}
                aria-label="Fechar"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs text-slate-700 dark:text-slate-300">
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-emerald-800 dark:text-emerald-200">
                <strong>Turbo 120–200 Hz (LAST + Res. Aberto) + RTD 50ms:</strong> captura nativamente no Windows (a cada ~6 ms, fora do Chrome) só os retângulos de <strong>LAST</strong> e <strong>Res. Aberto</strong> — sem depender de Relatório, T&T, VAP, Gráfico, MT5 ou ProfitDLL.
              </div>
              <ol className="list-decimal pl-5 space-y-2 leading-relaxed">
                <li>
                  <strong>Turbo 120–200 Hz (Profit One e Profit Pro · Ao Vivo e Replay):</strong> usa exatamente as máscaras de <strong>LAST</strong> e <strong>Res. Aberto</strong> já calibradas, capturando cada mudança de pixel sem descartar pavios mesmo com o navegador atrás do Profit.
                </li>
                <li>
                  <strong>RTD 50ms (opcional · Profit Pro):</strong> com <em>Exportar em Tempo Real (RTD)</em> ligado no Profit Pro, recebe cotações tick-a-tick automaticamente (sem abrir Excel).
                </li>
                <li>
                  <strong>Auditoria opcional do Relatório (UIA / REL / Clipboard):</strong> caso você queira conferir depois pelo Relatório de Performance, UIA, máscara <strong>REL</strong> e <strong>Ctrl+A → Ctrl+C</strong> continuam disponíveis como bônus.
                </li>
              </ol>
              {hfWindowsMonitors.length > 1 && (
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/50 p-3 space-y-2">
                  <div className="font-semibold text-[11px] text-slate-700 dark:text-slate-200">
                    Mapeamento de monitores para Turbo 160 Hz ({hfWindowsMonitors.length} monitores detectados)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {(['ultimo', 'res_aberto'] as const).map((kind) => {
                      const target = findBoletaRoi(sensorSlots, kind);
                      if (!target) return null;
                      const slotNum = target.slot.slot;
                      const selectedIdx = hfMonitorMap[slotNum] ?? '';
                      return (
                        <label key={kind} className="flex flex-col gap-1 text-[11px]">
                          <span className="text-slate-500 dark:text-slate-400">
                            {kind === 'ultimo' ? 'Último (LAST)' : 'Res. Aberto'} · Tela {slotNum}
                          </span>
                          <select
                            value={selectedIdx}
                            onChange={(e) => {
                              const v = e.target.value;
                              setHfMonitorMap((prev) => {
                                const next = { ...prev };
                                if (v === '') delete next[slotNum];
                                else next[slotNum] = Number(v);
                                return next;
                              });
                            }}
                            className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-[11px]"
                          >
                            <option value="">Automático (por resolução)</option>
                            {hfWindowsMonitors.map((m) => (
                              <option key={m.index} value={m.index}>
                                Monitor {m.index + 1} ({m.width}×{m.height} · X={m.left}
                                {m.primary ? ' · Principal' : ''})
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-sky-900 dark:text-sky-200">
                <strong>Opera Profit One (mesa proprietária)?</strong> Basta baixar o <strong>.bat</strong> abaixo e deixar aberto minimizado — o <strong>Turbo 160 Hz</strong> ativa automaticamente nas máscaras <strong>LAST</strong> + <strong>Res. Aberto</strong> (e mesmo sem o conector, o navegador já captura em até 60 FPS sem descarte).
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    const bat = buildWindowsConnectorBat(8765);
                    handleDownloadBlob(
                      new Blob([bat], { type: 'application/x-bat;charset=utf-8' }),
                      'Conector-Diario-Vivo.bat'
                    );
                    setRtdEnabled(true);
                    notify('Conector-Diario-Vivo.bat baixado! Dê 2 cliques no Windows para iniciar.', 'ok');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 px-4 py-2 text-xs font-bold hover:opacity-90"
                >
                  <Download className="w-3.5 h-3.5" />
                  Baixar Conector 1-clique (.bat)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const script = buildWindowsRtdBridgeScript(8765);
                    handleDownloadBlob(
                      new Blob([script], { type: 'text/x-python;charset=utf-8' }),
                      'diario_vivo_rtd_bridge.py'
                    );
                    notify('Script Python (.py) baixado para uso avançado.', 'ok');
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-2 text-xs font-semibold hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Download className="w-3.5 h-3.5" />
                  Só script Python (.py)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Visual Olho do Sensor (ROI) & Privacy Mask Editor */}
      {editingSlot !== null && (
        <RoiEditorModal
          slotConfig={sensorSlots.find((s) => s.slot === editingSlot) ?? sensorSlots[0]}
          workspaceName={workspace.name}
          rtdConnected={rtdEnabled && rtdStatus === 'connected'}
          videoEl={(() => {
            const live = screens.find((sc) => sc.slot === editingSlot);
            return live ? videoRefs.current.get(live.id) ?? null : null;
          })()}
          onSave={handleSaveSlotConfig}
          onClose={() => setEditingSlot(null)}
        />
      )}
    </div>
  );
}
