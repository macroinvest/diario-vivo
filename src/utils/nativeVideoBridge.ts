/**
 * Client protocol helpers for the Native Windows Video GOP Ring Engine (127.0.0.1:8765/video/*).
 * Handles status parsing, multi-trade reference counting / pin coordination, and deciding when
 * Electron can run in Zero-Video mode (0 <video> tags, 0 MediaRecorder, 0% mouse impact).
 */

import type { MosaicVideoLayout } from './mosaicPlayer';
import { parseMosaicVideoLayout } from './mosaicPlayer';

export const DEFAULT_NATIVE_VIDEO_BASE_URL = 'http://127.0.0.1:8765/video';
export const DEFAULT_NATIVE_VIDEO_STATUS_URL = `${DEFAULT_NATIVE_VIDEO_BASE_URL}/status`;
export const DEFAULT_NATIVE_VIDEO_CONFIG_URL = `${DEFAULT_NATIVE_VIDEO_BASE_URL}/config`;
export const DEFAULT_NATIVE_VIDEO_PIN_URL = `${DEFAULT_NATIVE_VIDEO_BASE_URL}/pin`;
export const DEFAULT_NATIVE_VIDEO_FLUSH_URL = `${DEFAULT_NATIVE_VIDEO_BASE_URL}/flush`;
export const DEFAULT_NATIVE_VIDEO_SNAPSHOT_URL = `${DEFAULT_NATIVE_VIDEO_BASE_URL}/snapshot`;

export type NativeVideoEncoderKind = 'nvenc' | 'qsv' | 'amf' | 'mf_hw' | 'mf_sw' | 'unknown';

export interface NativeVideoStatusPayload {
  ok: boolean;
  running: boolean;
  engineKind: 'dotnet-aot' | 'python' | 'unknown';
  connectorVersion: string | null;
  encoder: NativeVideoEncoderKind;
  encoderName: string;
  captureBackend: 'dxgi' | 'wgc' | 'unknown';
  boletaBackend: 'wgc_hwnd_borderless' | 'dxgi_crop' | 'printwindow_fallback' | 'gdi' | 'unknown';
  windowsBuild: number | null;
  width: number;
  height: number;
  fps: number;
  monitorCount: number;
  ringBufferedSec: number;
  ringRamKb: number;
  activePins: number;
  gpuName: string | null;
  dedicatedGpu: boolean;
  activeEncoderCount: number;
  gpuColorConvert: boolean;
  layout: MosaicVideoLayout | null;
  lastError: string | null;
}

export function parseNativeVideoStatus(raw: unknown): NativeVideoStatusPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (obj.ok !== true) return null;
  const encRaw = String(obj.encoder || 'unknown').toLowerCase();
  const encoder: NativeVideoEncoderKind =
    encRaw === 'nvenc' || encRaw === 'qsv' || encRaw === 'amf' || encRaw === 'mf_hw' || encRaw === 'mf_sw'
      ? encRaw
      : 'unknown';
  const engRaw = String(obj.engineKind || 'unknown').toLowerCase();
  const engineKind = engRaw === 'dotnet-aot' || engRaw === 'python' ? engRaw : 'unknown';
  const capRaw = String(obj.captureBackend || 'unknown').toLowerCase();
  const captureBackend = capRaw === 'dxgi' || capRaw === 'wgc' ? capRaw : 'unknown';
  const bolRaw = String(obj.boletaBackend || 'unknown').toLowerCase();
  const boletaBackend =
    bolRaw === 'wgc_hwnd_borderless' ||
    bolRaw === 'dxgi_crop' ||
    bolRaw === 'printwindow_fallback' ||
    bolRaw === 'gdi'
      ? bolRaw
      : 'unknown';

  return {
    ok: true,
    running: Boolean(obj.running),
    engineKind,
    connectorVersion: typeof obj.connectorVersion === 'string' ? obj.connectorVersion : null,
    encoder,
    encoderName: typeof obj.encoderName === 'string' ? obj.encoderName : encoder.toUpperCase(),
    captureBackend,
    boletaBackend,
    windowsBuild: Number.isFinite(Number(obj.windowsBuild)) ? Number(obj.windowsBuild) : null,
    width: Number.isFinite(Number(obj.width)) ? Number(obj.width) : 0,
    height: Number.isFinite(Number(obj.height)) ? Number(obj.height) : 0,
    fps: Number.isFinite(Number(obj.fps)) ? Number(obj.fps) : 0,
    monitorCount: Number.isFinite(Number(obj.monitorCount)) ? Number(obj.monitorCount) : 0,
    ringBufferedSec: Number.isFinite(Number(obj.ringBufferedSec)) ? Number(obj.ringBufferedSec) : 0,
    ringRamKb: Number.isFinite(Number(obj.ringRamKb)) ? Number(obj.ringRamKb) : 0,
    activePins: Number.isFinite(Number(obj.activePins)) ? Number(obj.activePins) : 0,
    gpuName: typeof obj.gpuName === 'string' && obj.gpuName.trim() ? obj.gpuName.trim() : null,
    dedicatedGpu: Boolean(obj.dedicatedGpu),
    activeEncoderCount: Number.isFinite(Number(obj.activeEncoderCount)) ? Number(obj.activeEncoderCount) : 0,
    gpuColorConvert: Boolean(obj.gpuColorConvert),
    layout: parseMosaicVideoLayout(obj.layout),
    lastError: typeof obj.lastError === 'string' && obj.lastError.trim() ? obj.lastError.trim() : null,
  };
}

