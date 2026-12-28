import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  applyCostRule,
  enforceMepMenInvariant,
  parseBrNumber,
  parseProfitText,
  reconcileExecutions,
  resolveBaseTicker,
  roundHalfUp,
} from './tradingMath.ts';
import type { Operation, Workspace } from '../types/diario.ts';

const wsB3: Partial<Workspace> = {
  id: 'ws_test',
  market: 'B3',
  modo_custo: 'auto',
  ativos: [
    { ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10.0, custo_contrato: 2.5 },
    { ticker: 'WIN', nome: 'Mini Índice', tick: 5.0, valor_ponto: 0.2, custo_contrato: 0.5 },
  ],
};

describe('tradingMath', () => {
  it('applies roundHalfUp consistently', () => {
    assert.equal(roundHalfUp(0.625, 2), 0.63);
    assert.equal(roundHalfUp(-0.625, 2), -0.63);
    assert.equal(roundHalfUp(5661.875, 2), 5661.88);
  });

  it('resolves futures contract tickers to base symbol', () => {
    assert.equal(resolveBaseTicker(wsB3, 'WDOF27'), 'WDO');
    assert.equal(resolveBaseTicker(wsB3, 'WDOFUT'), 'WDO');
    assert.equal(resolveBaseTicker(wsB3, '[R] WING26'), 'WIN');
    assert.equal(resolveBaseTicker(wsB3, 'NQH27'), 'NQ');
  });

  it('applies gross -> net cost rule without double discount', () => {
    assert.equal(applyCostRule('WDOF27', 2, 100, 0, null, wsB3).net, 95);
    assert.equal(applyCostRule('WDOF27', 2, -100, 0, -100, wsB3).net, -105);
    assert.equal(applyCostRule('WDOF27', 1, 0, 0, 0, wsB3).net, -2.5);
    assert.equal(applyCostRule('WDOF27', 1, 100, 2.5, 97.5, wsB3).net, 97.5);
    assert.equal(applyCostRule('WDOF27', 2, 100, 0, 100, wsB3, { respectWsMode: true }).net, 95);
    const wsMirror: Partial<Workspace> = { ...wsB3, modo_custo: 'profit' };
    assert.equal(applyCostRule('WDOF27', 2, 100, 0, 100, wsMirror, { respectWsMode: true }).net, 100);
  });

  it('enforces MEP/MEN mathematical invariants', () => {
    const rGain = enforceMepMenInvariant({ mep: 12, men: -0.32, mep_men_origem: 'OCR_TEMPO_REAL' }, 13.6, 'WDO');
    assert.equal(rGain.mep, 13.6);
    assert.equal(rGain.men, null);

    const rLoss = enforceMepMenInvariant({ mep: 0.08, men: -0.32, mep_men_origem: 'OCR_TEMPO_REAL' }, -1.5, 'WDO');
    assert.equal(rLoss.mep, null);
    assert.equal(rLoss.men, -1.5);
  });

  it('parses Brazilian currency and parenthesized negatives', () => {
    assert.equal(parseBrNumber('1.234,56'), 1234.56);
    assert.equal(parseBrNumber('(1.234,56)'), -1234.56);
    assert.equal(parseBrNumber('-R$ 45,50'), -45.5);
    assert.equal(parseBrNumber('--'), null);
  });

  it('parses Profit CSV text and applies cost rules', () => {
    const csv = [
      'Ativo;Abertura;Fechamento;Lado;Qtd Compra;Res. Operação;Custos;Res. Intervalo Líquido',
      'WDOF27;20/03/2026 09:15:00;20/03/2026 09:18:00;C;2;100,00;0,00;100,00',
      'WDOF27;20/03/2026 10:00:00;20/03/2026 10:02:00;V;1;-40,00;0,00;-40,00',
      'Total;;;;3;60,00;0,00;60,00',
    ].join('\n');
    const parsed = parseProfitText(csv, wsB3);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].ativo_base, 'WDO');
    assert.equal(parsed[0].lado, 'COMPRA');
    assert.equal(parsed[0].res_liquido, 95);
    assert.equal(parsed[1].res_liquido, -42.5);
  });

  it('reconciles broker executions within +/- 180s preferring matching side', () => {
    const ops: Operation[] = [
      {
        ownerId: 'u1',
        id: 'op_1',
        workspaceId: 'ws_test',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        started_at: '2026-03-20T09:15:20',
        side_visual: 'COMPRA',
      },
      {
        ownerId: 'u1',
        id: 'op_2',
        workspaceId: 'ws_test',
        kind: 'NA_PEDRA',
        mode: 'GESTAO',
        started_at: '2026-03-20T09:15:05',
        side_visual: 'COMPRA',
      },
    ];
    const execs = parseProfitText(
      'Ativo;Abertura;Fechamento;Lado;Qtd Compra;Res. Operação\nWDOF27;20/03/2026 09:15:00;20/03/2026 09:18:00;C;1;50,00',
      wsB3
    );
    const { matches, unmatched } = reconcileExecutions(execs, ops);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].op.id, 'op_1');
    assert.equal(matches[0].diffSec, 20);
    assert.equal(matches[0].matchMode, 'TIMESTAMP');
    assert.equal(unmatched.length, 0);
  });

  it('parses Profit Pro Lista de Operações TSV (short orientation + MEP/MEN + pts)', () => {
    const tsv = [
      'Ativo\tAbertura\tFechamento\tTempo Operação\tQtd Compra\tQtd Venda\tLado\tPreço Compra\tPreço Venda\tMédio\tRes. Operação\tRes. Operação (pts)\tCustos\tRes. Operação Líquido\tMEP\tMEN',
      'WDOU25\t18/08/2025 09:00:38\t18/08/2025 09:02:18\t1min40s\t7\t7\tV\t5.043,71\t5.049,00\tNão\t370,00\t5,29\t31,82\t338,18\t9,14\t3,36',
      'WDOU25\t18/08/2025 09:03:05\t18/08/2025 09:03:17\t12s\t2\t2\tC\t5.042,00\t5.041,50\tNão\t-10,00\t-0,50\t9,09\t-19,09\t0,50\t-1,00',
    ].join('\n');
    const parsed = parseProfitText(tsv, wsB3);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].ativo_base, 'WDO');
    assert.equal(parsed[0].lado, 'VENDA');
    assert.equal(parsed[0].qtd, 7);
    assert.equal(parsed[0].preco_entrada, 5049);
    assert.equal(parsed[0].preco_saida, 5043.71);
    assert.equal(parsed[0].res_pontos, 5.29);
    assert.equal(parsed[0].res_bruto, 370);
    assert.equal(parsed[0].mep, 9.14);
    assert.equal(parsed[0].men, -3.36);

    assert.equal(parsed[1].lado, 'COMPRA');
    assert.equal(parsed[1].preco_entrada, 5042);
    assert.equal(parsed[1].preco_saida, 5041.5);
    assert.equal(parsed[1].mep, 0.5);
    assert.equal(parsed[1].men, -1);
  });

  it('reconciles Replay operations with historical Profit dates via signature matching without false positives', () => {
    const ops: Operation[] = [
      {
        ownerId: 'u1',
        id: 'op_replay_1',
        workspaceId: 'ws_test',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        started_at: '2026-12-27T09:00:38',
        ended_at: '2026-12-27T09:02:18',
        side_visual: 'VENDA',
        corretora: {
          ativo: 'WDOFUT',
          ativo_base: 'WDO',
          lado: 'VENDA',
          qtd: 7,
          res_bruto: 370,
          res_pontos: 5.29,
          res_liquido: 338.18,
        },
        ficha: { mep: 8.64, men: -1.36, mep_men_origem: 'OCR_TEMPO_REAL' },
      },
      {
        ownerId: 'u1',
        id: 'op_replay_2',
        workspaceId: 'ws_test',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        started_at: '2026-12-27T09:03:05',
        ended_at: '2026-12-27T09:03:17',
        side_visual: 'COMPRA',
        corretora: {
          ativo: 'WDOFUT',
          ativo_base: 'WDO',
          lado: 'COMPRA',
          qtd: 2,
          res_bruto: -10,
          res_pontos: -0.5,
          res_liquido: -19.09,
        },
      },
      {
        ownerId: 'u1',
        id: 'op_unrelated',
        workspaceId: 'ws_test',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        started_at: '2026-12-27T10:00:00',
        ended_at: '2026-12-27T10:01:00',
        side_visual: 'COMPRA',
        corretora: {
          ativo: 'WINFUT',
          ativo_base: 'WIN',
          lado: 'COMPRA',
          qtd: 5,
          res_bruto: 250,
          res_pontos: 250,
        },
      },
    ];

    const tsv = [
      'Ativo\tAbertura\tFechamento\tQtd Compra\tQtd Venda\tLado\tRes. Operação\tRes. Operação (pts)\tMEP\tMEN',
      'WDOU25\t18/08/2025 09:00:38\t18/08/2025 09:02:18\t7\t7\tV\t370,00\t5,29\t9,14\t-3,36',
      'WDOU25\t18/08/2025 09:03:05\t18/08/2025 09:03:17\t2\t2\tC\t-10,00\t-0,50\t0,50\t-1,00',
      'WDOU25\t18/08/2025 11:00:00\t18/08/2025 11:05:00\t3\t3\tV\t-150,00\t-5,00\t1,00\t-6,00',
    ].join('\n');

    const execs = parseProfitText(tsv, wsB3);
    const { matches, unmatched } = reconcileExecutions(execs, ops);
    assert.equal(matches.length, 2);
    assert.equal(matches[0].op.id, 'op_replay_1');
    assert.equal(matches[0].matchMode, 'REPLAY_SIGNATURE');
    assert.equal(matches[0].exec.mep, 9.14);
    assert.equal(matches[0].exec.men, -3.36);
    assert.equal(matches[1].op.id, 'op_replay_2');
    assert.equal(matches[1].matchMode, 'REPLAY_SIGNATURE');
    assert.equal(unmatched.length, 1);
    assert.equal(unmatched[0].res_bruto, -150);
  });
});

