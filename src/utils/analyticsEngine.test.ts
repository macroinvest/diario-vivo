import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { computeStats, localStressChecks, runFormulaVerification } from './analyticsEngine.ts';
import type { Operation, Workspace } from '../types/diario.ts';

const wsSample: Workspace = {
  ownerId: 'u1',
  id: 'ws_b3',
  name: 'B3 WDO',
  market: 'B3',
  currency: 'BRL',
  currency_symbol: 'R$',
  modo_custo: 'auto',
  default_mode: 'GESTAO',
  risk_per_r: 100,
  min_sample: 2,
  max_loss_day: 120,
  ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
  ocos: [{ id: 'oco1', nome: '50/50', ativo: 'WDO', tick: 0.5, pernas: [{ pct: 50, gain_ticks: 6, loss_ticks: 8 }, { pct: 50, gain_ticks: 14, loss_ticks: 8 }] }],
};

describe('analyticsEngine', () => {
  it('passes all built-in deterministic formula verification checks', () => {
    const res = runFormulaVerification(wsSample);
    assert.equal(res.ok, true, JSON.stringify(res.detalhes.filter((d) => !d.passou)));
    assert.equal(res.falhou, 0);
  });

  it('computes KPIs, equity drawdown, and 2x2 quality matrix accurately', () => {
    const ops: Operation[] = [
      {
        ownerId: 'u1',
        id: '1',
        workspaceId: 'ws_b3',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        operacional: 'PULLBACK',
        started_at: '2026-03-10T09:30:00',
        corretora: { res_bruto: 205, custos: 5, res_liquido: 200, lado: 'COMPRA', ativo_base: 'WDO' },
        ficha: { boa_operacao: true, sentimentos: ['Confiança'] },
      },
      {
        ownerId: 'u1',
        id: '2',
        workspaceId: 'ws_b3',
        kind: 'IMPULSO',
        mode: 'GESTAO',
        operacional: 'GIRO',
        started_at: '2026-03-10T10:15:00',
        corretora: { res_bruto: -145, custos: 5, res_liquido: -150, lado: 'VENDA', ativo_base: 'WDO' },
        ficha: { boa_operacao: false, sentimentos: ['Impaciência'] },
      },
      {
        ownerId: 'u1',
        id: '3',
        workspaceId: 'ws_b3',
        kind: 'EXECUTADA',
        mode: 'GESTAO',
        operacional: 'PULLBACK',
        started_at: '2026-03-11T09:20:00',
        corretora: { res_bruto: 55, custos: 5, res_liquido: 50, lado: 'COMPRA', ativo_base: 'WDO' },
        ficha: { boa_operacao: false, sentimentos: ['Ansiedade'] },
      },
    ];
    const stats = computeStats(wsSample, ops, { period: 'all' }, new Date(2026, 2, 12));
    assert.equal(stats.kpis.net_total, 100);
    assert.equal(stats.kpis.wins, 2);
    assert.equal(stats.kpis.losses, 1);
    assert.equal(stats.kpis.max_drawdown, -150);
    assert.equal(stats.matriz_qualidade.gain_bom.count, 1);
    assert.equal(stats.matriz_qualidade.gain_ruim.count, 1);
    assert.equal(stats.matriz_qualidade.loss_ruim.count, 1);
    assert.ok(stats.missao_semana.includes('Gain(s) Ruim(ns)'));
  });

  it('flags risky counter-trend averaging and missing mandatory triggers in stress check', () => {
    const alerts = localStressChecks({
      nome: 'Contra Tendência Scalper',
      duracao_esperada_seg: 60,
      permite_adicao: true,
      ritmo_voz_gestao: 'ativo',
      motivadores: [],
      vetos: [],
    });
    assert.ok(alerts.some((a) => a.nivel === 'erro' && a.msg.includes('Nenhum motivador')));
    assert.ok(alerts.some((a) => a.nivel === 'erro' && a.msg.includes('PERIGO')));
    assert.ok(alerts.some((a) => a.nivel === 'dica' && a.msg.includes('Mudo na entrada')));
  });
});
