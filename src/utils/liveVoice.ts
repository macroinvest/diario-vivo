export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((evt: {
    resultIndex: number;
    results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
  }) => void) | null;
  onerror: ((evt: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

function pickPtBrVoice(): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported()) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  return (
    voices.find((v) => v.lang.toLowerCase() === 'pt-br' && /google|microsoft|luciana|maria|francisca|antonio/i.test(v.name)) ??
    voices.find((v) => v.lang.toLowerCase() === 'pt-br') ??
    voices.find((v) => v.lang.toLowerCase().startsWith('pt')) ??
    null
  );
}

export function formatSpokenPtBr(text: string): string {
  let out = String(text ?? '').trim();
  if (!out) return '';
  // Remove noisy "(OCR Local)" / "(IA)" parenthetical tags from spoken alerts
  out = out.replace(/\s*\(\s*(?:OCR\s*Local|IA(?:\s*Vision)?)\s*\)/gi, '');
  // Replace arrows and pipe separators with natural speech pauses
  out = out.replace(/\s*(?:→|->)\s*/g, ' para ');
  out = out.replace(/\s*\|\s*/g, '. ');
  // Normalize price marker "@" ("1 WDO @ 5036" -> "1 WDO no 5036")
  out = out.replace(/\s+@\s+/g, ' no ');
  // Expand common Brazilian futures tickers
  out = out.replace(/\bWDO(?:FUT|[FGHJKMNQUVXZ]\d{2})?\b/gi, 'minidólar');
  out = out.replace(/\bDOL(?:FUT|[FGHJKMNQUVXZ]\d{2})?\b/gi, 'dólar cheio');
  out = out.replace(/\bWIN(?:FUT|[FGHJKMNQUVXZ]\d{2})?\b/gi, 'mini-índice');
  out = out.replace(/\bIND(?:FUT|[FGHJKMNQUVXZ]\d{2})?\b/gi, 'índice cheio');
  // Expand contract/points abbreviations (singular & plural)
  out = out.replace(/\b1\s*ctrs?\b/gi, '1 contrato');
  out = out.replace(/\b(\d+)\s*ctrs?\b/gi, '$1 contratos');
  out = out.replace(/\bctrs?\b/gi, 'contratos');
  out = out.replace(/\b([+-]?\d+(?:[.,]\d+)?)\s*pts?\b/gi, '$1 pontos');
  // Naturalize decimal futures prices (e.g. "5161.5" -> "5161 vírgula 5")
  out = out.replace(/\b(\d{3,6})\.5\b/g, '$1 vírgula 5');
  // Naturalize R$ currency amounts (e.g. "R$ 40,91" -> "40 reais e 91 centavos")
  out = out.replace(/R\$\s*([+-]?)\s*(\d+)(?:,(\d{2}))?/gi, (_m, sign, reaisStr, centsStr) => {
    const minus = sign === '-' ? 'menos ' : '';
    const reais = Number(reaisStr);
    const reaisWord = reais === 1 ? 'real' : 'reais';
    if (!centsStr || centsStr === '00') {
      return `${minus}${reais} ${reaisWord}`;
    }
    const cents = Number(centsStr);
    const centsWord = cents === 1 ? 'centavo' : 'centavos';
    return `${minus}${reais} ${reaisWord} e ${cents} ${centsWord}`;
  });
  return out.replace(/\s{2,}/g, ' ').trim();
}

export interface TtsPlaybackState {
  isSpeaking: boolean;
  lastSpokenText: string;
  lastSpokenStartMs: number;
  lastSpokenEndMs: number;
  estimatedEndMs: number;
}

const ttsState: TtsPlaybackState = {
  isSpeaking: false,
  lastSpokenText: '',
  lastSpokenStartMs: 0,
  lastSpokenEndMs: 0,
  estimatedEndMs: 0,
};
let ttsGeneration = 0;

export function getTtsPlaybackState(): TtsPlaybackState {
  return { ...ttsState };
}

