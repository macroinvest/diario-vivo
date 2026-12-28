/**
 * Zero-token local PT-BR speech transcription via Whisper Tiny (ONNX/WASM) in a dedicated Web Worker.
 * - Zero API calls / zero Gemini tokens consumed.
 * - Runs ONLY asynchronously after a trade closes or a short dictation clip ends (0% CPU while trading).
 * - Model (~40 MB quantized) is downloaded once into Chromium Cache Storage and works offline thereafter.
 */

import {
  cleanWhisperTranscript,
  hasAudibleSpeech,
  normalizePcmForWhisper,
  WHISPER_MAX_CLIP_SECONDS,
  WHISPER_TARGET_SAMPLE_RATE,
} from '../utils/localSpeech';

export interface LocalSpeechProgress {
  status: 'loading_model' | 'transcribing' | 'ready' | 'error';
  progressPct?: number;
  message?: string;
}

interface WorkerPending {
  resolve: (text: string) => void;
  reject: (err: Error) => void;
  onProgress?: (p: LocalSpeechProgress) => void;
}

const WORKER_SCRIPT = `
let transcriberPromise = null;

async function getTranscriber(reportProgress) {
  if (!transcriberPromise) {
    transcriberPromise = (async () => {
      const mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/+esm');
      if (mod.env) {
        mod.env.allowLocalModels = false;
        mod.env.useBrowserCache = true;
      }
      return mod.pipeline('automatic-speech-recognition', 'Xenova/whisper-base', {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (info) => {
          if (info && typeof info.progress === 'number') {
            reportProgress(Math.round(info.progress));
          }
        },
      });
    })().catch((err) => {
      transcriberPromise = null;
      throw err;
    });
  }
  return transcriberPromise;
}

self.onmessage = async (event) => {
  const { id, type, pcm } = event.data || {};
  if (!id) return;
  if (type === 'preload') {
    try {
      self.postMessage({ id, type: 'progress', status: 'loading_model' });
      await getTranscriber((pct) => {
        self.postMessage({ id, type: 'progress', status: 'loading_model', progressPct: pct });
      });
      self.postMessage({ id, type: 'result', text: '' });
    } catch (err) {
      self.postMessage({
        id,
        type: 'error',
        error: err && err.message ? String(err.message) : 'Falha ao pré-carregar Whisper local.',
      });
    }
    return;
  }
  if (!pcm) return;
  try {
    self.postMessage({ id, type: 'progress', status: 'loading_model' });
    const asr = await getTranscriber((pct) => {
      self.postMessage({ id, type: 'progress', status: 'loading_model', progressPct: pct });
    });
    self.postMessage({ id, type: 'progress', status: 'transcribing' });
    const output = await asr(pcm, {
      language: 'portuguese',
      task: 'transcribe',
      temperature: 0,
      condition_on_previous_text: false,
      repetition_penalty: 1.1,
      no_repeat_ngram_size: 3,
      chunk_length_s: 25,
      stride_length_s: 4,
      return_timestamps: false,
    });
    const text = typeof output === 'string'
      ? output
      : Array.isArray(output)
        ? output.map((x) => (x && x.text) || '').join(' ')
        : (output && output.text) || '';
    self.postMessage({ id, type: 'result', text: String(text || '') });
  } catch (err) {
    self.postMessage({
      id,
      type: 'error',
      error: err && err.message ? String(err.message) : 'Falha na transcrição local.',
    });
  }
};
`;

const WHISPER_IDLE_DISPOSE_MS = 5 * 60_000;
let workerInstance: Worker | null = null;
let workerBlobUrl: string | null = null;
let idleDisposeTimer: number | null = null;
let modelLoadedOnce = false;
let reqSeq = 0;
const pendingMap = new Map<number, WorkerPending>();

