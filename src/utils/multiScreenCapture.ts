import type { Operation, SensorRoiRect, SensorSlotConfig } from '../types/diario.ts';
import { applyPrivacyMasksToCanvas } from './sensorRoi.ts';

export const COMPOSITE_WIDTH = 1600;
export const COMPOSITE_HEIGHT = 900;

export const PRIMARY_RECORD_MAX_WIDTH = 1920;
export const PRIMARY_RECORD_MAX_HEIGHT = 1080;
export const PRIMARY_RECORD_FPS = 10;
export const PRIMARY_RECORD_BITRATE = 1_200_000;

export const AUX_RECORD_MAX_WIDTH = 1280;
export const AUX_RECORD_MAX_HEIGHT = 720;
export const AUX_RECORD_FPS = 4;
export const AUX_RECORD_BITRATE = 500_000;

export interface ScreenRecordingProfile {
  slot: 1 | 2 | 3 | 4;
  label: string;
  isPrimary: boolean;
  maxWidth: number;
  maxHeight: number;
  fps: number;
  videoBitsPerSecond: number;
  withAudio: boolean;
}

export function computeScreenRecordingProfile(
  slot: 1 | 2 | 3 | 4,
  label: string,
  isPrimary: boolean
): ScreenRecordingProfile {
  if (isPrimary) {
    return {
      slot,
      label,
      isPrimary: true,
      maxWidth: PRIMARY_RECORD_MAX_WIDTH,
      maxHeight: PRIMARY_RECORD_MAX_HEIGHT,
      fps: PRIMARY_RECORD_FPS,
      videoBitsPerSecond: PRIMARY_RECORD_BITRATE,
      withAudio: true,
    };
  }
  return {
    slot,
    label,
    isPrimary: false,
    maxWidth: AUX_RECORD_MAX_WIDTH,
    maxHeight: AUX_RECORD_MAX_HEIGHT,
    fps: AUX_RECORD_FPS,
    videoBitsPerSecond: AUX_RECORD_BITRATE,
    withAudio: false,
  };
}

/**
 * Picks which connected monitor should be recorded at full HD + higher FPS + audio.
 * Prefers the slot holding the boleta QTD/MED/RA ROI; falls back to the lowest connected slot.
 */
export function pickPrimaryRecordingSlot(
  slots: Array<Pick<SensorSlotConfig, 'slot' | 'rois'>>,
  connectedSlots: Array<1 | 2 | 3 | 4>
): 1 | 2 | 3 | 4 {
  const unique = Array.from(new Set(connectedSlots)).sort((a, b) => a - b);
  if (unique.length === 0) return 1;
  const boletaMatch = unique.find((slotNum) => {
    const cfg = slots.find((s) => s.slot === slotNum);
    return Boolean(cfg?.rois?.some((r) => r.kind === 'qtd' || r.kind === 'medio' || r.kind === 'res_aberto'));
  });
  return boletaMatch ?? unique[0];
}

export function pickSupportedVideoMime(withAudio = true): string {
  if (typeof MediaRecorder === 'undefined') return 'video/webm';
  // Prefer H.264 first so Windows Electron/Chromium offloads 4-screen Full HD encoding
  // to hardware GPU encoders (NVENC / Intel QuickSync / AMD AMF) instead of CPU VP8.
  const candidates = withAudio
    ? [
        'video/webm;codecs=h264,opus',
        'video/webm;codecs=h264',
        'video/webm;codecs=vp8,opus',
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8',
        'video/webm',
      ]
    : [
        'video/webm;codecs=h264',
        'video/webm;codecs=vp8',
        'video/webm;codecs=vp9',
        'video/webm',
      ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return 'video/webm';
}

export function describeMultiScreenLayout(count: number): string {
  if (count <= 0) return 'Nenhuma tela';
  if (count === 1) return '1 tela (HD)';
  if (count === 2) return '2 telas (individuais HD)';
  return `${Math.min(4, count)} telas (individuais HD)`;
}

export function buildReplayFileName(op: Pick<Operation, 'id' | 'started_at' | 'operacional'>): string {
  const dt = (op.started_at || new Date().toISOString())
    .slice(0, 16)
    .replace('T', '_')
    .replace(':', '-');
  const setup = (op.operacional || 'trade').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28) || 'trade';
  return `${dt}_${setup}_${op.id}.webm`;
}