/**
 * Determines whether Electron should run in Zero-Video mode (skipping browser MediaRecorder
 * completely because the native external GOP ring engine is actively recording all monitors).
 */
export function shouldUseNativeExternalRecorder(params: {
  desktopMode: boolean;
  nativeVideoStatus: NativeVideoStatusPayload | null;
}): boolean {
  return Boolean(
    params.desktopMode &&
      params.nativeVideoStatus &&
      params.nativeVideoStatus.ok &&
      params.nativeVideoStatus.running &&
      params.nativeVideoStatus.monitorCount > 0
  );
}

/**
 * Pure reference-counted GOP pin tracker (mirrors the C# NativeAOT GopRingBuffer logic
 * so rapid overlapping scalps can be unit-tested deterministically).
 */
export interface GopSegmentMeta {
  gopId: number;
  startMs: number;
  endMs: number;
  bytes: number;
}

export interface GopPinRecord {
  tradeKey: string;
  startGopId: number;
  endGopId: number | null;
  postTailUntilMs: number | null;
}

export interface GopRingState {
  segments: GopSegmentMeta[];
  pins: GopPinRecord[];
  idlePreRollMs: number;
}

export function createGopRingState(idlePreRollMs = 30_000): GopRingState {
  return { segments: [], pins: [], idlePreRollMs };
}

export function pushGopSegment(state: GopRingState, seg: GopSegmentMeta): GopRingState {
  const nextSegments = [...state.segments, seg];
  return pruneExpiredGopSegments({ ...state, segments: nextSegments }, seg.endMs);
}

export function pinTradeInGopRing(
  state: GopRingState,
  tradeKey: string,
  entryMs: number
): GopRingState {
  const preRollStartMs = entryMs - state.idlePreRollMs;
  const firstMatching =
    state.segments.find((s) => s.endMs >= preRollStartMs) ?? state.segments[0] ?? null;
  const startGopId = firstMatching ? firstMatching.gopId : 0;
  const filtered = state.pins.filter((p) => p.tradeKey !== tradeKey);
  return {
    ...state,
    pins: [...filtered, { tradeKey, startGopId, endGopId: null, postTailUntilMs: null }],
  };
}

export function markTradeClosingInGopRing(
  state: GopRingState,
  tradeKey: string,
  exitMs: number,
  postTailMs = 10_000
): GopRingState {
  return {
    ...state,
    pins: state.pins.map((p) =>
      p.tradeKey === tradeKey ? { ...p, postTailUntilMs: exitMs + postTailMs } : p
    ),
  };
}

export function collectAndReleaseTradeGops(
  state: GopRingState,
  tradeKey: string,
  flushMs: number
): { segments: GopSegmentMeta[]; nextState: GopRingState } {
  const pin = state.pins.find((p) => p.tradeKey === tradeKey);
  if (!pin) {
    return { segments: [], nextState: state };
  }
  const endCutoff = pin.postTailUntilMs ?? flushMs;
  const matched = state.segments.filter(
    (s) => s.gopId >= pin.startGopId && s.startMs <= endCutoff
  );
  const remainingPins = state.pins.filter((p) => p.tradeKey !== tradeKey);
  const nextState = pruneExpiredGopSegments({ ...state, pins: remainingPins }, flushMs);
  return { segments: matched, nextState };
}

export function pruneExpiredGopSegments(state: GopRingState, nowMs: number): GopRingState {
  const idleCutoffMs = nowMs - state.idlePreRollMs - 4000;
  const minPinnedGop =
    state.pins.length > 0
      ? Math.min(...state.pins.map((p) => p.startGopId))
      : Number.POSITIVE_INFINITY;

  const kept = state.segments.filter(
    (s) => s.gopId >= minPinnedGop || s.endMs >= idleCutoffMs
  );
  return { ...state, segments: kept };
}

/**
 * Formats a concise PT-BR badge label for the native video engine status.
 */
export function formatNativeVideoBadge(status: NativeVideoStatusPayload | null): string {
  if (!status || !status.running) return '';
  const encMap: Record<NativeVideoEncoderKind, string> = {
    nvenc: 'NVENC',
    qsv: 'QuickSync',
    amf: 'AMD AMF',
    mf_hw: 'GPU Win',
    mf_sw: 'Win H.264',
    unknown: 'H.264',
  };
  const resTag = status.height >= 1400 ? '1440p' : status.height >= 1000 ? '1080p' : `${status.height}p`;
  const multiTag =
    status.monitorCount > 1 && status.fps >= 20 && status.height >= 1000
      ? `${resTag}@${status.fps} + HD@10`
      : `${resTag}@${status.fps}`;
  const gpuTag = status.dedicatedGpu
    ? `GPU Dedicada · ${encMap[status.encoder]}`
    : encMap[status.encoder];
  return `Vídeo Nativo ${status.monitorCount}t · ${multiTag} (${gpuTag})`;
}
