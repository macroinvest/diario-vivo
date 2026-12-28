/**
 * Pure audio & zero-token local speech helpers (unit-testable, zero DOM deps).
 */

export interface AudioInputOption {
  deviceId: string;
  label: string;
}

export const WHISPER_TARGET_SAMPLE_RATE = 16_000;
export const WHISPER_MAX_CLIP_SECONDS = 90;

const HALLUCINATION_PATTERNS: RegExp[] = [
  /^\s*[\[(]?\s*(m[uú]sica|music|aplausos|risos|sil[eê]ncio|ru[ií]do|som|inaud[ií]vel|blank_audio)\s*[\])]?\s*[.!?]*\s*$/i,
  /legendas?\s+pel[ao]\s+comunidade/i,
  /amara\.org/i,
  /inscreva-?se\s+no\s+canal/i,
  /obrigad[oa]\s+por\s+assistir/i,
  /subtitles?\s+by/i,
  /^\s*[.\-_,!?…\s]+\s*$/,
];

/**
 * Computes Root-Mean-Square (RMS) loudness in [0, 1] for mono PCM samples.
 */
export function computeAudioRms(samples: Float32Array): number {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  const step = samples.length > 48_000 ? 4 : 1;
  let count = 0;
  for (let i = 0; i < samples.length; i += step) {
    const v = samples[i];
    sumSq += v * v;
    count += 1;
  }
  return count > 0 ? Math.sqrt(sumSq / count) : 0;
}

/**
 * Checks whether a 16 kHz mono clip contains enough audible speech energy to justify local Whisper inference.
 * Checks windowed peaks so a short spoken sentence inside a 45s trade is still detected cleanly.
 */
export function hasAudibleSpeech(
  samples: Float32Array,
  options?: {
    sampleRate?: number;
    minRms?: number;
    minDurationSec?: number;
  }
): boolean {
  const sampleRate = options?.sampleRate ?? WHISPER_TARGET_SAMPLE_RATE;
  const minRms = options?.minRms ?? 0.011;
  const minDurationSec = options?.minDurationSec ?? 0.35;
  if (!samples || samples.length < Math.floor(sampleRate * minDurationSec)) {
    return false;
  }

  // Evaluate 250ms windows so brief spoken phrases in a longer clip are never averaged away
  const windowSize = Math.max(256, Math.floor(sampleRate * 0.25));
  let activeWindows = 0;
  for (let start = 0; start + windowSize <= samples.length; start += windowSize) {
    let sumSq = 0;
    for (let i = start; i < start + windowSize; i += 2) {
      const v = samples[i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, Math.ceil(windowSize / 2)));
    if (rms >= minRms) {
      activeWindows += 1;
      if (activeWindows >= 2) return true;
    }
  }
  return computeAudioRms(samples) >= minRms;
}

/**
 * Cleans common Whisper tiny/base silence hallucinations and redundant whitespace.
 */
export function cleanWhisperTranscript(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\((?:m[uú]sica|music|aplausos|sil[eê]ncio|risos|ru[ií]do)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned || cleaned.length < 2) return '';
  for (const re of HALLUCINATION_PATTERNS) {
    if (re.test(cleaned)) return '';
  }

  // Reject degenerate single-token repetition loops (e.g., "é é é é é")
  const words = cleaned.split(/\s+/);
  if (words.length >= 4) {
    const unique = new Set(words.map((w) => w.toLowerCase().replace(/[^a-zà-ÿ0-9]/gi, '')));
    if (unique.size <= 1) return '';
  }

  return cleaned;
}

/**
 * Selects the saved microphone device ID if still present, otherwise falls back to system default ('').
 */
export function pickPreferredMicDeviceId(
  devices: AudioInputOption[],
  savedId: string | null | undefined
): string {
  const normalized = (savedId ?? '').trim();
  if (!normalized) return '';
  return devices.some((d) => d.deviceId === normalized) ? normalized : '';
}

/**
 * Formats an audio input label cleanly for the Ao Vivo selector dropdown.
 */
export function formatMicDeviceLabel(label: string, index: number): string {
  const clean = String(label || '').trim();
  if (!clean) return `Microfone ${index + 1}`;
  return clean.length > 52 ? `${clean.slice(0, 49)}...` : clean;
}