export function buildSlotReplayFileName(baseFileName: string, slot: number): string {
  const suffix = `_T${Math.max(1, Math.min(4, Math.floor(slot)))}`;
  if (/\.webm$/i.test(baseFileName)) {
    return baseFileName.replace(/\.webm$/i, `${suffix}.webm`);
  }
  return `${baseFileName}${suffix}.webm`;
}

export function buildSessionReplayFileName(screenCount: number, nowIso?: string): string {
  const dt = (nowIso || new Date().toISOString())
    .slice(0, 19)
    .replace('T', '_')
    .replace(/:/g, '-');
  const clamped = Math.max(1, Math.min(4, screenCount));
  return `${dt}_sessao_${clamped}tela${clamped === 1 ? '' : 's'}.webm`;
}

export interface ScreenTileRect {
  x: number;
  y: number;
  w: number;
  h: number;
  cols: number;
  rows: number;
}

/**
 * Computes fixed-canvas tile geometry for 1..4 simultaneous screens.
 */
export function computeCompositeGrid(
  count: number,
  canvasW = COMPOSITE_WIDTH,
  canvasH = COMPOSITE_HEIGHT
): ScreenTileRect[] {
  const n = Math.max(0, Math.min(4, count));
  if (n === 0) return [];
  const cols = n === 1 ? 1 : 2;
  const rows = n <= 2 ? 1 : 2;
  const cellW = Math.floor(canvasW / cols);
  const cellH = Math.floor(canvasH / rows);
  const rects: ScreenTileRect[] = [];
  for (let idx = 0; idx < n; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    rects.push({
      x: col * cellW,
      y: row * cellH,
      w: cellW,
      h: cellH,
      cols,
      rows,
    });
  }
  return rects;
}

/**
 * Computes aspect-preserving target dimensions bounded by maxWidth x maxHeight
 * (even dimensions for VP8/VP9 encoder compatibility).
 */
export function computeScaledDimensions(
  srcW: number,
  srcH: number,
  maxWidth: number,
  maxHeight: number
): { width: number; height: number } {
  const safeW = Math.max(320, Math.round(srcW || maxWidth));
  const safeH = Math.max(180, Math.round(srcH || maxHeight));
  const scale = Math.min(1, maxWidth / safeW, maxHeight / safeH);
  const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
  return {
    width: even(safeW * scale),
    height: even(safeH * scale),
  };
}

let reusableSnapCanvas: HTMLCanvasElement | null = null;

function drawSingleVideoFrame(
  video: HTMLVideoElement | null | undefined,
  maxWidth: number
): HTMLCanvasElement | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  const scale = video.videoWidth > maxWidth ? maxWidth / video.videoWidth : 1;
  const w = Math.max(320, Math.round(video.videoWidth * scale));
  const h = Math.max(180, Math.round(video.videoHeight * scale));
  if (!reusableSnapCanvas) reusableSnapCanvas = document.createElement('canvas');
  if (reusableSnapCanvas.width !== w) reusableSnapCanvas.width = w;
  if (reusableSnapCanvas.height !== h) reusableSnapCanvas.height = h;
  const ctx = reusableSnapCanvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  return reusableSnapCanvas;
}

/**
 * Captures a single JPEG frame from an active <video> element for low-latency AI reading.
 */
export function captureFrameAsJpeg(
  video: HTMLVideoElement | null | undefined,
  maxWidth = 1280,
  quality = 0.72
): string | null {
  const canvas = drawSingleVideoFrame(video, maxWidth);
  if (!canvas) return null;
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * Draws synchronously (<1ms) and encodes JPEG asynchronously off the main thread via toBlob().
 */
export function captureFrameAsJpegAsync(
  video: HTMLVideoElement | null | undefined,
  maxWidth = 1280,
  quality = 0.72
): Promise<string | null> {
  const canvas = drawSingleVideoFrame(video, maxWidth);
  if (!canvas) return Promise.resolve(null);
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(canvas.toDataURL('image/jpeg', quality));
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            resolve(null);
            return;
          }
          const reader = new FileReader();
          reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        },
        'image/jpeg',
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * Selects which active screens should be recorded. In light mode, records strictly the primary
 * operational screen so entering a trade runs 1 encoder instead of up to 4 simultaneous encoders.
 */
export function selectRecordingScreens<T extends { slot: 1 | 2 | 3 | 4 }>(
  activeScreens: T[],
  primarySlot: 1 | 2 | 3 | 4,
  lightMode: boolean
): T[] {
  if (!lightMode || activeScreens.length <= 1) return activeScreens;
  const primary = activeScreens.find((s) => s.slot === primarySlot);
  return [primary ?? activeScreens[0]];
}