function clearIdleDisposeTimer(): void {
  if (idleDisposeTimer !== null) {
    window.clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
}

function scheduleIdleDispose(): void {
  clearIdleDisposeTimer();
  if (typeof window === 'undefined' || pendingMap.size > 0 || !workerInstance) return;
  idleDisposeTimer = window.setTimeout(() => {
    idleDisposeTimer = null;
    if (pendingMap.size === 0) {
      disposeLocalSpeechWorker();
    }
  }, WHISPER_IDLE_DISPOSE_MS);
}

function getOrCreateWorker(): Worker {
  if (workerInstance) return workerInstance;
  const blob = new Blob([WORKER_SCRIPT], { type: 'text/javascript' });
  workerBlobUrl = URL.createObjectURL(blob);
  const w = new Worker(workerBlobUrl, { type: 'module' });
  w.onmessage = (event: MessageEvent) => {
    const data = event.data as {
      id?: number;
      type?: 'progress' | 'result' | 'error';
      status?: 'loading_model' | 'transcribing';
      progressPct?: number;
      text?: string;
      error?: string;
    };
    if (!data || typeof data.id !== 'number') return;
    const entry = pendingMap.get(data.id);
    if (!entry) return;
    if (data.type === 'progress') {
      if (data.status === 'transcribing') modelLoadedOnce = true;
      entry.onProgress?.({
        status: data.status || 'loading_model',
        progressPct: data.progressPct,
      });
      return;
    }
    pendingMap.delete(data.id);
    if (data.type === 'result') {
      modelLoadedOnce = true;
      entry.onProgress?.({ status: 'ready' });
      entry.resolve(cleanWhisperTranscript(data.text || ''));
    } else {
      const errMsg = data.error || 'Falha na transcrição local.';
      entry.onProgress?.({ status: 'error', message: errMsg });
      entry.reject(new Error(errMsg));
    }
  };
  w.onerror = (ev) => {
    const err = new Error(ev.message || 'Erro no worker de transcrição local.');
    for (const [, p] of pendingMap) {
      p.reject(err);
    }
    pendingMap.clear();
    disposeLocalSpeechWorker();
  };
  workerInstance = w;
  return w;
}

export function isLocalWhisperReady(): boolean {
  return modelLoadedOnce;
}

/**
 * Warms up the local Whisper Tiny Web Worker in the background (non-blocking, zero tokens)
 * so the first post-trade transcription starts immediately without download delay.
 */
export function preloadLocalSpeechWorker(onProgress?: (p: LocalSpeechProgress) => void): void {
  if (typeof window === 'undefined' || modelLoadedOnce) return;
  try {
    clearIdleDisposeTimer();
    const w = getOrCreateWorker();
    const id = ++reqSeq;
    pendingMap.set(id, {
      onProgress,
      resolve: () => {
        scheduleIdleDispose();
      },
      reject: () => {
        scheduleIdleDispose();
      },
    });
    w.postMessage({ id, type: 'preload' });
  } catch {
    // Non-fatal preload failure — transcribeAudioBlobLocally will retry on demand
  }
}

export function disposeLocalSpeechWorker(): void {
  clearIdleDisposeTimer();
  if (workerInstance) {
    try {
      workerInstance.terminate();
    } catch {
      // ignore
    }
    workerInstance = null;
  }
  if (workerBlobUrl) {
    try {
      URL.revokeObjectURL(workerBlobUrl);
    } catch {
      // ignore
    }
    workerBlobUrl = null;
  }
}

/**
 * Decodes an audio Blob (WebM/Opus/WAV/OGG) to 16 kHz mono Float32Array PCM using Web Audio API.
 */
async function decodeBlobToPcm16k(blob: Blob): Promise<Float32Array | null> {
  if (!blob || blob.size < 400) return null;
  const AudioCtx =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx || typeof OfflineAudioContext === 'undefined') return null;

  const arrayBuffer = await blob.arrayBuffer();
  // Always decode at the device's native sample rate to avoid aliasing/distortion on 48 kHz Windows headsets;
  // OfflineAudioContext handles clean bandlimited resampling to 16 kHz mono for Whisper.
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const clampedDuration = Math.min(decoded.duration, WHISPER_MAX_CLIP_SECONDS);
    if (!Number.isFinite(clampedDuration) || clampedDuration < 0.35) return null;

    const targetFrames = Math.max(1, Math.ceil(clampedDuration * WHISPER_TARGET_SAMPLE_RATE));
    const offline = new OfflineAudioContext(1, targetFrames, WHISPER_TARGET_SAMPLE_RATE);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    // If longer than max clip seconds, transcribe the most recent tail (contains exit + post-trade reflection)
    const offsetSec = Math.max(0, decoded.duration - clampedDuration);
    src.start(0, offsetSec, clampedDuration);
    const rendered = await offline.startRendering();
    const raw = new Float32Array(rendered.getChannelData(0));
    if (!hasAudibleSpeech(raw)) return null;
    return normalizePcmForWhisper(raw, { sampleRate: WHISPER_TARGET_SAMPLE_RATE });
  } catch {
    return null;
  } finally {
    void ctx.close().catch(() => {});
  }
}

