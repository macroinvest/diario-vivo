import type {
  AiAnalysis,
  EmotionalState,
  EmocionalPalavra,
  FichaTecnica,
  RitmoVoz,
  TradeSide,
} from '../types/diario.ts';
import {
  ALINHAMENTO_EXTERNO_OPTIONS,
  ALINHAMENTO_INTERNO_OPTIONS,
  ALVO_EM_OPTIONS,
  COMO_SAIU_OPTIONS,
  EMOCIONAL_PALAVRA_OPTIONS,
  LEITURA_FLUXO_OPTIONS,
  MOTIVADOR_ENTRADA_OPTIONS,
  NOTA_EXECUCAO_OPTIONS,
  POI_OPTIONS,
  SAIDA_POR_OPTIONS,
  SALDO_AGRESSAO_OPTIONS,
  STOP_ATRAS_OPTIONS,
  TIPO_MERCADO_OPTIONS,
} from '../types/diario.ts';

/** Recording pre-roll before effective trade entry (20 seconds). */
export const PRE_ROLL_TARGET_MS = 20_000;

/** Recording tail after the trader answers the post-trade question (10 seconds). */
export const POST_ANSWER_TAIL_MS = 10_000;

/** Safety timeout to finalize recording if the trader stays silent after closing. */
export const POST_ANSWER_FALLBACK_TIMEOUT_MS = 45_000;

/** Short, direct post-trade prompt spoken right after closing a position. */
export const SHORT_POST_TRADE_PROMPT = 'Seguiu o plano e como ficou emocionalmente?';