export function shouldUseDirectTrackForRecording(params: {
  hasPrivacy: boolean;
  trackReady: boolean;
  srcW: number;
  srcH: number;
  maxWidth: number;
  maxHeight: number;
  trackFps?: number | null;
  targetFps: number;
  preferDirectOnDesktop?: boolean;
}): boolean {
  const {
    hasPrivacy,
    trackReady,
    srcW,
    srcH,
    maxWidth,
    maxHeight,
    trackFps,
    targetFps,
    preferDirectOnDesktop = false,
  } = params;
  if (hasPrivacy || !trackReady) return false;
  if (srcW > maxWidth || srcH > maxHeight) return false;
  const hasValidFps = typeof trackFps === 'number' && Number.isFinite(trackFps) && trackFps > 0;
  if (preferDirectOnDesktop) {
    // Electron desktopCapturer already applies resolution & FPS constraints in native C++.
    // Allow direct track clone whenever frameRate is unset/null; reject only if explicitly far above target.
    return !hasValidFps || trackFps <= targetFps + 10;
  }
  // Browser tab/screen capture: only bypass FPS throttling when confirmed within targetFps (+3 headroom).
  return hasValidFps && trackFps <= targetFps + 3;
}

/**
 * Creates a crisp, dedicated MediaStream for a SINGLE monitor at its target
 * resolution and FPS (e.g. 1920x1080 @ 10fps for boleta, 1280x720 @ 4fps for aux).
 * Applies privacy masks strictly when configured for that slot.
 * Attaches mixed mic/system audio ONLY when profile.withAudio is true.
 */
