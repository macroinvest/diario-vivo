/**
 * Pure Voice Activity Detection (VAD) state machine for low-latency live trading voice capture.
 * Decouples speech transcription from video recording so trader reflections appear in ~2s
 * instead of waiting for trade close / post-trade video finalization.
 */

export type LiveVoicePhase = 'idle' | 'listening' | 'transcribing';

export interface VoiceVadConfig {
  /** Minimum RMS energy [0..1] to consider active speech (default 0.018). */
  speechThreshold: number;
  /** RMS below this value counts as silence once speech started (hysteresis, default 0.012). */
  silenceThreshold: number;
  /** Consecutive speech duration (ms) required to confirm speech start (avoids clicks/pops, default 220ms). */
  minSpeechConfirmMs: number;
  /** Silence duration (ms) after speech that triggers a chunk flush (default 1500ms). */
  silenceFlushMs: number;
  /** Maximum utterance duration (ms) before forcing an intermediate flush (default 6500ms). */
  maxChunkMs: number;
  /** Minimum total speech duration (ms) required to send a clip for transcription (default 450ms). */
  minSendableSpeechMs: number;
}

export const DEFAULT_VOICE_VAD_CONFIG: VoiceVadConfig = {
  speechThreshold: 0.018,
  silenceThreshold: 0.012,
  minSpeechConfirmMs: 220,
  silenceFlushMs: 1500,
  maxChunkMs: 6500,
  minSendableSpeechMs: 450,
};

export interface VoiceVadState {
  speaking: boolean;
  /** Timestamp when RMS first crossed speechThreshold during idle. */
  speechCandidateSinceMs: number | null;
  /** Timestamp when confirmed speech utterance began. */
  utteranceStartMs: number | null;
  /** Timestamp when RMS dropped below silenceThreshold while speaking. */
  silenceSinceMs: number | null;
  /** Accumulated active speech ms in current utterance. */
  voicedMs: number;
  lastSampleMs: number | null;
}

export interface VoiceVadStepResult {
  next: VoiceVadState;
  action: 'none' | 'speech_started' | 'flush_clip' | 'discard_clip';
}

export function createInitialVoiceVadState(): VoiceVadState {
  return {
    speaking: false,
    speechCandidateSinceMs: null,
    utteranceStartMs: null,
    silenceSinceMs: null,
    voicedMs: 0,
    lastSampleMs: null,
  };
}

/**
 * Advances the VAD state machine on each lightweight AnalyserNode RMS sample (~80-120ms).
 * Pure function — zero DOM or WebAudio dependencies.
 */
export function stepVoiceVad(
  prev: VoiceVadState,
  rms: number,
  nowMs: number,
  overrides?: Partial<VoiceVadConfig>
): VoiceVadStepResult {
  const cfg: VoiceVadConfig = overrides ? { ...DEFAULT_VOICE_VAD_CONFIG, ...overrides } : DEFAULT_VOICE_VAD_CONFIG;
  const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;
  const dtMs = prev.lastSampleMs != null ? Math.max(0, Math.min(500, nowMs - prev.lastSampleMs)) : 100;

  if (!prev.speaking) {
    if (safeRms >= cfg.speechThreshold) {
      const candidateSince = prev.speechCandidateSinceMs ?? nowMs;
      if (nowMs - candidateSince >= cfg.minSpeechConfirmMs) {
        return {
          action: 'speech_started',
          next: {
            speaking: true,
            speechCandidateSinceMs: null,
            utteranceStartMs: candidateSince,
            silenceSinceMs: null,
            voicedMs: Math.max(dtMs, nowMs - candidateSince),
            lastSampleMs: nowMs,
          },
        };
      }
      return {
        action: 'none',
        next: {
          ...prev,
          speechCandidateSinceMs: candidateSince,
          lastSampleMs: nowMs,
        },
      };
    }

    return {
      action: 'none',
      next: {
        ...prev,
        speechCandidateSinceMs: null,
        lastSampleMs: nowMs,
      },
    };
  }

  // Currently speaking
  const startMs = prev.utteranceStartMs ?? nowMs;
  const totalElapsedMs = nowMs - startMs;
  const isVoicedFrame = safeRms >= cfg.silenceThreshold;
  const nextVoicedMs = isVoicedFrame ? prev.voicedMs + dtMs : prev.voicedMs;

  if (totalElapsedMs >= cfg.maxChunkMs) {
    const canSend = nextVoicedMs >= cfg.minSendableSpeechMs;
    return {
      action: canSend ? 'flush_clip' : 'discard_clip',
      next: {
        ...createInitialVoiceVadState(),
        lastSampleMs: nowMs,
      },
    };
  }

  if (isVoicedFrame) {
    return {
      action: 'none',
      next: {
        ...prev,
        silenceSinceMs: null,
        voicedMs: nextVoicedMs,
        lastSampleMs: nowMs,
      },
    };
  }

  // Silence while speaking
  const silenceSince = prev.silenceSinceMs ?? nowMs;
  if (nowMs - silenceSince >= cfg.silenceFlushMs) {
    const canSend = prev.voicedMs >= cfg.minSendableSpeechMs;
    return {
      action: canSend ? 'flush_clip' : 'discard_clip',
      next: {
        ...createInitialVoiceVadState(),
        lastSampleMs: nowMs,
      },
    };
  }

  return {
    action: 'none',
    next: {
      ...prev,
      silenceSinceMs: silenceSince,
      lastSampleMs: nowMs,
    },
  };
}

/**
 * Deduplicates near-identical consecutive live voice transcripts within a short window
 * (e.g., if pre-roll overlap or double click emits the same phrase).
 */
export function isDuplicateLiveVoiceLine(
  candidate: string,
  recentLines: Array<{ text: string; tsMs: number }>,
  nowMs: number,
  windowMs = 6000
): boolean {
  const norm = candidate
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return true;
  for (let i = recentLines.length - 1; i >= 0; i--) {
    const item = recentLines[i];
    if (nowMs - item.tsMs > windowMs) break;
    const prevNorm = item.text
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (prevNorm === norm) return true;
  }
  return false;
}
