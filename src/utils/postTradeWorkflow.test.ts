import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  canDispatchBackgroundAi,
  classifyPostTradeAnswer,
  formatShortEntrySpeech,
  mergeAiIntoFicha,
  normalizeShortPostTradePrompt,
  pickPreRollBank,
  POST_ANSWER_TAIL_MS,
  PRE_ROLL_TARGET_MS,
  SHORT_POST_TRADE_PROMPT,
  shortenLiveQuestion,
  shouldRotatePreRoll,
  shouldStartStandbyB,
} from './postTradeWorkflow.ts';

describe('postTradeWorkflow', () => {
  it('enforces exact 20s pre-roll and 10s post-answer timing constants', () => {
    assert.equal(PRE_ROLL_TARGET_MS, 20_000);
    assert.equal(POST_ANSWER_TAIL_MS, 10_000);
  });

  it('classifies spoken post-trade replies into 1-word emotional state + plan adherence (0 tokens)', () => {
    const r1 = classifyPostTradeAnswer('Segui sim, bem tranquilo');
    assert.equal(r1.emocional_palavra, 'Tranquilo');
    assert.equal(r1.emocional, 'BOM');
    assert.equal(r1.boa_operacao, true);

    const r2 = classifyPostTradeAnswer('Fui fora do plano, entrei ansioso demais');
    assert.equal(r2.emocional_palavra, 'Ansioso');
    assert.equal(r2.emocional, 'NEUTRO');
    assert.equal(r2.boa_operacao, false);

    const r3 = classifyPostTradeAnswer('Fiquei com medo e zerei antes');
    assert.equal(r3.emocional_palavra, 'Medo');
    assert.equal(r3.emocional, 'RUIM');
    assert.deepEqual(r3.sentimentos, ['Medo']);

    const r4 = classifyPostTradeAnswer('Dentro do plano, confiante na leitura');
    assert.equal(r4.emocional_palavra, 'Confiante');
    assert.equal(r4.emocional, 'BOM');
    assert.equal(r4.boa_operacao, true);
  });

  it('merges AI replay analysis into FichaTecnica while preserving OCR/trader values and cleaning legacy options', () => {
    const merged = mergeAiIntoFicha(
      {
        mep: 5.5,
        men: -1.5,
        parcial: true,
        emocional_palavra: 'Tranquilo',
        boa_operacao: true,
      },
      {
        emocional: 'NEUTRO',
        emocional_palavra: 'Ansioso',
        ficha_tecnica: {
          tipo_mercado: 'Tendência',
          saldo_agressao: 'Negativo',
          ponto_interesse: ['VWAP', 'INVALIDO'],
          motivador_entrada: ['Absorção no VAP', 'Virada do Saldo Agressor'],
          stop_atras_de: ['Lotões'],
          alvo_em: ['Parcial + Alvo técnico'],
          alinhamento_interno: ['DI1FUT', 'Dolar Cheio', 'Fluxo Agressor'],
          alinhamento_externo: ['DXY', 'CME (6L1!)', 'Commodities'],
          como_saiu: 'No alvo',
          nota_execucao: 'A',
          parcial: false,
          boa_operacao: false,
        },
      },
      true
    );

    // Preserves OCR & trader answers
    assert.equal(merged.mep, 5.5);
    assert.equal(merged.men, -1.5);
    assert.equal(merged.parcial, true);
    assert.equal(merged.emocional_palavra, 'Tranquilo');
    assert.equal(merged.boa_operacao, true);

    // Fills cleaned AI fields (removes Dolar Cheio & CME, remaps Fluxo Agressor -> Saldo Agressão)
    assert.equal(merged.tipo_mercado, 'Tendência');
    assert.deepEqual(merged.alinhamento_interno, ['DI1FUT', 'Saldo Agressão']);
    assert.deepEqual(merged.alinhamento_externo, ['DXY', 'Commodities']);
    assert.deepEqual(merged.ponto_interesse, ['VWAP']);
    assert.deepEqual(merged.motivador_entrada, ['Absorção no VAP', 'Virada do Saldo Agressor']);
    assert.deepEqual(merged.alvo_em, ['Parcial + Alvo técnico']);
    assert.equal(merged.como_saiu, 'No alvo');
    assert.equal(merged.nota_execucao, 'A');
    assert.equal(merged.ficha_origem, 'AUTO_IA');
  });

  it('schedules staggered A/B 20s pre-roll banks so trade entry always gets >= 20s pre-roll', () => {
    assert.equal(shouldStartStandbyB(15_000, false), false);
    assert.equal(shouldStartStandbyB(20_000, false), true);
    assert.equal(shouldStartStandbyB(22_000, true), false);

    assert.equal(shouldRotatePreRoll(35_000, 15_000), false);
    assert.equal(shouldRotatePreRoll(40_000, 20_000), true);

    // At t=25s: A=25s, B=5s -> picks A (>=20s)
    assert.equal(pickPreRollBank(25_000, 5_000), 'A');
    // At t=41s: A=41s, B=21s -> both >=20s, picks B (closer to 20s, less excess)
    assert.equal(pickPreRollBank(41_000, 21_000), 'B');
    // Early session t=8s: only A exists -> picks A
    assert.equal(pickPreRollBank(8_000, null), 'A');
  });

  it('strictly blocks background AI auto-fill while in position or waiting post-trade tail', () => {
    assert.equal(
      canDispatchBackgroundAi({
        enabled: true,
        inPosition: true,
        hasPendingPostTrade: false,
        inFlight: false,
        queueLength: 1,
      }),
      false
    );
    assert.equal(
      canDispatchBackgroundAi({
        enabled: true,
        inPosition: false,
        hasPendingPostTrade: true,
        inFlight: false,
        queueLength: 1,
      }),
      false
    );
    assert.equal(
      canDispatchBackgroundAi({
        enabled: true,
        inPosition: false,
        hasPendingPostTrade: false,
        inFlight: true,
        queueLength: 2,
      }),
      false
    );
    assert.equal(
      canDispatchBackgroundAi({
        enabled: true,
        inPosition: false,
        hasPendingPostTrade: false,
        inFlight: false,
        queueLength: 1,
      }),
      true
    );
  });

  it('formats short direct in-trade entry speech, shortens legacy Firestore questions, and respects mute rhythm', () => {
    assert.equal(
      formatShortEntrySpeech({
        lado: 'VENDA',
        contratos: 2,
        ativoBase: 'WDO',
        pergunta: 'Motivo e stop?',
        ritmo: 'cirurgico',
      }),
      'Venda 2 WDO. Motivo e stop?'
    );
    assert.equal(
      formatShortEntrySpeech({
        lado: 'VENDA',
        contratos: 1,
        ativoBase: 'WDO',
        pergunta: 'CME bateu 250 contratos e stop está atrás do caixote?',
        ritmo: 'ativo',
      }),
      'Venda 1 WDO. CME bateu 250 contratos?'
    );
    assert.equal(
      shortenLiveQuestion('Fluxo comprador entrou forte atrás do lote grande no cheio?', 6),
      'Fluxo comprador entrou forte atrás?'
    );
    assert.equal(
      formatShortEntrySpeech({
        lado: 'COMPRA',
        contratos: 1,
        ativoBase: 'WDO',
        pergunta: 'Alvo e stop?',
        ritmo: 'mudo',
      }),
      null
    );
  });

  it('normalizes legacy verbose post-trade prompts while keeping concise custom prompts', () => {
    assert.equal(
      normalizeShortPostTradePrompt('Como você está se sentindo após fechar a abertura?'),
      SHORT_POST_TRADE_PROMPT
    );
    assert.equal(
      normalizeShortPostTradePrompt('Sentiu algum gatilho fisiológico durante o trade?'),
      SHORT_POST_TRADE_PROMPT
    );
    assert.equal(normalizeShortPostTradePrompt(''), SHORT_POST_TRADE_PROMPT);
    assert.equal(normalizeShortPostTradePrompt('Como ficou após sair?'), 'Como ficou após sair?');
  });
});
