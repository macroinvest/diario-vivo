import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyScreenSnapshot,
  buildSessionStartDisciplineMessage,
  CLOSE_DEBOUNCE_READS,
  createInitialFlatGate,
  emptyTrackedTrade,
  evaluateInitialFlatGate,
  forceCloseTrackedTrade,
  type ScreenSnapshot,
} from './liveSessionTracker.ts';
import type { Operacional, Workspace } from '../types/diario.ts';

const MOCK_WS: Partial<Workspace> = {
  id: 'ws_b3',
  currency: 'BRL',
  currency_symbol: 'R$',
  modo_custo: 'workspace',
  ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
};

const MOCK_OP: Partial<Operacional> = {
  nome: 'Pullback VWAP',
  duracao_esperada_seg: 60,
  perguntas: {
    entrada_tecnica: 'Absorção confirmada?',
    tempo_estourado: 'Passou de 60s!',
    mudanca_lado: 'Por que virou a mão?',
    pos_trade_comportamento: 'Seguiu o plano?',
    pos_trade_sentimento: 'Como ficou após sair?',
  },
};

function makeSnap(partial: Partial<ScreenSnapshot>): ScreenSnapshot {
  return {
    em_posicao: false,
    ativo: 'WDOF27',
    ativo_base: 'WDO',
    lado: null,
    contratos: null,
    preco_medio: null,
    preco_atual: null,
    pontos_abertos: null,
    resultado_aberto: null,
    observacao_ia: '',
    confianca: 'ALTA',
    ...partial,
  };
}