function normalizeForEchoCompare(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function boundedEditDistance(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

/**
 * Detects when the browser's microphone picks up the app's own PT-BR TTS announcement
 * (e.g. "Adição de lote detectada" heard back as "edição de lote adição de lote"),
 * while still allowing genuine unrelated trader speech ("abaixo da mínima", "vou zerar").
 */
export function isLikelyTtsEcho(
  transcript: string,
  state: TtsPlaybackState = ttsState,
  nowMs: number = Date.now(),
  options?: { allowPostTradeAnswer?: boolean }
): boolean {
  const normSpoken = normalizeForEchoCompare(transcript);
  const normTts = normalizeForEchoCompare(state.lastSpokenText);
  if (!normSpoken || !normTts) return false;

  const endRef = Math.max(state.lastSpokenEndMs, state.estimatedEndMs);
  const tailGuardMs = 950;
  const recentWindowMs = 3400;
  const inActiveOrTail = state.isSpeaking || nowMs <= endRef + tailGuardMs;
  const inRecentWindow = state.isSpeaking || nowMs <= endRef + recentWindowMs;
  if (!inRecentWindow) return false;

  if (normTts.includes(normSpoken) && normSpoken.length >= 6) return true;

  const spokenTokens = normSpoken.split(' ').filter((w) => w.length >= 2);
  const ttsTokens = normTts.split(' ').filter((w) => w.length >= 2);
  if (spokenTokens.length === 0 || ttsTokens.length === 0) return false;

  // When awaiting a post-trade emotional answer and TTS has already finished speaking,
  // natural trader replies ("Fiquei tranquilo", "Segui o plano, tranquilo") share 1-2 roots
  // with the prompt ("Seguiu o plano e como ficou emocionalmente?"). Only reject near-verbatim
  // echoes of the question itself.
  if (options?.allowPostTradeAnswer && !state.isSpeaking) {
    let exactHits = 0;
    for (const tok of spokenTokens) {
      if (ttsTokens.includes(tok)) exactHits += 1;
    }
    const exactRatio = exactHits / spokenTokens.length;
    return spokenTokens.length >= 3 && exactRatio >= 0.8;
  }

  let matched = 0;
  for (const tok of spokenTokens) {
    const isHit = ttsTokens.some((ref) => {
      if (tok === ref) return true;
      if (tok.length >= 4 && ref.length >= 4) {
        return boundedEditDistance(tok, ref, tok.length >= 6 ? 2 : 1) <= (tok.length >= 6 ? 2 : 1);
      }
      return false;
    });
    if (isHit) matched += 1;
  }

  const ratio = matched / spokenTokens.length;
  if (ratio >= 0.45) return true;
  if (inActiveOrTail && ratio >= 0.3 && matched >= 2) return true;
  return false;
}

const LOT_ADDITION_EVENT_RE =
  /^Adi[çc][ãa]o de lote(?:\s+detectada)?:\s*(\d+)\s*(?:→|->|para)\s*(\d+)\s*\(giro total:\s*(\d+)\s*ctrs?\)\.?$|^(?:Adi[çc][ãa]o de lote,\s*)?total\s*(\d+)\s*contratos?\.?$/i;

export function parseLotAdditionEvent(text: string): { from: number; to: number; total: number } | null {
  const m = String(text ?? '').trim().match(LOT_ADDITION_EVENT_RE);
  if (!m) return null;
  if (m[4]) {
    const total = Number(m[4]);
    return { from: Math.max(1, total - 1), to: total, total };
  }
  return { from: Number(m[1]), to: Number(m[2]), total: Number(m[3]) };
}

export function buildCoalescedLotSpeech(_fromCtrs: number, _toCtrs: number, totalGirado: number): string {
  return `Total ${totalGirado} ${totalGirado === 1 ? 'contrato' : 'contratos'}.`;
}

export function speakPtBr(text: string, options?: { interrupt?: boolean; rate?: number }): boolean {
  const clean = formatSpokenPtBr(text);
  if (!clean || !isSpeechSynthesisSupported()) return false;
  try {
    const synth = window.speechSynthesis;
    if (options?.interrupt) {
      synth.cancel();
    }
    const gen = ++ttsGeneration;
    const now = Date.now();
    const rate = options?.rate ?? 1.06;
    const estDurationMs = Math.max(900, Math.round((clean.length * 78) / rate) + 450);

    ttsState.isSpeaking = true;
    ttsState.lastSpokenText = clean;
    ttsState.lastSpokenStartMs = now;
    ttsState.lastSpokenEndMs = now + estDurationMs;
    ttsState.estimatedEndMs = now + estDurationMs;

    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'pt-BR';
    utter.rate = rate;
    utter.onstart = () => {
      if (gen !== ttsGeneration) return;
      ttsState.isSpeaking = true;
    };
    utter.onend = () => {
      if (gen !== ttsGeneration) return;
      const doneMs = Date.now();
      ttsState.isSpeaking = false;
      ttsState.lastSpokenEndMs = doneMs;
      ttsState.estimatedEndMs = doneMs;
    };
    utter.onerror = () => {
      if (gen !== ttsGeneration) return;
      const doneMs = Date.now();
      ttsState.isSpeaking = false;
      ttsState.lastSpokenEndMs = doneMs;
      ttsState.estimatedEndMs = doneMs;
    };
    const voice = pickPtBrVoice();
    if (voice) utter.voice = voice;
    synth.speak(utter);
    return true;
  } catch {
    return false;
  }
}

export function stopSpeaking(): void {
  ttsGeneration += 1;
  ttsState.isSpeaking = false;
  ttsState.lastSpokenEndMs = Date.now();
  ttsState.estimatedEndMs = ttsState.lastSpokenEndMs;
  if (!isSpeechSynthesisSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

export function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