export function createSingleScreenRecordingStream(
  getVideo: () => HTMLVideoElement | null,
  rawStream: MediaStream,
  rois: SensorRoiRect[],
  profile: ScreenRecordingProfile,
  getAudioTracks?: () => MediaStreamTrack[],
  options?: { preferDirectOnDesktop?: boolean }
): { stream: MediaStream; resolution: string; syncAudioTracks: () => void; cleanup: () => void } {
  const hasPrivacy = rois.some((r) => r.kind === 'privacidade');
  const videoTrack = rawStream.getVideoTracks()[0];
  const settings = videoTrack?.getSettings?.() ?? {};
  const videoEl = getVideo();
  const srcW = videoEl?.videoWidth || settings.width || profile.maxWidth;
  const srcH = videoEl?.videoHeight || settings.height || profile.maxHeight;
  const { width, height } = computeScaledDimensions(srcW, srcH, profile.maxWidth, profile.maxHeight);
  const resolution = `${width}×${height}`;

  const canUseDirectTrack = shouldUseDirectTrackForRecording({
    hasPrivacy,
    trackReady: Boolean(videoTrack && videoTrack.readyState === 'live'),
    srcW,
    srcH,
    maxWidth: profile.maxWidth,
    maxHeight: profile.maxHeight,
    trackFps: typeof settings.frameRate === 'number' ? settings.frameRate : null,
    targetFps: profile.fps,
    preferDirectOnDesktop: Boolean(options?.preferDirectOnDesktop),
  });

  let cleanupCanvas: () => void = () => undefined;
  let videoOutTracks: MediaStreamTrack[] = [];

  if (canUseDirectTrack && videoTrack) {
    // Cloned raw track keeps native pixel crispness with zero canvas overhead when FPS is already <= targetFps.
    const cloned = videoTrack.clone();
    if (typeof cloned.applyConstraints === 'function') {
      void cloned.applyConstraints({ frameRate: { ideal: profile.fps, max: profile.fps } }).catch(() => undefined);
    }
    videoOutTracks = [cloned];
    cleanupCanvas = () => {
      try {
        cloned.stop();
      } catch {
        // ignore
      }
    };
  } else {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      const sameScale = width === srcW && height === srcH;
      ctx.imageSmoothingEnabled = !sameScale;
      if (!sameScale) {
        ctx.imageSmoothingQuality = 'low';
      }
      ctx.fillStyle = '#0B0F14';
      ctx.fillRect(0, 0, width, height);
    }

    const canvasStream = canvas.captureStream(0);
    videoOutTracks = canvasStream.getVideoTracks();
    const captureTrack = videoOutTracks[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;
    let lastVideoTime = -1;
    let lastDrawMs = 0;

    const draw = () => {
      if (!ctx) return;
      const v = getVideo();
      if (!v || v.readyState < 2 || v.videoWidth <= 0) {
        return;
      }
      const nowMs = Date.now();
      const ct = v.currentTime;
      // Skip redundant GPU redraws when video hasn't advanced, keeping a 1s heartbeat for WebM duration/keyframes
      if (ct === lastVideoTime && lastDrawMs > 0 && nowMs - lastDrawMs < 1000) {
        return;
      }
      lastVideoTime = ct;
      lastDrawMs = nowMs;
      ctx.drawImage(v, 0, 0, width, height);
      if (hasPrivacy) {
        applyPrivacyMasksToCanvas(ctx, 0, 0, width, height, rois);
      }
      if (captureTrack && typeof captureTrack.requestFrame === 'function') {
        captureTrack.requestFrame();
      }
    };

    draw();
    const intervalMs = Math.max(40, Math.round(1000 / Math.max(2, profile.fps)));
    const timerId = window.setInterval(draw, intervalMs);
    cleanupCanvas = () => {
      window.clearInterval(timerId);
      canvasStream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          // ignore
        }
      });
    };
  }

  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  const connectedTrackIds = new Set<string>();
  const audioSources: MediaStreamAudioSourceNode[] = [];
  const outputTracks: MediaStreamTrack[] = [...videoOutTracks];

  if (profile.withAudio && typeof AudioContext !== 'undefined' && getAudioTracks) {
    try {
      audioCtx = new AudioContext();
      audioDest = audioCtx.createMediaStreamDestination();
      const destTrack = audioDest.stream.getAudioTracks()[0];
      if (destTrack) outputTracks.push(destTrack);
    } catch {
      audioCtx = null;
      audioDest = null;
    }
  }

  const syncAudioTracks = () => {
    if (!audioCtx || !audioDest || !getAudioTracks) return;
    try {
      const liveAudio = getAudioTracks().filter(
        (t) => t.readyState === 'live' && !connectedTrackIds.has(t.id)
      );
      liveAudio.forEach((track) => {
        if (!audioCtx || !audioDest) return;
        const src = audioCtx.createMediaStreamSource(new MediaStream([track]));
        src.connect(audioDest);
        audioSources.push(src);
        connectedTrackIds.add(track.id);
      });
      if (liveAudio.length > 0 && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
    } catch {
      // ignore individual audio attach error
    }
  };

  syncAudioTracks();

  return {
    stream: new MediaStream(outputTracks),
    resolution,
    syncAudioTracks,
    cleanup: () => {
      cleanupCanvas();
      audioSources.forEach((src) => {
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      });
      connectedTrackIds.clear();
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
        audioCtx = null;
      }
      audioDest = null;
    },
  };
}

/**
 * Composites 1..4 live screen <video> elements onto a fixed-resolution 16:9 canvas stream
 * so adding/removing screens mid-recording never corrupts or restarts the WebM encoder.
 * Optionally mixes any live system/mic audio tracks into the resulting MediaStream.
 */