/**
 * Transcribes a recorded audio Blob locally in PT-BR with zero API calls / zero tokens.
 * Returns null if the clip is silent or too short.
 */
export async function transcribeAudioBlobLocally(
  blob: Blob,
  onProgress?: (p: LocalSpeechProgress) => void
): Promise<string | null> {
  const pcm = await decodeBlobToPcm16k(blob);
  if (!pcm || !hasAudibleSpeech(pcm)) {
    return null;
  }

  clearIdleDisposeTimer();
  const worker = getOrCreateWorker();
  const id = ++reqSeq;
  return new Promise<string | null>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      if (pendingMap.has(id)) {
        pendingMap.delete(id);
        scheduleIdleDispose();
        reject(new Error('Tempo esgotado na transcrição local.'));
      }
    }, 90_000);

    pendingMap.set(id, {
      onProgress,
      resolve: (text) => {
        window.clearTimeout(timeout);
        scheduleIdleDispose();
        resolve(text || null);
      },
      reject: (err) => {
        window.clearTimeout(timeout);
        scheduleIdleDispose();
        reject(err);
      },
    });

    worker.postMessage({ id, pcm }, [pcm.buffer]);
  });
}

function blobToBase64Payload(blob: Blob): Promise<{ base64: string; mimeType: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx < 0) {
        reject(new Error('Falha ao codificar áudio.'));
        return;
      }
      const rawMime = (blob.type || 'audio/webm').split(';')[0].trim().toLowerCase();
      resolve({
        base64: result.slice(commaIdx + 1),
        mimeType: rawMime || 'audio/webm',
      });
    };
    reader.onerror = () => reject(new Error('Falha ao ler áudio gravado.'));
    reader.readAsDataURL(blob);
  });
}

export interface SmartTranscribeResult {
  text: string | null;
  engine: 'cloud' | 'local';
}

/**
 * Transcribes PT-BR trading audio using /api/ai/transcribe-audio (gemini-3.5-transcribe with B3 glossary,
 * 0% local CPU/WASM). Falls back seamlessly to local whisper-base when offline or if the server route fails.
 */
export async function transcribeAudioBlobWithFallback(
  blob: Blob,
  options?: {
    idToken?: string | null;
    onProgress?: (p: LocalSpeechProgress) => void;
    preferLocal?: boolean;
  }
): Promise<SmartTranscribeResult> {
  if (!blob || blob.size < 400) {
    return { text: null, engine: 'local' };
  }

  if (!options?.preferLocal && typeof navigator !== 'undefined' && navigator.onLine !== false) {
    try {
      options?.onProgress?.({ status: 'transcribing' });
      const { base64, mimeType } = await blobToBase64Payload(blob);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (options?.idToken) {
        headers.Authorization = `Bearer ${options.idToken}`;
      }
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 18_000);
      try {
        const resp = await fetch('/api/ai/transcribe-audio', {
          method: 'POST',
          headers,
          body: JSON.stringify({ audioBase64: base64, mimeType }),
          signal: controller.signal,
        });
        if (resp.ok) {
          const data = (await resp.json()) as { text?: string };
          const cleaned = cleanWhisperTranscript(data.text || '');
          options?.onProgress?.({ status: 'ready' });
          return { text: cleaned || null, engine: 'cloud' };
        }
      } finally {
        window.clearTimeout(timeoutId);
      }
    } catch {
      // Offline / transient network error -> seamlessly fall back to local Whisper base
    }
  }

  const localText = await transcribeAudioBlobLocally(blob, options?.onProgress);
  return { text: localText, engine: 'local' };
}