function normalizePt(text: string): string {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s/+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mapEmocionalPalavraToState(palavra: string | null | undefined): EmotionalState | null {
  if (!palavra) return null;
  const norm = normalizePt(palavra);
  if (norm === 'tranquilo' || norm === 'confiante' || norm === 'calmo' || norm === 'sereno') {
    return 'BOM';
  }
  if (norm === 'ansioso' || norm === 'acelerado' || norm === 'impaciente') {
    return 'NEUTRO';
  }
  if (norm === 'ganancioso' || norm === 'medo' || norm === 'frustrado') {
    return 'RUIM';
  }
  return null;
}

export function normalizeEmocionalPalavra(raw: string | null | undefined): EmocionalPalavra | null {
  if (!raw) return null;
  const norm = normalizePt(raw);
  if (!norm) return null;
  const exact = EMOCIONAL_PALAVRA_OPTIONS.find((opt) => normalizePt(opt) === norm);
  if (exact) return exact;
  if (/\b(tranquil\w*|calm\w*|seren\w*|paz|de boa|suave|controlad\w*|centrad\w*|focado|normal|bem)\b/.test(norm)) {
    return 'Tranquilo';
  }
  if (/\b(confian\w*|segur\w*|firme|convict\w*|otimo|excelente)\b/.test(norm)) {
    return 'Confiante';
  }
  if (/\b(ansios\w*|ansiedad\w*|tens\w*|nervos\w*|apreensiv\w*|agoni\w*)\b/.test(norm)) {
    return 'Ansioso';
  }
  if (/\b(acelerad\w*|euforic\w*|agitad\w*|pressa|afobad\w*|adrenalin\w*)\b/.test(norm)) {
    return 'Acelerado';
  }
  if (/\b(impacien\w*|sem paciencia|inquiet\w*|antecip\w*)\b/.test(norm)) {
    return 'Impaciente';
  }
  if (/\b(gananci\w*|ambic\w*|olho grande|estic\w* demais|querendo mais)\b/.test(norm)) {
    return 'Ganancioso';
  }
  if (/\b(medo|receio|assustad\w*|travad\w*|hesit\w*|insegur\w*|pavor)\b/.test(norm)) {
    return 'Medo';
  }
  if (/\b(frustrad\w*|raiva|irritad\w*|puto|bravo|revoltad\w*|desanimad\w*|triste|chatead\w*|mal)\b/.test(norm)) {
    return 'Frustrado';
  }
  return null;
}

export interface PostTradeAnswerClassification {
  emocional_palavra: EmocionalPalavra | null;
  emocional: EmotionalState | null;
  sentimentos: string[];
  boa_operacao: boolean | null;
}

/**
 * Classifies the trader's spoken or typed post-trade response in 0ms / 0 tokens.
 * Extracts the standardized 1-word emotional state and whether they followed the plan.
 */
export function classifyPostTradeAnswer(text: string): PostTradeAnswerClassification {
  const norm = normalizePt(text);
  if (!norm) {
    return { emocional_palavra: null, emocional: null, sentimentos: [], boa_operacao: null };
  }

  // Negative/high-risk emotions take precedence if mixed ("tava tranquilo mas fiquei ansioso")
  let palavra: EmocionalPalavra | null = null;
  if (/\b(frustrad\w*|raiva|irritad\w*|puto|bravo|revoltad\w*|chatead\w*|desanimad\w*)\b/.test(norm)) {
    palavra = 'Frustrado';
  } else if (/\b(medo|receio|assustad\w*|travad\w*|hesit\w*|insegur\w*)\b/.test(norm)) {
    palavra = 'Medo';
  } else if (/\b(gananci\w*|olho grande|estic\w* demais|querendo mais)\b/.test(norm)) {
    palavra = 'Ganancioso';
  } else if (/\b(impacien\w*|sem paciencia|inquiet\w*)\b/.test(norm)) {
    palavra = 'Impaciente';
  } else if (/\b(acelerad\w*|euforic\w*|agitad\w*|afobad\w*|pressa)\b/.test(norm)) {
    palavra = 'Acelerado';
  } else if (/\b(ansios\w*|ansiedad\w*|tens\w*|nervos\w*|apreensiv\w*)\b/.test(norm)) {
    palavra = 'Ansioso';
  } else if (/\b(confian\w*|segur\w*|firme|convict\w*)\b/.test(norm)) {
    palavra = 'Confiante';
  } else if (/\b(tranquil\w*|calm\w*|seren\w*|de boa|suave|controlad\w*|centrad\w*|focado|normal|bem|neutr\w*)\b/.test(norm)) {
    palavra = 'Tranquilo';
  }

  const emocional = mapEmocionalPalavraToState(palavra);
  const sentimentos: string[] = [];
  if (palavra === 'Medo') sentimentos.push('Medo');
  else if (palavra === 'Frustrado') sentimentos.push('Raiva/Frustração');
  else if (palavra === 'Ansioso' || palavra === 'Acelerado') sentimentos.push('Ansiedade');
  else if (palavra === 'Impaciente') sentimentos.push('Impaciência');
  else if (palavra === 'Ganancioso') sentimentos.push('Ganância');
  else if (palavra === 'Confiante') sentimentos.push('Confiança');
  else if (palavra === 'Tranquilo') sentimentos.push('Nenhuma emoção intensa');

  let boa_operacao: boolean | null = null;
  if (
    /\b(nao segui|fora do plano|foradoplano|quebrei|impulso|nao respeitei|errei o plano|fugi do plano|nao foi boa|operacao ruim|cliquei errado)\b/.test(
      norm
    )
  ) {
    boa_operacao = false;
  } else if (
    /\b(segui|dentro do plano|respeitei o plano|plano certinho|boa operacao|tudo no plano|sim segui|sim tranquilo|sim confiante)\b/.test(
      norm
    )
  ) {
    boa_operacao = true;
  }

  return {
    emocional_palavra: palavra,
    emocional,
    sentimentos,
    boa_operacao,
  };
}

function filterAllowedList(values: unknown, allowed: readonly string[], remap?: Record<string, string>): string[] {
  if (!Array.isArray(values)) return [];
  const allowedByNorm = new Map(allowed.map((opt) => [normalizePt(opt), opt]));
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const norm = normalizePt(raw);
    const remapped = remap?.[norm] ?? raw;
    const match = allowedByNorm.get(normalizePt(remapped));
    if (match && !out.includes(match)) out.push(match);
  }
  return out;
}

function matchAllowedScalar(value: unknown, allowed: readonly string[]): string | null {
  if (typeof value !== 'string') return null;
  const norm = normalizePt(value);
  if (!norm) return null;
  return allowed.find((opt) => normalizePt(opt) === norm) ?? null;
}

/**
 * Merges Gemini's replay analysis into an operation's FichaTecnica while preserving
 * OCR-authoritative values (mep, men, parcial) and any trader-confirmed answers.
 */