export function createCompositedRecordingStream(
  getVideos: () => Array<{ label: string; video: HTMLVideoElement | null; rois?: SensorRoiRect[] }>,
  fps = 12,
  getAudioTracks?: () => MediaStreamTrack[]
): { stream: MediaStream; syncAudioTracks: () => void; cleanup: () => void } {
  const canvas = document.createElement('canvas');
  canvas.width = COMPOSITE_WIDTH;
  canvas.height = COMPOSITE_HEIGHT;
  const ctx = canvas.getContext('2d');

  let timerId = 0;

  const canvasStream = canvas.captureStream(0);
  const outputTracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
  const captureTrack = outputTracks[0] as (MediaStreamTrack & { requestFrame?: () => void }) | undefined;
  let lastCompositeDrawMs = 0;
  let lastSig = '';

  const draw = () => {
    if (!ctx) return;
    const active = getVideos()
      .filter(
        (item): item is { label: string; video: HTMLVideoElement; rois?: SensorRoiRect[] } =>
          Boolean(item.video && item.video.readyState >= 2 && item.video.videoWidth > 0)
      )
      .slice(0, 4);

    const nowMs = Date.now();
    const sig = active.map((a) => `${a.label}:${a.video.currentTime}`).join('|');
    if (sig === lastSig && lastCompositeDrawMs > 0 && nowMs - lastCompositeDrawMs < 1000) {
      return;
    }
    lastSig = sig;
    lastCompositeDrawMs = nowMs;

    ctx.fillStyle = '#0B0F14';
    ctx.fillRect(0, 0, COMPOSITE_WIDTH, COMPOSITE_HEIGHT);

    if (active.length === 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Aguardando captura de tela...', COMPOSITE_WIDTH / 2, COMPOSITE_HEIGHT / 2);
      ctx.textAlign = 'left';
      if (captureTrack && typeof captureTrack.requestFrame === 'function') captureTrack.requestFrame();
      return;
    }

    const rects = computeCompositeGrid(active.length, COMPOSITE_WIDTH, COMPOSITE_HEIGHT);

    active.forEach((item, idx) => {
      const rect = rects[idx];
      if (!rect) return;
      const vw = item.video.videoWidth;
      const vh = item.video.videoHeight;
      const fit = Math.min(rect.w / vw, rect.h / vh);
      const dw = vw * fit;
      const dh = vh * fit;
      const dx = rect.x + (rect.w - dw) / 2;
      const dy = rect.y + (rect.h - dh) / 2;
      ctx.drawImage(item.video, dx, dy, dw, dh);
      // Black out any configured privacy zones in the recorded .webm video
      applyPrivacyMasksToCanvas(ctx, dx, dy, dw, dh, item.rois);

      if (active.length > 1) {
        // Subtle separator border between monitors
        ctx.strokeStyle = 'rgba(30, 41, 59, 0.9)';
        ctx.lineWidth = 2;
        ctx.strokeRect(rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2);

        // Dynamic width corner badge
        const text = item.label.slice(0, 18);
        ctx.font = 'bold 14px sans-serif';
        const padX = 10;
        const textW = ctx.measureText(text).width;
        const boxW = Math.ceil(textW + padX * 2);
        ctx.fillStyle = 'rgba(11, 15, 20, 0.78)';
        ctx.fillRect(rect.x + 10, rect.y + 10, boxW, 26);
        ctx.fillStyle = '#f8fafc';
        ctx.fillText(text, rect.x + 10 + padX, rect.y + 28);
      }
    });
    if (captureTrack && typeof captureTrack.requestFrame === 'function') {
      captureTrack.requestFrame();
    }
  };

  draw();
  timerId = window.setInterval(draw, Math.round(1000 / Math.max(4, fps)));

  let audioCtx: AudioContext | null = null;
  let audioDest: MediaStreamAudioDestinationNode | null = null;
  const connectedTrackIds = new Set<string>();
  const audioSources: MediaStreamAudioSourceNode[] = [];

  // Always reserve an audio track when AudioContext is supported so mic/system audio
  // granted slightly after start can still be mixed cleanly into the same .webm file.
  try {
    if (typeof AudioContext !== 'undefined' && getAudioTracks) {
      audioCtx = new AudioContext();
      audioDest = audioCtx.createMediaStreamDestination();
      const destTrack = audioDest.stream.getAudioTracks()[0];
      if (destTrack) outputTracks.push(destTrack);
    }
  } catch {
    audioCtx = null;
    audioDest = null;
  }

  const syncAudioTracks = () => {
    if (!audioCtx || !audioDest || !getAudioTracks) return;
    try {
      const liveAudio = getAudioTracks().filter(
        (t) => t.readyState === 'live' && !connectedTrackIds.has(t.id)
      );
      liveAudio.forEach((track) => {
        if (!audioCtx || !audioDest) return;
        const src = audioCtx.createMediaStreamSource(new MediaStream([track]));
        src.connect(audioDest);
        audioSources.push(src);
        connectedTrackIds.add(track.id);
      });
      if (liveAudio.length > 0 && audioCtx.state === 'suspended') {
        void audioCtx.resume().catch(() => undefined);
      }
    } catch {
      // Keep recording resilient if an individual audio track cannot be attached
    }
  };

  syncAudioTracks();

  const stream = new MediaStream(outputTracks);

  return {
    stream,
    syncAudioTracks,
    cleanup: () => {
      if (timerId) window.clearInterval(timerId);
      audioSources.forEach((src) => {
        try {
          src.disconnect();
        } catch {
          // ignore
        }
      });
      connectedTrackIds.clear();
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
        audioCtx = null;
      }
      audioDest = null;
      canvasStream.getTracks().forEach((t) => t.stop());
    },
  };
}