describe('liveSessionTracker', () => {
  it('opens a trade, tracks MEP/MEN/contracts/duration, warns on timeout, and closes after debounce', () => {
    const t0 = Date.parse('2026-12-24T10:00:00.000Z');
    let state = emptyTrackedTrade();

    // 1. Flat read
    let res = applyScreenSnapshot(state, makeSnap({ em_posicao: false }), {
      nowMs: t0,
      nowIso: '2026-12-24T10:00:00',
      workspace: MOCK_WS,
      mode: 'GESTAO',
      activeOpKey: 'PULLBACK',
      activeOperacional: MOCK_OP,
    });
    assert.equal(res.opened, false);
    assert.equal(res.closedDraft, null);
    state = res.nextState;

    // 2. Entry detected: LONG 2 WDO @ 5694.0, -1.5 pts initial adverse excursion
    res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'COMPRA',
        contratos: 2,
        preco_medio: 5694.0,
        preco_atual: 5692.5,
        pontos_abertos: -1.5,
        resultado_aberto: -30,
      }),
      {
        nowMs: t0 + 5_000,
        nowIso: '2026-12-24T10:00:05',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        activeOperacional: MOCK_OP,
      }
    );
    assert.equal(res.opened, true);
    assert.equal(res.nextState.inPosition, true);
    assert.equal(res.nextState.mep, 0);
    assert.equal(res.nextState.men, -1.5);
    assert.equal(res.nextState.currentContratos, 2);
    state = res.nextState;

    // 3. Peak favorable +5.0 pts and contract addition 2 -> 3
    res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'COMPRA',
        contratos: 3,
        preco_medio: 5694.0,
        preco_atual: 5699.0,
        pontos_abertos: 5.0,
        resultado_aberto: 150,
      }),
      {
        nowMs: t0 + 35_000,
        nowIso: '2026-12-24T10:00:35',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        activeOperacional: MOCK_OP,
      }
    );
    state = res.nextState;
    assert.equal(state.mep, 5);
    assert.equal(state.men, -1.5);
    assert.equal(state.maxContratos, 3);
    assert.equal(state.adicaoDetected, true);
    assert.equal(state.timeExceededNotified, false);

    // 4. Retrace to +3.0 pts after 70s (timeout > 60s)
    res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'COMPRA',
        contratos: 3,
        preco_medio: 5694.0,
        preco_atual: 5697.0,
        pontos_abertos: 3.0,
        resultado_aberto: 90,
      }),
      {
        nowMs: t0 + 75_000,
        nowIso: '2026-12-24T10:01:15',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        activeOperacional: MOCK_OP,
      }
    );
    state = res.nextState;
    assert.equal(state.mep, 5); // retains peak!
    assert.equal(state.men, -1.5); // retains trough!
    assert.equal(state.timeExceededNotified, true);
    assert.ok(res.events.some((e) => e.text.includes('Passou de 60s')));

    // 5. First flat read -> debounced (not closed yet)
    res = applyScreenSnapshot(state, makeSnap({ em_posicao: false }), {
      nowMs: t0 + 80_000,
      nowIso: '2026-12-24T10:01:20',
      workspace: MOCK_WS,
      mode: 'GESTAO',
      activeOpKey: 'PULLBACK',
      activeOperacional: MOCK_OP,
    });
    assert.equal(CLOSE_DEBOUNCE_READS, 2);
    assert.equal(res.closedDraft, null);
    assert.equal(res.nextState.inPosition, true);
    state = res.nextState;

    // 6. Second flat read -> confirmed close & final draft populated with cost rule
    res = applyScreenSnapshot(state, makeSnap({ em_posicao: false }), {
      nowMs: t0 + 83_000,
      nowIso: '2026-12-24T10:01:23',
      workspace: MOCK_WS,
      mode: 'GESTAO',
      activeOpKey: 'PULLBACK',
      activeOperacional: MOCK_OP,
    });
    assert.ok(res.closedDraft);
    assert.equal(res.nextState.inPosition, false);
    assert.equal(res.closedDraft.origem, 'COCKPIT_IA');
    assert.equal(res.closedDraft.corretora?.qtd, 3);
    assert.equal(res.closedDraft.corretora?.res_pontos, 3);
    assert.equal(res.closedDraft.corretora?.res_bruto, 90);
    assert.equal(res.closedDraft.corretora?.custos, 7.5); // 3 * 2.50
    assert.equal(res.closedDraft.corretora?.res_liquido, 82.5);
    assert.equal(res.closedDraft.ficha?.mep, 5);
    assert.equal(res.closedDraft.ficha?.men, -1.5);
    assert.equal(res.closedDraft.ficha?.mep_men_origem, 'OCR_TEMPO_REAL');
  });

  it('computes gross financial result from valor_ponto when broker R$ is missing and supports force close', () => {
    const t0 = Date.parse('2026-12-24T11:00:00.000Z');
    let state = emptyTrackedTrade();
    const res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'VENDA',
        contratos: 2,
        preco_medio: 5700,
        preco_atual: 5696,
        pontos_abertos: 4,
        resultado_aberto: null,
      }),
      {
        nowMs: t0,
        nowIso: '2026-12-24T11:00:00',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'GIRO',
      }
    );
    state = res.nextState;

    const draft = forceCloseTrackedTrade(state, {
      nowMs: t0 + 20_000,
      nowIso: '2026-12-24T11:00:20',
      workspace: MOCK_WS,
      mode: 'GESTAO',
      activeOpKey: 'GIRO',
    });
    assert.ok(draft);
    assert.equal(draft.corretora?.res_bruto, 80); // 4 pts * R$10 * 2 cts
    assert.equal(draft.corretora?.custos, 5); // 2 * R$2.50
    assert.equal(draft.corretora?.res_liquido, 75);
    assert.equal(draft.ficha?.mep, 4);
    assert.equal(draft.ficha?.men, 0);
  });

  it('derives open points, MEP, and MEN from Res. Aberto (R$) when pontos_abertos is not shown', () => {
    const t0 = Date.parse('2026-12-24T12:00:00.000Z');
    let state = emptyTrackedTrade();

    // Open showing only Res. Aberto = -R$40 (2 cts WDO @ R$10/pt -> -2.0 pts)
    let res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'COMPRA',
        contratos: 2,
        preco_medio: null,
        preco_atual: null,
        pontos_abertos: null,
        resultado_aberto: -40,
      }),
      {
        nowMs: t0,
        nowIso: '2026-12-24T12:00:00',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
      }
    );
    state = res.nextState;
    assert.equal(state.lastPontos, -2);
    assert.equal(state.men, -2);
    assert.equal(state.mep, 0);

    // Move to Res. Aberto = +R$70 (2 cts WDO @ R$10/pt -> +3.5 pts)
    res = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        lado: 'COMPRA',
        contratos: 2,
        preco_medio: null,
        preco_atual: null,
        pontos_abertos: null,
        resultado_aberto: 70,
      }),
      {
        nowMs: t0 + 15_000,
        nowIso: '2026-12-24T12:00:15',
        workspace: MOCK_WS,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
      }
    );
    state = res.nextState;
    assert.equal(state.lastPontos, 3.5);
    assert.equal(state.mep, 3.5);
    assert.equal(state.men, -2);
    assert.equal(state.lastResultadoAberto, 70);
  });

  it('tracks qtdTotalGirada across partials/re-additions, freezes entry price, and resolves Δ Res. do Dia', () => {
    const t0 = Date.parse('2026-12-24T13:00:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };
    const steps: Array<{ q: number; dt: number; medio: number }> = [
      { q: 1, dt: 0, medio: 5700.0 },
      { q: 2, dt: 2000, medio: 5700.5 },
      { q: 3, dt: 4000, medio: 5701.0 },
      { q: 2, dt: 8000, medio: 5698.0 }, // partial! Profit moves Médio away from entry
      { q: 1, dt: 10000, medio: 5696.0 },
      { q: 2, dt: 12000, medio: 5697.0 }, // re-add +1 (total 4)
      { q: 1, dt: 14000, medio: 5695.0 },
      { q: 2, dt: 16000, medio: 5696.0 }, // re-add +1 (total 5)
      { q: 1, dt: 18000, medio: 5694.0 },
    ];
    let state = emptyTrackedTrade();
    for (const s of steps) {
      const r = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          open_fee_sample: 4.454,
          res_dia_antes: 0,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-12-24T13:00:00',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'PULLBACK',
        }
      );
      state = r.nextState;
    }

    assert.equal(state.qtdTotalGirada, 5);
    assert.equal(state.maxContratos, 3);
    assert.equal(state.hadPartial, true);
    // Weighted average across all 5 entry legs: (3*5701 + 1*5698 + 1*5697) / 5 = 5699.6
    assert.equal(Number(state.entryPriceRaw?.toFixed(2)), 5699.6);

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 112.73,
      }),
      {
        nowMs: t0 + 22000,
        nowIso: '2026-12-24T13:00:22',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        closeDebounceNeeded: 1,
      }
    );
    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.origem, 'OCR_LOCAL');
    assert.equal(closeRes.closedDraft.corretora?.qtd, 5);
    assert.equal(closeRes.closedDraft.corretora?.qtd_total_girada, 5);
    assert.equal(closeRes.closedDraft.corretora?.preco_entrada, 5699.6);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 135);
    assert.equal(closeRes.closedDraft.corretora?.custos, 22.27);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 112.73);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 2.7);
    assert.equal(closeRes.closedDraft.corretora?.delta_res_dia, 112.73);
  });

  it('matches Profit Pro exact math (6 V, max 3, MEP +1.92, MEN -1.58, +0.83 pts) and unwraps RA=47.73 fallback', () => {
    const t0 = Date.parse('2026-12-09T09:17:07.000Z');
    const wsFixed: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'workspace',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    const timeline: Array<{ dt: number; q: number; ra: number }> = [
      { dt: 0, q: 1, ra: -2.27 },         // open 1 V (gross 0)
      { dt: 24_000, q: 2, ra: -52.05 },   // add to 2 V, near trough
      { dt: 51_000, q: 3, ra: -54.32 },   // add to 3 V, Perda Max = -47.50 (unwrapped: -47.50 + 3*2.27 = -54.32)
      { dt: 60_000, q: 2, ra: 52.95 },    // partial to 2 V, Ganho Max = +57.50 (unwrapped: 57.50 - 2*2.27 = 52.95)
      { dt: 168_000, q: 1, ra: 22.73 },   // partial to 1 V
      { dt: 192_000, q: 2, ra: 15.45 },   // re-add +1 (giro 4)
      { dt: 203_000, q: 1, ra: 32.73 },   // partial to 1 V
      { dt: 238_000, q: 2, ra: 30.45 },   // re-add +1 (giro 5)
      { dt: 261_000, q: 3, ra: 28.18 },   // re-add +1 (giro 6)
      { dt: 294_000, q: 2, ra: 40.45 },   // partial to 2 V
      { dt: 320_000, q: 1, ra: 47.73 },   // 1 V remaining, Profit RA=47.73 -> gross 50.00!
    ];

    let state = emptyTrackedTrade();
    for (const step of timeline) {
      const r = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: step.q,
          resultado_aberto: step.ra,
        }),
        {
          nowMs: t0 + step.dt,
          nowIso: '2026-12-09T09:17:07',
          workspace: wsFixed,
          mode: 'GESTAO',
          activeOpKey: 'PULLBACK',
        }
      );
      state = r.nextState;
    }

    assert.equal(state.qtdTotalGirada, 6);
    assert.equal(state.maxContratos, 3);
    assert.equal(state.maxGainRs, 57.5);
    assert.equal(state.minLossRs, -47.5);

    // Close WITHOUT Δ Res. do Dia (simulating missed rdClose): must unwrap 47.73 -> 50.00!
    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: null,
      }),
      {
        nowMs: t0 + 337_000,
        nowIso: '2026-12-09T09:22:44',
        workspace: wsFixed,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 6);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 50);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 0.83); // 50 / (6 * 10)
    assert.equal(closeRes.closedDraft.corretora?.custos, 15); // 6 * 2.50
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 35); // NOT 35.23!
    assert.equal(closeRes.closedDraft.ficha?.mep, 1.92); // 57.50 / (3 * 10)
    assert.equal(closeRes.closedDraft.ficha?.men, -1.58); // -47.50 / (3 * 10)
  });

  it('retains res_dia_depois read on an early close-debounce frame even if the final frame misses it', () => {
    const t0 = Date.parse('2026-12-25T10:00:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let state = emptyTrackedTrade();
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'COMPRA',
        contratos: 1,
        resultado_aberto: 47.73,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      {
        nowMs: t0,
        nowIso: '2026-12-25T10:00:00',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
      }
    ).nextState;

    // Debounce frame 1 succeeds reading res_dia_depois = 45.45
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 45.45,
      }),
      {
        nowMs: t0 + 10_000,
        nowIso: '2026-12-25T10:00:10',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        closeDebounceNeeded: 2,
      }
    ).nextState;

    // Debounce frame 2 misses res_dia_depois (null) — must still use 45.45!
    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: null,
      }),
      {
        nowMs: t0 + 10_450,
        nowIso: '2026-12-25T10:00:10',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        closeDebounceNeeded: 2,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.delta_res_dia, 45.45);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 50);
    assert.equal(closeRes.closedDraft.corretora?.custos, 4.55);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 45.45);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 5);
  });

  it('starts sessions assuming flat and blocks a single noisy open frame until confirmed', () => {
    let gate = createInitialFlatGate(true);

    // 1st noisy COMPRA read right on session start -> blocked
    const r1 = evaluateInitialFlatGate(gate, true, 'COMPRA');
    assert.equal(r1.allowOpen, false);
    assert.equal(r1.nextGate.awaitingInitialFlat, true);
    gate = r1.nextGate;

    // Different side resets streak -> still blocked
    const rSide = evaluateInitialFlatGate(gate, true, 'VENDA');
    assert.equal(rSide.allowOpen, false);
    assert.equal(rSide.nextGate.openStreak, 1);
    gate = rSide.nextGate;

    // 2nd consecutive VENDA read confirms real trade -> allowed
    const r2 = evaluateInitialFlatGate(gate, true, 'VENDA');
    assert.equal(r2.allowOpen, true);
    assert.equal(r2.nextGate.awaitingInitialFlat, false);

    // Alternatively, seeing a single flat frame immediately disarms the gate
    const flatGate = createInitialFlatGate(true);
    const rFlat = evaluateInitialFlatGate(flatGate, false, null);
    assert.equal(rFlat.allowOpen, false);
    assert.equal(rFlat.nextGate.awaitingInitialFlat, false);
    const rAfterFlat = evaluateInitialFlatGate(rFlat.nextGate, true, 'COMPRA');
    assert.equal(rAfterFlat.allowOpen, true);
  });

  it('builds concise session-start discipline message without announcing operational name or zerado', () => {
    const generic = buildSessionStartDisciplineMessage('B3 Futuros', 'GESTAO');
    assert.match(generic.voiceText, /trading system/i);
    assert.match(generic.voiceText, /disciplina/i);
    assert.match(generic.voiceText, /bom dia de operações/i);
    assert.doesNotMatch(generic.voiceText, /zerad/i);
    assert.equal(generic.focusText, generic.voiceText);

    const withOp = buildSessionStartDisciplineMessage(
      'B3 Futuros',
      'TREINO',
      'Operacional de Giro',
      'Alvo curto e stop definidos?'
    );
    assert.equal(withOp.voiceText, generic.voiceText);
    assert.doesNotMatch(withOp.voiceText, /Operacional de Giro/i);
    assert.doesNotMatch(withOp.focusText, /Operacional de Giro/i);
  });

  it('matches Profit Pro MEP/MEN across partial exits using frozen entryPriceRaw (CONTRA_TENDENCIA 4V case)', () => {
    const t0 = Date.parse('2026-12-26T10:56:02.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    const steps: Array<{ dt: number; q: number; medio: number; price: number; ra: number }> = [
      { dt: 0, q: 1, medio: 5025.5, price: 5025.5, ra: -2.27 },
      { dt: 1_000, q: 2, medio: 5025.75, price: 5026.0, ra: -9.55 },
      { dt: 6_000, q: 3, medio: 5026.0, price: 5026.5, ra: -21.82 },
      { dt: 20_000, q: 4, medio: 5026.25, price: 5027.0, ra: -39.09 },
      // Drawdown hits 5028.00 (-1.75 pts vs 5026.25 = -R$70)
      { dt: 40_000, q: 4, medio: 5026.25, price: 5028.0, ra: -79.09 },
      // Partial #1 closes 1V @ 5027.50 -> 3V left
      { dt: 46_000, q: 3, medio: 5025.83, price: 5027.5, ra: -56.82 },
      // Partial #2 closes 1V @ 5025.00 -> 2V left
      { dt: 140_000, q: 2, medio: 5025.5, price: 5025.0, ra: 20.45 },
      // Partial #3 closes 1V @ 5023.50 -> 1V left
      { dt: 174_000, q: 1, medio: 5025.0, price: 5023.5, ra: 52.73 },
      // Wild OCR digit-drop glitch (502.25) MUST be ignored
      { dt: 185_000, q: 1, medio: 5025.0, price: 502.25, ra: 52.73 },
      // Price touches 5022.50 with only 1V left: RA + partials = R$65 (+1.63),
      // but true Profit Pro MEP from avg 5026.25 is +3.75 pts!
      { dt: 195_000, q: 1, medio: 5025.0, price: 5022.5, ra: 62.73 },
    ];

    let state = emptyTrackedTrade();
    for (const s of steps) {
      state = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          resultado_aberto: s.ra,
          res_dia_antes: 40.91,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-12-26T10:56:02',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'CONTRA_TENDENCIA',
        }
      ).nextState;
    }

    assert.equal(state.entryPriceRaw, 5026.25);
    assert.equal(state.mep, 3.75); // 5026.25 - 5022.50 = +3.75 pts
    assert.equal(state.men, -1.75); // 5026.25 - 5028.00 = -1.75 pts

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 62.73,
      }),
      {
        nowMs: t0 + 218_000,
        nowIso: '2026-12-26T10:59:40',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'CONTRA_TENDENCIA',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.ficha?.mep, 3.75);
    assert.equal(closeRes.closedDraft.ficha?.men, -1.75);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 21.82);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 1);
  });

  it('matches Profit Pro MEP/MEN across partials AND re-additions (Video_Project_13 6C WDO: +1.58 / -0.92)', () => {
    const t0 = Date.parse('2026-12-26T11:46:35.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Exact 6C WDO trade from Profit Pro Relatório de Performance:
    // Buys:  1@5161.50, 1@5161.00, 1@5160.50, 1@5160.00, [partials 4->3->2], re-add 1@5161.50, 1@5161.00
    // Sells: 1@5161.00, 1@5161.50, 1@5162.50, 1@5162.50, 2@5162.00
    // Profit Pro report: Preço Compra 5160.92, Preço Venda 5161.92, MEP +1.58, MEN -0.92, Bruto R$60, Líq R$32.73
    const steps: Array<{ dt: number; q: number; medio: number; price: number; ra: number }> = [
      { dt: 0, q: 1, medio: 5161.5, price: 5161.5, ra: -2.27 },
      { dt: 28_000, q: 2, medio: 5161.25, price: 5161.0, ra: -9.55 },
      { dt: 30_000, q: 3, medio: 5161.0, price: 5160.5, ra: -21.82 },
      { dt: 46_000, q: 4, medio: 5160.75, price: 5160.0, ra: -39.09 },
      // Partial 4 -> 3 @ 5161.00 (Profit shifts boleta Médio to 5160.67)
      { dt: 70_000, q: 3, medio: 5160.67, price: 5161.0, ra: 3.18 },
      // Partial 3 -> 2 @ 5161.50 (Profit shifts boleta Médio to 5160.25)
      { dt: 73_000, q: 2, medio: 5160.25, price: 5161.5, ra: 20.45 },
      // Re-add #1: 2 -> 3 @ 5161.50 (Profit shifts boleta Médio back to 5160.67)
      { dt: 81_000, q: 3, medio: 5160.67, price: 5161.5, ra: 18.18 },
      // Re-add #2: 3 -> 4 @ 5161.00 (Profit shifts boleta Médio back to 5160.75)
      { dt: 83_000, q: 4, medio: 5160.75, price: 5161.0, ra: 0.91 },
      // Price spikes to 5162.50 with 4C open: Res. Aberto gross hits R$70 (R$60.91 net-1-side),
      // which would falsely give 70/40 = +1.75 if Res. Aberto were merged via Math.max!
      // True Profit Pro MEP = 5162.50 - 5160.9167 = +1.58, MEN = 5160.00 - 5160.9167 = -0.92.
      { dt: 91_000, q: 4, medio: 5160.75, price: 5162.5, ra: 60.91 },
      // Partials 4 -> 3 -> 2
      { dt: 92_000, q: 3, medio: 5160.17, price: 5162.5, ra: 63.18 },
      { dt: 98_000, q: 2, medio: 5159.0, price: 5162.0, ra: 55.45 },
    ];

    let state = emptyTrackedTrade();
    for (const s of steps) {
      state = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'COMPRA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          resultado_aberto: s.ra,
          res_dia_antes: 1.37,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-12-26T11:46:35',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'CONTRA_TENDENCIA',
        }
      ).nextState;
    }

    assert.equal(state.qtdTotalGirada, 6);
    assert.equal(state.maxContratos, 4);
    assert.equal(state.mep, 1.58); // 5162.50 - 5160.9167 = +1.58
    assert.equal(state.men, -0.92); // 5160.00 - 5160.9167 = -0.92

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 34.1,
      }),
      {
        nowMs: t0 + 106_000,
        nowIso: '2026-12-26T11:48:21',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'CONTRA_TENDENCIA',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 6);
    assert.equal(closeRes.closedDraft.corretora?.preco_entrada, 5160.92);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 60);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 32.73);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 1);
    assert.equal(closeRes.closedDraft.ficha?.mep, 1.58);
    assert.equal(closeRes.closedDraft.ficha?.men, -0.92);
  });

  it('matches Profit Pro exact metrics on Video_Project_14 6V WDO trade (+3.83 pts, R$202.73, MEP +9.50, MEN -6.00)', () => {
    const t0 = Date.parse('2026-12-26T12:15:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Exact 6V WDO trade from Profit Pro Relatório de Performance (Video_Project_14):
    // Sells: 3@5080.00, [partial 3->1 @ 5076], re-add 1@5074.00, [partial 2->1 @ 5077], re-add 1@5075.00, 1@5073.00
    // Avg of all 6 sells = (3*5080 + 5074 + 5075 + 5073) / 6 = 5077.00
    // Extremes seen: high 5083.00 (MEN = 5077 - 5083 = -6.00), low 5067.50 (MEP = 5077 - 5067.50 = +9.50)
    // Profit Pro report: Qtd 6V, Bruto R$230.00, Custos R$27.27, Líquido R$202.73, Pontos +3.83
    // Profit boleta Médio tracks break-even of remaining open contracts across partials:
    //  - 3V @ 5080.00 -> partial 2 @ 5076 (+80 realized) -> 1V remaining has boleta Médio = 5088.00
    //  - re-add 1V @ 5074.00 -> 2V has boleta Médio = (5088 + 5074)/2 = 5081.00
    //  - partial 1 @ 5077 (+40 on 1V from 5081 -> +4 pts) -> 1V remaining has boleta Médio = 5085.00
    //  - re-add 1V @ 5075.00 -> 2V has boleta Médio = (5085 + 5075)/2 = 5080.00
    //  - re-add 1V @ 5073.00 -> 3V has boleta Médio = (2*5080 + 5073)/3 = 5077.67
    const steps: Array<{ dt: number; q: number; medio: number; price: number; ra: number; feeSample?: number | null }> = [
      { dt: 0, q: 3, medio: 5080.0, price: 5080.0, ra: -6.82, feeSample: 0.38 }, // noisy 6x fee sample!
      { dt: 5_000, q: 3, medio: 5080.0, price: 5083.0, ra: -96.82 },            // adverse peak 5083.00
      { dt: 15_000, q: 1, medio: 5088.0, price: 5076.0, ra: 117.73 },           // partial 3 -> 1 @ 5076
      { dt: 22_000, q: 2, medio: 5081.0, price: 5074.0, ra: 135.45 },           // re-add 1 -> 2 @ 5074
      { dt: 30_000, q: 1, medio: 5085.0, price: 5077.0, ra: 77.73 },            // partial 2 -> 1 @ 5077
      { dt: 36_000, q: 2, medio: 5080.0, price: 5075.0, ra: 95.45 },            // re-add 1 -> 2 @ 5075
      { dt: 42_000, q: 3, medio: 5077.67, price: 5073.0, ra: 133.18 },          // re-add 2 -> 3 @ 5073
      { dt: 52_000, q: 2, medio: 5080.0, price: 5070.0, ra: 195.45 },           // partial 3 -> 2 @ 5073/5070
      { dt: 60_000, q: 1, medio: 5090.5, price: 5067.5, ra: 227.73 },           // favorable wick 5067.50 (+230 gross)
    ];

    let state = emptyTrackedTrade();
    for (const s of steps) {
      state = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          resultado_aberto: s.ra,
          open_fee_sample: s.feeSample ?? null,
          res_dia_antes: 0,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-12-26T12:15:00',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'CONTRA_TENDENCIA',
        }
      ).nextState;
    }

    assert.equal(state.qtdTotalGirada, 6);
    assert.equal(state.entryPriceRaw, 5077);
    assert.equal(state.mep, 9.5); // 5077.00 - 5067.50 = +9.50
    assert.equal(state.men, -6); // 5077.00 - 5083.00 = -6.00

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 202.73,
      }),
      {
        nowMs: t0 + 68_000,
        nowIso: '2026-12-26T12:16:08',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'CONTRA_TENDENCIA',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 6);
    assert.equal(closeRes.closedDraft.corretora?.preco_entrada, 5077);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 230);
    assert.equal(closeRes.closedDraft.corretora?.custos, 27.27);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 202.73);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 3.83);
    assert.equal(closeRes.closedDraft.ficha?.mep, 9.5);
    assert.equal(closeRes.closedDraft.ficha?.men, -6);
  });

  it('matches Profit Pro exact metrics on Video_Project_15 8C WDO trade (-1.81 pts, -R$181.36, MEP +6.88, MEN -6.13)', () => {
    const t0 = Date.parse('2026-10-15T09:03:25.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Exact 8C WDO trade from Profit Pro Relatório de Performance (Video_Project_15):
    // Buys:  1@5080, 1@5081, 1@5079 (3C avg 5080.00), [partial 1@5076 -> 2C Médio 5082.00],
    //        add 1@5074.5 -> 3C Médio 5079.50, add 1@5073.0 -> 4C Médio 5077.88,
    //        [partial 1@5077 -> 3C Médio 5078.17], add 1@5074.5 -> 4C Médio 5077.25,
    //        add 1@5074.0 -> 5C Médio 5076.60, add 1@5073.0 -> 6C Médio 5076.00,
    //        [partials 1@5077 -> 5C, 2@5076.5 -> 3C Médio 5075.33],
    //        fast 6x stop-out: 3@5070.50 (missed while open; last open tick was 5073.50; 1st close frame sees Bid 5070.00!)
    // Avg of all 8 buys = (5080+5081+5079+5074.5+5073+5074.5+5074+5073)/8 = 5076.125 (5076.13)
    // High = 5083.00 -> MEP = 5083.00 - 5076.125 = +6.875 -> +6.88
    // Low  = 5070.00 -> MEN = 5070.00 - 5076.125 = -6.125 -> -6.13
    const steps: Array<{ dt: number; q: number; medio: number; price: number; ra: number }> = [
      { dt: 0, q: 3, medio: 5080.0, price: 5080.5, ra: 8.18 },
      { dt: 1_500, q: 3, medio: 5080.0, price: 5083.0, ra: 83.18 },       // opening spike 5083.00!
      { dt: 6_000, q: 2, medio: 5082.0, price: 5075.5, ra: -114.55 },     // partial 3->2 @ 5076
      { dt: 46_000, q: 3, medio: 5079.5, price: 5074.5, ra: -156.82 },    // re-add 2->3 @ 5074.5
      { dt: 50_000, q: 4, medio: 5077.88, price: 5073.0, ra: -204.09 },   // re-add 3->4 @ 5073.0
      { dt: 54_000, q: 3, medio: 5078.17, price: 5077.0, ra: -41.82 },    // partial 4->3 @ 5077
      { dt: 72_000, q: 4, medio: 5077.25, price: 5074.5, ra: -119.09 },   // re-add 3->4 @ 5074.5
      { dt: 75_000, q: 5, medio: 5076.6, price: 5074.0, ra: -141.36 },    // re-add 4->5 @ 5074.0
      { dt: 100_000, q: 6, medio: 5076.0, price: 5073.0, ra: -193.64 },   // re-add 5->6 @ 5073.0 (max 6!)
      { dt: 104_000, q: 5, medio: 5075.8, price: 5077.0, ra: 48.64 },     // partial 6->5 @ 5077
      { dt: 152_000, q: 3, medio: 5075.33, price: 5073.5, ra: -61.82 },   // partials 5->3 @ 5076.5, last open frame 5073.50
    ];

    let state = emptyTrackedTrade();
    for (const s of steps) {
      state = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'COMPRA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          resultado_aberto: s.ra,
          res_dia_antes: 0,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-10-15T09:03:25',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'ABERTURA',
        }
      ).nextState;
    }

    assert.equal(state.qtdTotalGirada, 8);
    assert.equal(state.maxContratos, 6);
    assert.equal(Number(state.entryPriceRaw?.toFixed(3)), 5076.125);

    // Test A: even WITHOUT close-frame Bid/Ask, Profit boleta Médio identity recovers exact exit 5070.50!
    const closeNoBook = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: -181.36,
      }),
      {
        nowMs: t0 + 211_000,
        nowIso: '2026-10-15T09:06:56',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 1,
      }
    );
    assert.ok(closeNoBook.closedDraft);
    assert.equal(closeNoBook.closedDraft.corretora?.preco_saida, 5070.5);
    assert.equal(closeNoBook.closedDraft.ficha?.mep, 6.88); // 5083.00 - 5076.125 = +6.88
    assert.equal(closeNoBook.closedDraft.ficha?.men, -5.63); // 5070.50 - 5076.125 = -5.63

    // Test B: flat close-debounce frames (Bid/Ask spread) MUST NOT pollute MEN beyond real executed exit 5070.50
    const debounce1 = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        preco_atual: 5070.0,
        res_dia_depois: -181.36,
      }),
      {
        nowMs: t0 + 211_000,
        nowIso: '2026-10-15T09:06:56',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 2,
      }
    );
    const closeFinal = applyScreenSnapshot(
      debounce1.nextState,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        preco_atual: 5065.0,
        res_dia_depois: -181.36,
      }),
      {
        nowMs: t0 + 211_300,
        nowIso: '2026-10-15T09:06:56',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 2,
      }
    );

    assert.ok(closeFinal.closedDraft);
    assert.equal(closeFinal.closedDraft.corretora?.qtd, 8);
    assert.equal(closeFinal.closedDraft.corretora?.preco_entrada, 5076.13);
    assert.equal(closeFinal.closedDraft.corretora?.preco_saida, 5070.5);
    assert.equal(closeFinal.closedDraft.corretora?.res_bruto, -145);
    assert.equal(closeFinal.closedDraft.corretora?.custos, 36.36);
    assert.equal(closeFinal.closedDraft.corretora?.res_liquido, -181.36);
    assert.equal(closeFinal.closedDraft.corretora?.res_pontos, -1.81);
    assert.equal(closeFinal.closedDraft.ficha?.mep, 6.88);
    assert.equal(closeFinal.closedDraft.ficha?.men, -5.63);
    assert.equal(closeFinal.closedDraft.ficha?.parcial, true);
  });

  it('prevents +0.50pt Ask spread inflation on VENDA close and auto-fills ficha.parcial = false when no partial occurred', () => {
    const t0 = Date.parse('2026-10-15T09:10:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let state = emptyTrackedTrade();
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5040.0,
        preco_atual: 5041.5, // true adverse peak: -1.50 pts
        resultado_aberto: -17.27,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      {
        nowMs: t0,
        nowIso: '2026-10-15T09:10:00',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
      }
    ).nextState;

    // Close frame passes Ask = 5042.0 (+0.50 spread above 5041.5) while real exit was 5037.0 (+3.00 pts)
    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        preco_atual: 5042.0,
        res_dia_depois: 25.45, // +30 gross - 4.55 fee
      }),
      {
        nowMs: t0 + 15_000,
        nowIso: '2026-10-15T09:10:15',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'PULLBACK',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.ficha?.mep, 3);
    assert.equal(closeRes.closedDraft.ficha?.men, -1.5); // NOT -2.0!
    assert.equal(closeRes.closedDraft.ficha?.parcial, false);
  });

  it('preserves exact 5V Médio (5041.30) on fast <1s scale-in -> partial (Video_Project_17: MEP +6.30, MEN -1.70)', () => {
    const t0 = Date.parse('2026-10-14T09:00:39.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    const steps: Array<{ dt: number; q: number; medio: number; price: number; ra: number }> = [
      { dt: 0, q: 2, medio: 5042.25, price: 5043.0, ra: -19.55 },
      { dt: 500, q: 4, medio: 5041.88, price: 5041.5, ra: 5.91 },
      { dt: 1_800, q: 5, medio: 5041.3, price: 5039.0, ra: 103.64 },
      { dt: 2_600, q: 4, medio: 5042.0, price: 5038.5, ra: 130.91 },
      { dt: 4_500, q: 2, medio: 5045.0, price: 5035.0, ra: 195.45 },
    ];

    let state = emptyTrackedTrade();
    for (const s of steps) {
      state = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          resultado_aberto: s.ra,
          res_dia_antes: 0,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-10-14T09:00:39',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'GIRO',
        }
      ).nextState;
    }

    assert.equal(state.entryPriceRaw, 5041.3);
    assert.equal(state.mep, 6.3); // 5041.30 - 5035.00 = +6.30
    assert.equal(state.men, -1.7); // 5041.30 - 5043.00 = -1.70

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 177.28,
      }),
      {
        nowMs: t0 + 5_000,
        nowIso: '2026-10-14T09:00:44',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'GIRO',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 5);
    assert.equal(closeRes.closedDraft.corretora?.preco_entrada, 5041.3);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 200);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 177.28);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 4);
    assert.equal(closeRes.closedDraft.ficha?.mep, 6.3);
    assert.equal(closeRes.closedDraft.ficha?.men, -1.7);
    assert.equal(closeRes.closedDraft.ficha?.parcial, true);
  });

  it('matches Profit Pro financial MEP/MEN and exact exit price on Video_Project_20 Trade 2 (4V partial -> 1V, +4.25 / -1.25, exit 5034.00)', () => {
    const t0 = Date.parse('2026-12-27T09:00:50.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };
    const legacyOp: Partial<Operacional> = {
      nome: 'Abertura CME (6L1!)',
      perguntas: {
        entrada_tecnica: 'CME bateu 250 contratos e stop está atrás do caixote?',
        tempo_estourado: 'Tempo estourou!',
        mudanca_lado: 'Virou por fluxo?',
        pos_trade_comportamento: 'Seguiu o plano?',
        pos_trade_sentimento: 'Como você está se sentindo após fechar a abertura?',
      },
    };

    const steps: Array<{
      dt: number;
      q: number;
      medio: number;
      price: number;
      directLast?: boolean;
      ra: number;
    }> = [
      { dt: 0, q: 1, medio: 5038.5, price: 5038.5, directLast: true, ra: -2.27 },
      { dt: 1_000, q: 2, medio: 5038.75, price: 5039.0, directLast: true, ra: -9.55 },
      { dt: 2_000, q: 3, medio: 5039.0, price: 5039.5, directLast: true, ra: -21.82 },
      // 4V adverse peak: Res. Aberto lags at -39.09 (-R$30), while direct LAST catches 5040.00 (-R$50 -> MEN -1.25!)
      { dt: 3_000, q: 4, medio: 5038.75, price: 5040.0, directLast: true, ra: -39.09 },
      // 4V favorable peak: Res. Aberto lags at 150.91 (+R$160), while direct LAST catches 5034.50 (+R$170 -> MEP +4.25!)
      { dt: 4_500, q: 4, medio: 5038.75, price: 5034.5, directLast: true, ra: 150.91 },
      // Partial 4V -> 1V: Profit shifts boleta Médio to 5050.00, RA=142.73 (+R$145), LAST=5035.00 (1 tick ahead of RA!)
      { dt: 7_500, q: 1, medio: 5050.0, price: 5035.0, directLast: true, ra: 142.73 },
    ];

    let state = emptyTrackedTrade();
    let entryEvents: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      const r = applyScreenSnapshot(
        state,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          preco_atual_direto: s.directLast,
          resultado_aberto: s.ra,
          open_fee_sample: i < 5 ? 4.5455 : null,
          res_dia_antes: 35.46,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t0 + s.dt,
          nowIso: '2026-12-27T09:00:50',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'ABERTURA',
          activeOperacional: legacyOp,
        }
      );
      if (i === 0) entryEvents = r.events.map((e) => e.text);
      state = r.nextState;
    }

    // Legacy long entry question is automatically shortened
    assert.ok(entryEvents.includes('CME bateu 250 contratos?'));

    // Close: Δ Res.Dia = 177.28 - 35.46 = +141.82 (Bruto R$160, 4V, +4.00 pts)
    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 177.28,
      }),
      {
        nowMs: t0 + 9_000,
        nowIso: '2026-12-27T09:00:59',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        activeOperacional: legacyOp,
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 4);
    assert.equal(closeRes.closedDraft.corretora?.preco_entrada, 5038.75);
    assert.equal(closeRes.closedDraft.corretora?.preco_saida, 5034); // EXACT 5034.00 (NOT phantom 5033.50!)
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 160);
    assert.equal(closeRes.closedDraft.corretora?.res_liquido, 141.82);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 4);
    assert.equal(closeRes.closedDraft.ficha?.mep, 4.75); // 5038.75 - 5034.00 = +4.75 pts
    assert.equal(closeRes.closedDraft.ficha?.men, -1.25); // 5038.75 - 5040.00 = -1.25 pts
    assert.equal(closeRes.closedDraft.ficha?.parcial, true);
    // Legacy verbose post-trade prompt is normalized automatically
    assert.ok(
      closeRes.events.some((e) => e.text === 'Seguiu o plano e como ficou emocionalmente?')
    );
  });

  it('matches Profit Pro exact metrics on Video_Project_21 Trade 1 (8V -> R$410, +5.13 pts, MEP +10.56, MEN -0.44) & Trade 2 (3V -> R$85, +2.83 pts, MEP +4.33, MEN -1.67)', () => {
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Trade 1: 8V WDO, AvgEntry 5045.56, high 5046.00 (MEN -0.44), partials 8->2->1, final exit 5035.00 (MEP +10.56!)
    // Last open frame lags at 5037.50 (RA 382.73 -> gross ~385); Δ Res.Dia = 373.64 -> exact R$410 gross -> exit 5035.00!
    const t1 = Date.parse('2026-12-27T09:00:38.000Z');
    let s1 = emptyTrackedTrade();
    const steps1 = [
      { dt: 0, q: 8, medio: 5045.5625, price: 5046.0, ra: -53.18 },
      { dt: 2_000, q: 2, medio: 5058.5, price: 5041.0, ra: 345.45 },
      { dt: 4_500, q: 1, medio: 5076.0, price: 5037.5, ra: 382.73 },
    ];
    for (const s of steps1) {
      s1 = applyScreenSnapshot(
        s1,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          preco_atual_direto: true,
          resultado_aberto: s.ra,
          res_dia_antes: 0,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t1 + s.dt,
          nowIso: '2026-12-27T09:00:38',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'ABERTURA',
        }
      ).nextState;
    }
    const close1 = applyScreenSnapshot(
      s1,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 373.64,
      }),
      {
        nowMs: t1 + 6_000,
        nowIso: '2026-12-27T09:00:44',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 1,
      }
    );
    assert.ok(close1.closedDraft);
    assert.equal(close1.closedDraft.corretora?.qtd, 8);
    assert.equal(close1.closedDraft.corretora?.res_bruto, 410);
    assert.equal(close1.closedDraft.corretora?.res_liquido, 373.64);
    assert.equal(close1.closedDraft.corretora?.res_pontos, 5.13);
    assert.equal(close1.closedDraft.corretora?.preco_saida, 5035);
    assert.equal(close1.closedDraft.ficha?.mep, 10.56);
    assert.equal(close1.closedDraft.ficha?.men, -0.44);

    // Trade 2: 3V WDO, AvgEntry 5038.3333, high 5040.00 (MEN -1.67), low 5034.00 (MEP +4.33), Bruto R$85, Líq R$71.37
    const t2 = Date.parse('2026-12-27T09:00:52.000Z');
    let s2 = emptyTrackedTrade();
    const steps2 = [
      { dt: 0, q: 3, medio: 5038.3333, price: 5040.0, ra: -56.82 },
      { dt: 8_000, q: 3, medio: 5038.3333, price: 5034.0, ra: 123.18 },
      { dt: 14_000, q: 1, medio: 5044.0, price: 5035.5, ra: 82.73 },
    ];
    for (const s of steps2) {
      s2 = applyScreenSnapshot(
        s2,
        makeSnap({
          em_posicao: true,
          source: 'OCR_LOCAL',
          lado: 'VENDA',
          contratos: s.q,
          preco_medio: s.medio,
          preco_atual: s.price,
          preco_atual_direto: true,
          resultado_aberto: s.ra,
          res_dia_antes: 373.64,
          rd_antes_fonte: 'FLAT_PRE_1.5S',
        }),
        {
          nowMs: t2 + s.dt,
          nowIso: '2026-12-27T09:00:52',
          workspace: wsAuto,
          mode: 'GESTAO',
          activeOpKey: 'ABERTURA',
        }
      ).nextState;
    }
    const close2 = applyScreenSnapshot(
      s2,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 445.01, // 373.64 + 71.37
      }),
      {
        nowMs: t2 + 17_000,
        nowIso: '2026-12-27T09:01:09',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 1,
        priorFeeCt: 50 / 11,
      }
    );
    assert.ok(close2.closedDraft);
    assert.equal(close2.closedDraft.corretora?.qtd, 3);
    assert.equal(close2.closedDraft.corretora?.res_bruto, 85);
    assert.equal(close2.closedDraft.corretora?.res_liquido, 71.37);
    assert.equal(close2.closedDraft.corretora?.res_pontos, 2.83);
    assert.equal(close2.closedDraft.ficha?.mep, 4.33);
    assert.equal(close2.closedDraft.ficha?.men, -1.67);
  });

  it('captures fast sub-second wicks via preco_min_janela/preco_max_janela (Video_Project_23 7V: MEP +9.14, MEN -3.36)', () => {
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };
    const t0 = Date.parse('2026-12-27T09:00:38.000Z');
    let state = emptyTrackedTrade();

    // Entry: AvgEntry = 5049.1429 (7V WDO). Point-in-time OCR sees 5050.50 (MEN -1.36),
    // but RTD 2s window caught the fast adverse spike at 5052.50 (MEN = 5049.1429 - 5052.50 = -3.36!)
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 7,
        preco_medio: 5049.1429,
        preco_atual: 5050.5,
        preco_atual_direto: true,
        preco_min_janela: 5048.5,
        preco_max_janela: 5052.5,
        resultado_aberto: -110.91,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      {
        nowMs: t0,
        nowIso: '2026-12-27T09:00:38',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
      }
    ).nextState;

    // Mid-trade: point-in-time OCR sees 5040.50 (MEP +8.64),
    // while RTD window caught the fast favorable wick at 5040.00 (MEP = 5049.1429 - 5040.00 = +9.14!)
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 7,
        preco_medio: 5049.1429,
        preco_atual: 5040.5,
        preco_atual_direto: true,
        preco_min_janela: 5040.0,
        preco_max_janela: 5043.0,
        resultado_aberto: 589.09,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      {
        nowMs: t0 + 40_000,
        nowIso: '2026-12-27T09:01:18',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
      }
    ).nextState;

    const closeRes = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 338.18,
      }),
      {
        nowMs: t0 + 100_000,
        nowIso: '2026-12-27T09:02:18',
        workspace: wsAuto,
        mode: 'GESTAO',
        activeOpKey: 'ABERTURA',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.qtd, 7);
    assert.equal(closeRes.closedDraft.corretora?.res_bruto, 370);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, 5.29);
    assert.equal(closeRes.closedDraft.ficha?.mep, 9.14);
    assert.equal(closeRes.closedDraft.ficha?.men, -3.36);
  });

  it('propagates recovered contract count (6V -> 7V) and merges Res. Aberto + price-bound MEP/MEN on non-partial trades (Video_Project_25)', () => {
    const t0 = Date.parse('2026-10-14T09:00:55.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Trade 2 (2V, no partial): on frame 1 (1V @ 5038.50), Res. Aberto = -12.27 (-R$10 gross -> P_Last 5039.50);
    // on frame 2 (2V @ 5038.75), lagging LAST still reads 5038.00 while Res. Aberto already spiked to +80.45 (+R$85 gross = +4.25 pts!).
    // Merged non-partial engine must preserve BOTH MEN = -0.75 (from 5039.50 vs 5038.75) AND MEP = +4.25 (from Res. Aberto)!
    let state = emptyTrackedTrade();
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5038.5,
        preco_atual: 5039.5,
        resultado_aberto: -12.27,
        open_fee_sample: 50 / 11,
        res_dia_antes: 393.19,
        rd_antes_fonte: 'FLAT_RECENT',
      }),
      { nowMs: t0, nowIso: '2026-10-14T09:00:55', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME', priorFeeCt: 50 / 11 }
    ).nextState;

    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 2,
        preco_medio: 5038.75,
        preco_atual: 5038.0, // lagging LAST while RA already reflects +4.25 pts (+85 gross - 4.55 open fee = +80.45)
        resultado_aberto: 80.45,
        open_fee_sample: 50 / 11,
        res_dia_antes: 393.19,
        rd_antes_fonte: 'FLAT_RECENT',
      }),
      { nowMs: t0 + 1000, nowIso: '2026-10-14T09:00:56', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME', priorFeeCt: 50 / 11 }
    ).nextState;

    const closeT2 = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 464.1, // Δ = +70.91 -> +R$80 gross, +4.00 pts
      }),
      { nowMs: t0 + 2000, nowIso: '2026-10-14T09:00:57', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME', closeDebounceNeeded: 1, priorFeeCt: 50 / 11 }
    );

    assert.ok(closeT2.closedDraft);
    assert.equal(closeT2.closedDraft.corretora?.qtd, 2);
    assert.equal(closeT2.closedDraft.corretora?.res_bruto, 80);
    assert.equal(closeT2.closedDraft.corretora?.res_pontos, 4);
    assert.equal(closeT2.closedDraft.ficha?.mep, 4.25);
    assert.equal(closeT2.closedDraft.ficha?.men, -0.75);

    // Trade 1 missed-contract propagation: OCR saw 6V, closed with Δ = +393.19 -> recovers 7V, R$425, +6.07 pts!
    let s1 = emptyTrackedTrade();
    s1 = applyScreenSnapshot(
      s1,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 6,
        preco_medio: 5045.57,
        preco_atual: 5046.0,
        resultado_aberto: -39.45,
        open_fee_sample: 50 / 11,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      { nowMs: t0 - 15_000, nowIso: '2026-10-14T09:00:38', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    const closeT1 = applyScreenSnapshot(
      s1,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 393.19,
      }),
      { nowMs: t0 - 2_000, nowIso: '2026-10-14T09:00:53', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME', closeDebounceNeeded: 1 }
    );

    assert.ok(closeT1.closedDraft);
    assert.equal(closeT1.closedDraft.corretora?.qtd, 7);
    assert.equal(closeT1.closedDraft.corretora?.qtd_total_girada, 7);
    assert.equal(closeT1.closedDraft.corretora?.res_bruto, 425);
    assert.equal(closeT1.closedDraft.corretora?.res_liquido, 393.19);
    assert.equal(closeT1.closedDraft.corretora?.res_pontos, 6.07);
  });

  it('prevents synthetic BOOK_FALLBACK Ask/Bid spread from inflating MEN by 0.50 pt (Video_Project_26 Trade 2 regression)', () => {
    const t0 = Date.parse('2026-10-14T09:00:55.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Trade 2 (VENDA 1C @ 5036.00, stop executed at 5038.00 -> real MEN = -2.00):
    // While open, executed price hits 5034.00 (+2.00) and 5038.00 (-2.00),
    // then a BOOK_FALLBACK frame reports Ask = 5038.50 (+0.50 spread above executed stop).
    let s = emptyTrackedTrade();
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5036.0,
        preco_atual: 5036.0,
        resultado_aberto: -2.27,
        open_fee_sample: 50 / 11,
        res_dia_antes: 400.0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      { nowMs: t0, nowIso: '2026-10-14T09:00:55', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5036.0,
        preco_atual: 5034.0,
        resultado_aberto: 17.73,
      }),
      { nowMs: t0 + 20_000, nowIso: '2026-10-14T09:01:15', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    // Executed stop touch at 5038.00 (-2.00 pts)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5036.0,
        preco_atual: 5038.0,
        resultado_aberto: -22.27,
      }),
      { nowMs: t0 + 70_000, nowIso: '2026-10-14T09:02:05', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    // Synthetic BOOK_FALLBACK Ask = 5038.50 MUST NOT expand maxPriceSeen to 5038.50 (-2.50 pts)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 1,
        preco_medio: 5036.0,
        preco_atual: 5038.5,
        preco_atual_book_fallback: true,
        resultado_aberto: -22.27,
      }),
      { nowMs: t0 + 71_000, nowIso: '2026-10-14T09:02:06', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    const closeRes = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 375.45, // Δ = -24.55 (-20 gross - 4.55 fee -> -2.00 pts)
      }),
      {
        nowMs: t0 + 72_000,
        nowIso: '2026-10-14T09:02:07',
        workspace: wsAuto,
        mode: 'TREINO',
        activeOpKey: 'ABERTURA_CME',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.corretora?.res_pontos, -2);
    assert.equal(closeRes.closedDraft.ficha?.mep, 2);
    assert.equal(closeRes.closedDraft.ficha?.men, -2);
  });

  it('captures sub-second wicks from high-frequency res_aberto_min_janela / res_aberto_max_janela even when slow LAST snapshot misses the peak', () => {
    const wsAuto: Partial<Workspace> = {
      id: 'ws_hf_res_aberto',
      currency: 'BRL',
      currency_symbol: 'R$',
      modo_custo: 'workspace',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 4.55 }],
    };

    const t0 = Date.parse('2026-10-14T10:00:00Z');
    let s = emptyTrackedTrade();

    // Baseline flat
    s = applyScreenSnapshot(
      s,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 0 }),
      { nowMs: t0, nowIso: '2026-10-14T10:00:00', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    // Open COMPRA 1x at 5100.00; slow snapshot only sees preco_atual 5101.00 (+1 pt, +10.00 R$),
    // while high-frequency window caught a fast spike up to +45.00 R$ (+4.5 pts) and dip to -30.00 R$ (-3.0 pts)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'COMPRA',
        contratos: 1,
        preco_medio: 5100.0,
        preco_atual: 5101.0,
        resultado_aberto: 10.0,
        res_aberto_max_janela: 45.0,
        res_aberto_min_janela: -30.0,
      }),
      { nowMs: t0 + 1_000, nowIso: '2026-10-14T10:00:01', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'ABERTURA_CME' }
    ).nextState;

    // Close at +2.00 pts (+20 gross - 4.55 fee = +15.45 net)
    const closeRes = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 15.45,
      }),
      {
        nowMs: t0 + 5_000,
        nowIso: '2026-10-14T10:00:05',
        workspace: wsAuto,
        mode: 'TREINO',
        activeOpKey: 'ABERTURA_CME',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closeRes.closedDraft);
    assert.equal(closeRes.closedDraft.ficha?.mep, 4.5);
    assert.equal(closeRes.closedDraft.ficha?.men, -3);
  });

  it('ignores a single-frame non-direct post-partial Médio spike (-18 pts) and preserves true MEN (-0.5) & MEP (+11)', () => {
    const t0 = Date.parse('2026-12-28T12:34:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_replay',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let s = emptyTrackedTrade();
    // 1. Open 4V at 5048.50, brief adverse tick to 5049.00 (MEN = -0.5)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 4,
        preco_medio: 5048.5,
        preco_atual: 5049.0,
        preco_atual_direto: true,
        resultado_aberto: -20,
        res_dia_antes: 0,
      }),
      { nowMs: t0, nowIso: '2026-12-28T12:34:00', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;

    // 2. Price drops to 5037.50 (+11.0 pts MEP)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 4,
        preco_medio: 5048.5,
        preco_atual: 5037.5,
        preco_atual_direto: true,
        resultado_aberto: 440,
      }),
      { nowMs: t0 + 1_200, nowIso: '2026-12-28T12:34:01', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;

    // 3. Partial 4V -> 2V: Profit shifts Médio to 5066.50 and boleta-inferred price temporarily glitches to 5066.50 (non-direct!)
    s = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        contratos: 2,
        preco_medio: 5066.5,
        preco_atual: 5066.5,
        preco_atual_direto: false,
        resultado_aberto: 440,
      }),
      { nowMs: t0 + 2_000, nowIso: '2026-12-28T12:34:02', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;

    assert.equal(s.men, -0.5);
    assert.equal(s.mep, 11);

    // 4. Instant 1-read flat close on fast replay zeragem
    const closed = applyScreenSnapshot(
      s,
      makeSnap({
        em_posicao: false,
        source: 'OCR_LOCAL',
        res_dia_depois: 421.82,
      }),
      {
        nowMs: t0 + 2_500,
        nowIso: '2026-12-28T12:34:02',
        workspace: wsAuto,
        mode: 'TREINO',
        activeOpKey: 'GIRO',
        closeDebounceNeeded: 1,
      }
    );

    assert.ok(closed.closedDraft);
    assert.equal(closed.nextState.inPosition, false);
    assert.equal(closed.closedDraft.ficha?.men, -0.5);
    assert.equal(closed.closedDraft.ficha?.mep, 11);
  });

  it('splits into two distinct trades immediately on explicit direction flip (2V -> 1C) when lado_explicito is true', () => {
    const t0 = Date.parse('2026-12-29T09:01:22.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    // Trade 1: SHORT 2V WDO @ 5050.00 -> moves +4.0 pts (+R$80 gross, ~R$70.91 net)
    let state = emptyTrackedTrade();
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        lado_explicito: true,
        contratos: 2,
        preco_medio: 5050.0,
        preco_atual: 5046.0,
        preco_atual_direto: true,
        resultado_aberto: 75.45,
        res_dia_antes: 0,
        rd_antes_fonte: 'FLAT_PRE_1.5S',
      }),
      { nowMs: t0, nowIso: '2026-12-29T09:01:22', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;

    // Fast flip with missed flat gap: OCR sees explicit 1C (COMPRA) + updated res_dia_depois = 70.91
    const flipStep = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'COMPRA',
        lado_explicito: true,
        contratos: 1,
        preco_medio: 5047.0,
        preco_atual: 5048.0,
        preco_atual_direto: true,
        resultado_aberto: 7.73,
        res_dia_depois: 70.91,
      }),
      { nowMs: t0 + 9_000, nowIso: '2026-12-29T09:01:31', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    );

    // Must close Trade 1 (VENDA 2 cts) AND open Trade 2 (COMPRA 1 ct) in the same step!
    assert.ok(flipStep.closedDraft, 'Trade 1 must be closed on explicit direction flip');
    assert.equal(flipStep.opened, true, 'Trade 2 must be opened immediately after closing Trade 1');
    assert.equal(flipStep.closedDraft.corretora?.lado, 'VENDA');
    assert.equal(flipStep.closedDraft.corretora?.qtd, 2);
    assert.equal(flipStep.closedDraft.corretora?.res_bruto, 80);

    assert.equal(flipStep.nextState.inPosition, true);
    assert.equal(flipStep.nextState.lado, 'COMPRA');
    assert.equal(flipStep.nextState.currentContratos, 1);
    assert.equal(flipStep.nextState.qtdTotalGirada, 1);
    assert.equal(flipStep.nextState.resDiaAntes, 70.91);
  });

  it('does NOT split a profitable SHORT when Profit Pro pill color turns green (lado_explicito: false)', () => {
    const t0 = Date.parse('2026-12-29T09:05:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let state = emptyTrackedTrade();
    state = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'VENDA',
        lado_explicito: true,
        contratos: 2,
        preco_medio: 5050.0,
        preco_atual: 5050.5,
        resultado_aberto: -14.55,
      }),
      { nowMs: t0, nowIso: '2026-12-29T09:05:00', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;

    // Color-only heuristic guesses COMPRA because Profit Pro pill turned green on profit (lado_explicito: false)
    const colorOnlyStep = applyScreenSnapshot(
      state,
      makeSnap({
        em_posicao: true,
        source: 'OCR_LOCAL',
        lado: 'COMPRA',
        lado_explicito: false,
        contratos: 2,
        preco_medio: 5050.0,
        preco_atual: 5047.0,
        resultado_aberto: 55.45,
      }),
      { nowMs: t0 + 3_000, nowIso: '2026-12-29T09:05:03', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    );

    assert.equal(colorOnlyStep.closedDraft, null);
    assert.equal(colorOnlyStep.opened, false);
    assert.equal(colorOnlyStep.nextState.inPosition, true);
    assert.equal(colorOnlyStep.nextState.qtdTotalGirada, 2);
  });

  it('separates 3 rapid consecutive scalps (2V + 1C + 2C with 3-4s flat gaps) into 3 distinct trades', () => {
    const t0 = Date.parse('2026-12-29T09:01:22.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    const closedTrades = [];
    let state = emptyTrackedTrade();

    // Scalp 1: 09:01:22-27 (5s) 2V +R$80 gross
    state = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'VENDA', lado_explicito: true, contratos: 2, preco_medio: 5050, preco_atual: 5046, resultado_aberto: 75.45, res_dia_antes: 0 }),
      { nowMs: t0, nowIso: '2026-12-29T09:01:22', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;
    let close1 = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 70.91 }),
      { nowMs: t0 + 5_000, nowIso: '2026-12-29T09:01:27', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO', closeDebounceNeeded: 1 }
    );
    assert.ok(close1.closedDraft);
    closedTrades.push(close1.closedDraft);
    state = close1.nextState;

    // Scalp 2: 09:01:31-35 (4s) 1C +R$40 gross
    state = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'COMPRA', lado_explicito: true, contratos: 1, preco_medio: 5047, preco_atual: 5051, resultado_aberto: 37.73, res_dia_antes: 70.91 }),
      { nowMs: t0 + 9_000, nowIso: '2026-12-29T09:01:31', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;
    let close2 = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 106.36 }),
      { nowMs: t0 + 13_000, nowIso: '2026-12-29T09:01:35', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO', closeDebounceNeeded: 1 }
    );
    assert.ok(close2.closedDraft);
    closedTrades.push(close2.closedDraft);
    state = close2.nextState;

    // Scalp 3: 09:01:38-52 (14s) 2C +R$65 gross
    state = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'COMPRA', lado_explicito: true, contratos: 2, preco_medio: 5050, preco_atual: 5053.25, resultado_aberto: 60.45, res_dia_antes: 106.36 }),
      { nowMs: t0 + 16_000, nowIso: '2026-12-29T09:01:38', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO' }
    ).nextState;
    let close3 = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 162.27 }),
      { nowMs: t0 + 30_000, nowIso: '2026-12-29T09:01:52', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'GIRO', closeDebounceNeeded: 1 }
    );
    assert.ok(close3.closedDraft);
    closedTrades.push(close3.closedDraft);

    assert.equal(closedTrades.length, 3);
    assert.equal(closedTrades[0].corretora?.lado, 'VENDA');
    assert.equal(closedTrades[0].corretora?.qtd, 2);
    assert.equal(closedTrades[1].corretora?.lado, 'COMPRA');
    assert.equal(closedTrades[1].corretora?.qtd, 1);
    assert.equal(closedTrades[2].corretora?.lado, 'COMPRA');
    assert.equal(closedTrades[2].corretora?.qtd, 2);
  });

  it('splits rapid 2s same-direction VENDA -> flat -> VENDA scalps cleanly (1V 12.50 pts + 2V 5.75 pts)', () => {
    const t0 = Date.parse('2026-12-29T10:15:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let state = emptyTrackedTrade();
    // Trade 1: 1V @ 5060.00 -> +12.50 pts (+R$125 gross, fee ~4.55 -> +120.45 net)
    state = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'VENDA', lado_explicito: true, contratos: 1, preco_medio: 5060, preco_atual: 5047.5, resultado_aberto: 122.73, open_fee_sample: 50 / 11, res_dia_antes: 0 }),
      { nowMs: t0, nowIso: '2026-12-29T10:15:00', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP' }
    ).nextState;

    const close1 = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 120.45 }),
      { nowMs: t0 + 8_000, nowIso: '2026-12-29T10:15:08', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP', closeDebounceNeeded: 1 }
    );
    assert.ok(close1.closedDraft);
    assert.equal(close1.closedDraft.corretora?.qtd, 1);
    assert.equal(close1.closedDraft.corretora?.res_pontos, 12.5);
    assert.equal(close1.closedDraft.ficha?.mep, 12.5);

    // 2s later: Trade 2: 2V @ 5045.00 -> +5.75 pts (+R$115 gross)
    state = applyScreenSnapshot(
      close1.nextState,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'VENDA', lado_explicito: true, contratos: 2, preco_medio: 5045, preco_atual: 5039.25, resultado_aberto: 110.45, open_fee_sample: 50 / 11, res_dia_antes: 120.45 }),
      { nowMs: t0 + 10_000, nowIso: '2026-12-29T10:15:10', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP' }
    ).nextState;

    const close2 = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 226.36 }),
      { nowMs: t0 + 17_000, nowIso: '2026-12-29T10:15:17', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP', closeDebounceNeeded: 1 }
    );
    assert.ok(close2.closedDraft);
    assert.equal(close2.closedDraft.corretora?.qtd, 2);
    assert.equal(close2.closedDraft.corretora?.res_pontos, 5.75);
    assert.equal(close2.closedDraft.ficha?.mep, 5.75);
  });

  it('rejects spurious 23-pt price-bound outlier when Res. Aberto shows 8 pts on non-partial trade', () => {
    const t0 = Date.parse('2026-12-29T10:20:00.000Z');
    const wsAuto: Partial<Workspace> = {
      id: 'ws_b3',
      modo_custo: 'auto',
      ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
    };

    let state = applyScreenSnapshot(
      emptyTrackedTrade(),
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'VENDA', lado_explicito: true, contratos: 3, preco_medio: 5060, preco_atual: 5052, resultado_aberto: 233.18, open_fee_sample: 50 / 11, res_dia_antes: 0 }),
      { nowMs: t0, nowIso: '2026-12-29T10:20:00', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP' }
    ).nextState;

    // Simulate a rogue direct price print 23 pts away while Res. Aberto remains ~8 pts (+R$240 gross)
    state = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: true, source: 'OCR_LOCAL', lado: 'VENDA', lado_explicito: true, contratos: 3, preco_medio: 5060, preco_atual: 5037, preco_atual_direto: true, resultado_aberto: 233.18, open_fee_sample: 50 / 11 }),
      { nowMs: t0 + 1000, nowIso: '2026-12-29T10:20:01', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP' }
    ).nextState;

    assert.equal(state.mep, 8);

    const closed = applyScreenSnapshot(
      state,
      makeSnap({ em_posicao: false, source: 'OCR_LOCAL', res_dia_depois: 226.36 }),
      { nowMs: t0 + 2000, nowIso: '2026-12-29T10:20:02', workspace: wsAuto, mode: 'TREINO', activeOpKey: 'SCALP', closeDebounceNeeded: 1 }
    );
    assert.ok(closed.closedDraft);
    assert.equal(closed.closedDraft.ficha?.mep, 8);
  });
});





