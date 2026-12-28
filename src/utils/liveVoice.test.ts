import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCoalescedLotSpeech,
  formatSpokenPtBr,
  isLikelyTtsEcho,
  parseLotAdditionEvent,
  type TtsPlaybackState,
} from './liveVoice.ts';

describe('liveVoice', () => {
  it('converts futures OCR alerts into natural Portuguese speech', () => {
    assert.equal(
      formatSpokenPtBr('Entrada detectada (OCR Local): COMPRA 1 WDO @ 5036'),
      'Entrada detectada: COMPRA 1 minidólar no 5036'
    );
    assert.equal(
      formatSpokenPtBr('Entrada detectada (OCR Local): COMPRA 1 WDO @ 5161.5'),
      'Entrada detectada: COMPRA 1 minidólar no 5161 vírgula 5'
    );
    assert.equal(
      formatSpokenPtBr('Adição de lote detectada: 1 → 2 (giro total: 2 ctrs).'),
      'Adição de lote detectada: 1 para 2 (giro total: 2 contratos).'
    );
    assert.equal(
      formatSpokenPtBr('Ganho de +2.5 pts | Resultado R$ 40,91'),
      'Ganho de +2.5 pontos. Resultado 40 reais e 91 centavos'
    );
    assert.equal(
      formatSpokenPtBr('Saída WIN @ 128500 | R$ -10,00 | 1 ctr'),
      'Saída mini-índice no 128500. menos 10 reais. 1 contrato'
    );
  });

  it('filters out microphone echo of IA announcements while keeping genuine trader speech', () => {
    const t0 = 1_700_000_000_000;
    const activeLotTts: TtsPlaybackState = {
      isSpeaking: false,
      lastSpokenText: 'Adição de lote detectada: 2 para 3 (giro total: 3 contratos).',
      lastSpokenStartMs: t0,
      lastSpokenEndMs: t0 + 2200,
      estimatedEndMs: t0 + 2200,
    };

    // Exact mic echo captured in Video_Project_13 ("edição de lote adição de lote")
    assert.equal(isLikelyTtsEcho('edição de lote adição de lote', activeLotTts, t0 + 3500), true);
    assert.equal(isLikelyTtsEcho('adição de lote detectada', activeLotTts, t0 + 2600), true);

    // Genuine unrelated trader comments MUST pass through even during/right after TTS
    assert.equal(isLikelyTtsEcho('abaixo da mínima', activeLotTts, t0 + 2400), false);
    assert.equal(isLikelyTtsEcho('vou zerar agora', activeLotTts, t0 + 2400), false);

    // After the echo window expires (> 3.4s post-speech), even similar words spoken by trader pass through
    assert.equal(isLikelyTtsEcho('adição de lote planejada', activeLotTts, t0 + 7000), false);
  });

  it('parses and builds coalesced lot-addition announcements cleanly', () => {
    const p1 = parseLotAdditionEvent('Adição de lote detectada: 1 → 2 (giro total: 2 ctrs).');
    assert.deepEqual(p1, { from: 1, to: 2, total: 2 });
    const p2 = parseLotAdditionEvent('Adição de lote, total 3 contratos.');
    assert.deepEqual(p2, { from: 2, to: 3, total: 3 });
    const p3 = parseLotAdditionEvent('Total 4 contratos.');
    assert.deepEqual(p3, { from: 3, to: 4, total: 4 });
    assert.equal(parseLotAdditionEvent('Qual o ponto exato de invalidação?'), null);

    assert.equal(buildCoalescedLotSpeech(1, 3, 3), 'Total 3 contratos.');
    assert.equal(buildCoalescedLotSpeech(1, 1, 1), 'Total 1 contrato.');
  });

  it('allows genuine post-trade emotional replies right after IA prompt while blocking verbatim TTS echo', () => {
    const t0 = 1_700_000_000_000;
    const postPromptTts: TtsPlaybackState = {
      isSpeaking: false,
      lastSpokenText: 'Seguiu o plano e como ficou emocionalmente?',
      lastSpokenStartMs: t0,
      lastSpokenEndMs: t0 + 2100,
      estimatedEndMs: t0 + 2100,
    };

    // Trader replies 500ms after TTS finishes — shares roots ("segui/seguiu", "plano/plano")
    assert.equal(
      isLikelyTtsEcho('Segui o plano, fiquei tranquilo', postPromptTts, t0 + 2600, {
        allowPostTradeAnswer: true,
      }),
      false
    );
    assert.equal(
      isLikelyTtsEcho('Fiquei tranquilo', postPromptTts, t0 + 2600, {
        allowPostTradeAnswer: true,
      }),
      false
    );

    // Legacy prompt echo case from Video_Project_21 ("Ficou tranquilo ou acelerado..." -> trader says "Fiquei tranquilo")
    const legacyTts: TtsPlaybackState = {
      isSpeaking: false,
      lastSpokenText: 'Ficou tranquilo ou acelerado querendo girar demais?',
      lastSpokenStartMs: t0,
      lastSpokenEndMs: t0 + 2400,
      estimatedEndMs: t0 + 2400,
    };
    assert.equal(
      isLikelyTtsEcho('Fiquei tranquilo', legacyTts, t0 + 2900, {
        allowPostTradeAnswer: true,
      }),
      false
    );

    // Verbatim mic echo of the question itself MUST still be rejected
    assert.equal(
      isLikelyTtsEcho('Seguiu o plano e como ficou emocionalmente', postPromptTts, t0 + 2600, {
        allowPostTradeAnswer: true,
      }),
      true
    );
  });
});