export function mergeAiIntoFicha(
  existingFicha: FichaTecnica | undefined,
  analysis: AiAnalysis | undefined,
  hadPartial?: boolean | null
): FichaTecnica {
  const prev: FichaTecnica = { ...(existingFicha ?? {}) };
  const aiF: Partial<FichaTecnica> = analysis?.ficha_tecnica ?? {};

  const out: FichaTecnica = { ...prev };

  const setIfEmptyScalar = <K extends keyof FichaTecnica>(key: K, value: FichaTecnica[K]) => {
    const cur = out[key];
    if ((cur == null || cur === '') && value != null && value !== '') {
      out[key] = value;
    }
  };

  const setIfEmptyList = <K extends keyof FichaTecnica>(key: K, values: string[]) => {
    const cur = out[key];
    if ((!Array.isArray(cur) || cur.length === 0) && values.length > 0) {
      out[key] = values as FichaTecnica[K];
    }
  };

  setIfEmptyScalar('tipo_mercado', matchAllowedScalar(aiF.tipo_mercado, TIPO_MERCADO_OPTIONS));
  setIfEmptyScalar('saldo_agressao', matchAllowedScalar(aiF.saldo_agressao, SALDO_AGRESSAO_OPTIONS));
  setIfEmptyScalar('como_saiu', matchAllowedScalar(aiF.como_saiu, COMO_SAIU_OPTIONS));
  setIfEmptyScalar('nota_execucao', matchAllowedScalar(aiF.nota_execucao, NOTA_EXECUCAO_OPTIONS));
  setIfEmptyScalar('leitura_fluxo', matchAllowedScalar(aiF.leitura_fluxo, LEITURA_FLUXO_OPTIONS));

  setIfEmptyList('ponto_interesse', filterAllowedList(aiF.ponto_interesse, POI_OPTIONS));
  setIfEmptyList('stop_atras_de', filterAllowedList(aiF.stop_atras_de, STOP_ATRAS_OPTIONS));
  setIfEmptyList('alvo_em', filterAllowedList(aiF.alvo_em, ALVO_EM_OPTIONS));
  setIfEmptyList('motivador_entrada', filterAllowedList(aiF.motivador_entrada, MOTIVADOR_ENTRADA_OPTIONS));
  setIfEmptyList('saida_por', filterAllowedList(aiF.saida_por, SAIDA_POR_OPTIONS));
  setIfEmptyList(
    'alinhamento_interno',
    filterAllowedList(aiF.alinhamento_interno, ALINHAMENTO_INTERNO_OPTIONS, {
      'fluxo agressor': 'Saldo Agressão',
      'saldo de agressao': 'Saldo Agressão',
      agressao: 'Saldo Agressão',
    })
  );
  setIfEmptyList(
    'alinhamento_externo',
    filterAllowedList(aiF.alinhamento_externo, ALINHAMENTO_EXTERNO_OPTIONS, {
      petroleo: 'Commodities',
      minerio: 'Commodities',
      ouro: 'Commodities',
    })
  );

  // Boolean fields (keep existing if already filled; prefer OCR hadPartial for parcial)
  if (out.parcial == null) {
    if (typeof hadPartial === 'boolean') out.parcial = hadPartial;
    else if (typeof aiF.parcial === 'boolean') out.parcial = aiF.parcial;
  }
  for (const bk of ['defesa_book', 'absorcao_clara', 'alvo', 'respeitou_horarios', 'boa_operacao'] as const) {
    if (out[bk] == null && typeof aiF[bk] === 'boolean') {
      out[bk] = aiF[bk];
    }
  }

  // Standardized 1-word emotional state
  const aiPalavra =
    normalizeEmocionalPalavra(aiF.emocional_palavra) ??
    normalizeEmocionalPalavra(analysis?.emocional_palavra) ??
    normalizeEmocionalPalavra(analysis?.sentimento_detectado?.[0]);
  if (!out.emocional_palavra && aiPalavra) {
    out.emocional_palavra = aiPalavra;
  }
  if (!out.emocional) {
    out.emocional =
      mapEmocionalPalavraToState(out.emocional_palavra) ??
      analysis?.emocional ??
      aiF.emocional ??
      null;
  }
  if ((!out.sentimentos || out.sentimentos.length === 0) && analysis?.sentimento_detectado?.length) {
    out.sentimentos = [...analysis.sentimento_detectado];
  }

  // Remove deprecated Caixote field if left empty
  if (out.tipo_mercado === 'Caixote') {
    out.tipo_mercado = null;
  }

  // Track provenance without overwriting manual review
  if (out.ficha_origem !== 'REVISADA') {
    out.ficha_origem = 'AUTO_IA';
  }

  return out;
}

/**
 * Dual-bank A/B pre-roll scheduler (guarantees >= 20s pre-entry video with zero gaps
 * and immediately discards the unused bank on trade entry so active-trade CPU stays 1x).
 */
export function shouldStartStandbyB(
  bankAAgeMs: number | null,
  hasBankB: boolean,
  targetMs = PRE_ROLL_TARGET_MS
): boolean {
  if (hasBankB || bankAAgeMs == null) return false;
  return bankAAgeMs >= targetMs;
}

export function shouldRotatePreRoll(
  bankAAgeMs: number | null,
  bankBAgeMs: number | null,
  targetMs = PRE_ROLL_TARGET_MS
): boolean {
  if (bankAAgeMs == null || bankBAgeMs == null) return false;
  return bankBAgeMs >= targetMs && bankAAgeMs >= targetMs * 2;
}

export function pickPreRollBank(
  bankAAgeMs: number | null,
  bankBAgeMs: number | null,
  targetMs = PRE_ROLL_TARGET_MS
): 'A' | 'B' | null {
  if (bankAAgeMs == null && bankBAgeMs == null) return null;
  if (bankAAgeMs != null && bankBAgeMs == null) return 'A';
  if (bankAAgeMs == null && bankBAgeMs != null) return 'B';
  // Both exist: pick whichever already satisfies >= targetMs with the shortest excess,
  // or the older one if neither has reached targetMs yet.
  const aOk = (bankAAgeMs as number) >= targetMs;
  const bOk = (bankBAgeMs as number) >= targetMs;
  if (aOk && bOk) {
    return (bankBAgeMs as number) <= (bankAAgeMs as number) ? 'B' : 'A';
  }
  if (aOk) return 'A';
  if (bOk) return 'B';
  return (bankAAgeMs as number) >= (bankBAgeMs as number) ? 'A' : 'B';
}

/**
 * Background AI Ficha Auto-Fill dispatch gate.
 * Strictly 1 job at a time and NEVER runs while a trade is open or recording tail is active.
 */
export function canDispatchBackgroundAi(params: {
  enabled: boolean;
  inPosition: boolean;
  hasPendingPostTrade: boolean;
  inFlight: boolean;
  queueLength: number;
}): boolean {
  if (!params.enabled) return false;
  if (params.inPosition) return false;
  if (params.hasPendingPostTrade) return false;
  if (params.inFlight) return false;
  return params.queueLength > 0;
}

const DANGLING_PT_END_RE =
  /\s+(?:e|ou|mas|de|do|da|dos|das|no|na|nos|nas|em|com|para|por|a|o|os|as|que|se|est[aá]|um|uma)$/i;

const LEGACY_VERBOSE_POST_TRADE_RE =
  /^como\s+voc[eê]\s+est[aá]\s+se\s+sentindo\b|ap[oó]s\s+(?:fechar|encerrar)\b|gatilho\s+fisiol[oó]gico|querendo\s+girar\s+demais/i;

/**
 * Keeps in-trade voice prompts ultra-short and direct so they never distract the trader,
 * even when an existing operational saved in Firestore still contains legacy long questions.
 */
export function shortenLiveQuestion(question: string | null | undefined, maxWords = 6): string {
  const clean = String(question ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const isQuestion = clean.endsWith('?');
  const words = clean.split(' ');
  if (words.length <= maxWords) return clean;

  // Prefer the first natural clause before "e" / "ou" / "," / ";" when it fits cleanly
  const firstClause = clean
    .replace(/\?+$/, '')
    .split(/\s+(?:e|ou|mas)\s+|[,;:]\s+|\s+[–—-]\s+/i)[0]
    ?.trim();
  if (firstClause) {
    const clauseWords = firstClause.split(/\s+/).filter(Boolean);
    if (clauseWords.length >= 2 && clauseWords.length <= maxWords) {
      const cleanedClause = firstClause.replace(/[,;:\-–]+$/, '').trim();
      return isQuestion && !cleanedClause.endsWith('?') ? `${cleanedClause}?` : cleanedClause;
    }
  }

  let trimmed = words.slice(0, maxWords).join(' ').replace(/[,;:\-–?]+$/, '').trim();
  while (DANGLING_PT_END_RE.test(trimmed) && trimmed.split(' ').length > 2) {
    trimmed = trimmed.replace(DANGLING_PT_END_RE, '').trim();
  }
  return isQuestion && !trimmed.endsWith('?') ? `${trimmed}?` : trimmed;
}

/**
 * Normalizes post-trade prompts so legacy verbose questions saved in Firestore
 * automatically speak the short, direct plan + emotional question.
 */
export function normalizeShortPostTradePrompt(raw: string | null | undefined): string {
  const clean = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return SHORT_POST_TRADE_PROMPT;
  const wordCount = clean.split(' ').length;
  if (LEGACY_VERBOSE_POST_TRADE_RE.test(clean) || wordCount > 8) {
    return SHORT_POST_TRADE_PROMPT;
  }
  return clean;
}

export function formatShortEntrySpeech(params: {
  lado: TradeSide | null | undefined;
  contratos: number | null | undefined;
  ativoBase: string | null | undefined;
  pergunta?: string | null;
  ritmo?: RitmoVoz | null;
}): string | null {
  if (params.ritmo === 'mudo') return null;
  const sideLabel = params.lado === 'COMPRA' ? 'Compra' : params.lado === 'VENDA' ? 'Venda' : 'Entrada';
  const qty = params.contratos && params.contratos > 0 ? params.contratos : 1;
  const ticker = params.ativoBase ? ` ${params.ativoBase}` : '';
  const q = shortenLiveQuestion(params.pergunta, 6);
  return q ? `${sideLabel} ${qty}${ticker}. ${q}` : `${sideLabel} ${qty}${ticker}.`;
}

