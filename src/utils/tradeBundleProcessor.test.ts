import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRobustMedian,
  extractMatchedRtdUltimoSamples,
  filterPlausibleQtdSamples,
  reconstructTradeFromBundle,
  selectBundleDecodeIndices,
  selectMedioIndicesForQtdTransitions,
} from './tradeBundleProcessor.ts';

const WDO_WORKSPACE = {
  ativos: [
    {
      ticker: 'WDO',
      nome: 'Mini Dólar',
      tick: 0.5,
      valor_ponto: 10,
      custo_contrato: 0,
    },
  ],
};

describe('tradeBundleProcessor (Lossless Capture-Only -> Offline High-Precision Reconstruction)', () => {
  it('computes robust median and rejects single-frame OCR decimal spikes', () => {
    assert.equal(computeRobustMedian([240, 240, 24000]), 240);
    assert.equal(computeRobustMedian([0, 0, 0]), 0);
    assert.equal(computeRobustMedian([120, 120.5, 120, -9999]), 120);
    assert.equal(computeRobustMedian([]), null);
  });

  it('rejects single-frame Qtd OCR glitch spikes while preserving legitimate partials', () => {
    const cleaned = filterPlausibleQtdSamples(
      [
        { tsMs: 1000, qty: 6, side: 'VENDA' },
        { tsMs: 1200, qty: 86, side: 'VENDA' }, // isolated OCR glitch
        { tsMs: 1400, qty: 6, side: 'VENDA' },
        { tsMs: 2000, qty: 3, side: 'VENDA' }, // legitimate partial exit 6V -> 3V
        { tsMs: 2400, qty: 3, side: 'VENDA' },
      ],
      'VENDA'
    );
    assert.deepEqual(
      cleaned.map((s) => s.qty),
      [6, 6, 3, 3]
    );
  });

  it('reproduces Video_Project_40 Trade 1 (1-second 6V WDO scalp) with exact Profit Pro values (+4.00 pts, +R$ 240, MEP +4.00, MEN -0.50)', () => {
    const t0 = 1_700_000_000_000;
    const res = reconstructTradeFromBundle({
      bundleId: 1,
      side: 'VENDA',
      startedMs: t0,
      closedMs: t0 + 1000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0, 0],
      rdAfterValues: [240, 240, 240],
      qtdSamples: [
        { tsMs: t0, qty: 6, side: 'VENDA' },
        { tsMs: t0 + 900, qty: 6, side: 'VENDA' },
      ],
      medioSamples: [{ tsMs: t0, value: 5038.5 }],
      ultimoSamples: [
        { tsMs: t0 + 50, value: 5038.5 },
        { tsMs: t0 + 200, value: 5039.0 }, // -0.50 pt adverse tick
        { tsMs: t0 + 450, value: 5036.0 },
        { tsMs: t0 + 850, value: 5034.5 }, // +4.00 pt target
      ],
      resAbertoSamples: [
        { tsMs: t0 + 200, value: -30 },
        { tsMs: t0 + 450, value: 150 },
        { tsMs: t0 + 850, value: 240 },
      ],
      workspace: WDO_WORKSPACE,
      mode: 'TREINO',
      activeOpKey: null,
    });

    assert.ok(res.draft);
    assert.equal(res.draft.corretora?.lado, 'VENDA');
    assert.equal(res.draft.corretora?.qtd, 6);
    assert.equal(res.draft.corretora?.preco_entrada, 5038.5);
    assert.equal(res.draft.corretora?.res_pontos, 4);
    assert.equal(res.draft.corretora?.res_bruto, 240);
    assert.equal(res.draft.ficha?.mep, 4);
    assert.equal(res.draft.ficha?.men, -0.5);
  });

  it('reproduces Video_Project_40 Trade 2 (15-second 3V WDO) and isolates back-to-back Res. do Dia cleanly (+4.00 pts, +R$ 120, MEP +5.33, MEN -1.17)', () => {
    const t0 = 1_700_000_015_000;
    const res = reconstructTradeFromBundle({
      bundleId: 2,
      side: 'VENDA',
      startedMs: t0,
      closedMs: t0 + 15_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [240, 240, 24000, 240], // includes 1 OCR glitch that must be rejected
      rdAfterValues: [360, 360, 360],
      qtdSamples: [
        { tsMs: t0, qty: 3, side: 'VENDA' },
        { tsMs: t0 + 14_500, qty: 3, side: 'VENDA' },
      ],
      medioSamples: [{ tsMs: t0, value: 5036.0 }],
      ultimoSamples: [
        { tsMs: t0 + 100, value: 5036.0 },
        { tsMs: t0 + 3000, value: 5037.0 }, // -1.00 pt
        { tsMs: t0 + 6000, value: 5031.0 }, // +5.00 pts
        { tsMs: t0 + 14_000, value: 5032.0 }, // +4.00 pts exit
      ],
      resAbertoSamples: [
        { tsMs: t0 + 3200, value: -35 }, // -1.17 pts on 3 cts
        { tsMs: t0 + 6100, value: 160 }, // +5.33 pts on 3 cts
        { tsMs: t0 + 14_000, value: 120 },
      ],
      workspace: WDO_WORKSPACE,
      mode: 'TREINO',
      activeOpKey: null,
    });

    assert.ok(res.draft);
    assert.equal(res.rdBefore, 240);
    assert.equal(res.rdAfter, 360);
    assert.equal(res.draft.corretora?.lado, 'VENDA');
    assert.equal(res.draft.corretora?.qtd, 3);
    assert.equal(res.draft.corretora?.res_pontos, 4);
    assert.equal(res.draft.corretora?.res_bruto, 120);
    assert.equal(res.draft.ficha?.mep, 5.33);
    assert.equal(res.draft.ficha?.men, -1.17);
  });

  it('classifies a profitable SHORT (2 V) inside a Profit green pill as VENDA via Qtd OCR or price-vs-PnL math', () => {
    const t0 = 1_700_000_040_000;
    // Case A: pill color hint says COMPRA (green pill in Profit Pro), Qtd OCR reads explicit VENDA ('2 V')
    const resExplicit = reconstructTradeFromBundle({
      bundleId: 3,
      side: 'COMPRA', // green pill hint!
      startedMs: t0,
      closedMs: t0 + 18_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0, 0],
      rdAfterValues: [302.28, 302.28],
      qtdSamples: [
        { tsMs: t0, qty: 2, side: 'VENDA' },
        { tsMs: t0 + 6000, qty: 1, side: 'VENDA' },
      ],
      medioSamples: [
        { tsMs: t0, value: 5051.5 },
        { tsMs: t0 + 6000, value: 5068.5 },
      ],
      ultimoSamples: [
        { tsMs: t0 + 500, value: 5039.0 },
        { tsMs: t0 + 6500, value: 5038.5 },
      ],
      resAbertoSamples: [
        { tsMs: t0 + 500, value: 245.46 },
        { tsMs: t0 + 6500, value: 297.73 },
      ],
      workspace: WDO_WORKSPACE,
      mode: 'GESTAO',
      activeOpKey: null,
    });
    assert.ok(resExplicit.draft);
    assert.equal(resExplicit.draft.corretora?.lado, 'VENDA');
    assert.equal(resExplicit.draft.corretora?.qtd, 2);

    // Case B: Qtd OCR missed C/V letter (side: null), pill color hint says COMPRA (green),
    // but ultimo (5039.0) < medio (5051.5) while resAberto (+245.46) > 0 => mathematically VENDA!
    const resMath = reconstructTradeFromBundle({
      bundleId: 4,
      side: 'COMPRA',
      startedMs: t0,
      closedMs: t0 + 12_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0],
      rdAfterValues: [245, 245],
      qtdSamples: [{ tsMs: t0, qty: 2, side: null }],
      medioSamples: [{ tsMs: t0, value: 5051.5 }],
      ultimoSamples: [{ tsMs: t0 + 500, value: 5039.0 }],
      resAbertoSamples: [{ tsMs: t0 + 500, value: 245.46 }],
      workspace: WDO_WORKSPACE,
      mode: 'GESTAO',
      activeOpKey: null,
    });
    assert.ok(resMath.draft);
    assert.equal(resMath.draft.corretora?.lado, 'VENDA');
  });

  it('caps and deduplicates keyframes via selectBundleDecodeIndices while preserving first 3 and last 3 frames', () => {
    const frames = Array.from({ length: 40 }, (_, i) => ({
      tsMs: 1000 + i * 20,
      hash: i % 2 === 0 ? `h-${i}` : `h-${i - 1}`, // every 2nd frame duplicates previous hash
    }));
    const selected = selectBundleDecodeIndices(frames, 10);
    assert.ok(selected.length <= 10);
    assert.equal(selected[0], 0);
    assert.ok(selected.includes(2));
    assert.ok(selected.includes(38)); // last unique frame preserved
  });

  it('reconstructs a WIN Replay trade even when the workspace active asset defaults to WDO', () => {
    const t0 = 1_700_000_060_000;
    const multiWorkspace = {
      ativos: [
        ...WDO_WORKSPACE.ativos,
        { ticker: 'WIN', nome: 'Mini Índice', tick: 5, valor_ponto: 0.2, custo_contrato: 0 },
      ],
    };
    const res = reconstructTradeFromBundle({
      bundleId: 5,
      side: 'COMPRA',
      startedMs: t0,
      closedMs: t0 + 8000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0],
      rdAfterValues: [100, 100],
      qtdSamples: [{ tsMs: t0, qty: 5, side: 'COMPRA' }],
      medioSamples: [{ tsMs: t0, value: 129000 }],
      ultimoSamples: [
        { tsMs: t0 + 1000, value: 128950 }, // -50 pts MEN
        { tsMs: t0 + 5000, value: 129150 }, // +150 pts MEP
        { tsMs: t0 + 7500, value: 129100 }, // +100 pts exit
      ],
      resAbertoSamples: [
        { tsMs: t0 + 1000, value: -50 },
        { tsMs: t0 + 5000, value: 150 },
        { tsMs: t0 + 7500, value: 100 },
      ],
      workspace: multiWorkspace,
      mode: 'TREINO',
      activeOpKey: null,
    });
    assert.ok(res.draft);
    assert.equal(res.draft.corretora?.ativo, 'WINFUT');
    assert.equal(res.draft.corretora?.preco_entrada, 129000);
    assert.equal(res.draft.corretora?.res_pontos, 100);
    assert.equal(res.draft.corretora?.res_bruto, 100);
  });

  it('aligns medio decode indices to Qtd partial transitions (+140ms repaint lag) and isolates RTD ticks by asset + replay mode', () => {
    const medioFrames = Array.from({ length: 40 }, (_, i) => ({
      tsMs: 1000 + i * 100,
      hash: `m-${i}`,
    }));
    // Qtd changes from 2 -> 4 at ts=2300ms -> target repaint frame near 2440ms (index 14 = 2400ms)
    const picked = selectMedioIndicesForQtdTransitions(
      medioFrames,
      [
        { tsMs: 1000, qty: 2, side: 'COMPRA' },
        { tsMs: 2300, qty: 4, side: 'COMPRA' },
        { tsMs: 4900, qty: 4, side: 'COMPRA' },
      ],
      10
    );
    assert.ok(picked.length <= 10);
    assert.ok(picked.includes(14));

    const rtdTicksBySym = {
      WINFUT_G_0: [{ tsMs: 1100, ult: 129000 }],
      WDOFUT_F_0: [{ tsMs: 1100, ult: 5040.0 }],
      WDOFUT_G_0: [
        { tsMs: 1050, ult: 5036.0 },
        { tsMs: 1400, ult: 5037.5 },
      ],
    };
    const entrySnap = {
      WDOFUT_G_0: { symbol: 'WDOFUT_G_0', ult: 5036.0, ocp: null, ovd: null, med: null, ra: null, qtd: null, ptax: null, aju: null, fec: null, agrSaldo: null, tsMs: 1000, isReplay: true },
      WDOFUT_F_0: { symbol: 'WDOFUT_F_0', ult: 5040.0, ocp: null, ovd: null, med: null, ra: null, qtd: null, ptax: null, aju: null, fec: null, agrSaldo: null, tsMs: 1000, isReplay: false },
    };
    const replayMatch = extractMatchedRtdUltimoSamples({
      rtdTicksBySym,
      rtdEntrySnapshot: entrySnap,
      ativoBase: 'WDO',
      preferReplay: true,
      startedMs: 1000,
      closedMs: 2000,
    });
    assert.ok(replayMatch);
    assert.equal(replayMatch.symbol, 'WDOFUT_G_0');
    assert.equal(replayMatch.samples.length, 2);

    const liveMatch = extractMatchedRtdUltimoSamples({
      rtdTicksBySym,
      rtdEntrySnapshot: entrySnap,
      ativoBase: 'WDO',
      preferReplay: false,
      startedMs: 1000,
      closedMs: 2000,
    });
    assert.ok(liveMatch);
    assert.equal(liveMatch.symbol, 'WDOFUT_F_0');
    assert.equal(liveMatch.samples[0].value, 5040.0);

    const missingAsset = extractMatchedRtdUltimoSamples({
      rtdTicksBySym,
      ativoBase: 'IND',
      preferReplay: false,
      startedMs: 1000,
      closedMs: 2000,
    });
    assert.equal(missingAsset, null);
  });

  it('disambiguates _G_0 vs _F_0 RTD feeds using traded refPrice when both feeds carry live ticks', () => {
    const disambig = extractMatchedRtdUltimoSamples({
      rtdTicksBySym: {
        WDOFUT_G_0: [
          { tsMs: 1050, ult: 5690.0 }, // far from traded medio 5040.0
          { tsMs: 1200, ult: 5690.5 },
        ],
        WDOFUT_F_0: [
          { tsMs: 1050, ult: 5039.5 }, // matches traded medio 5040.0
          { tsMs: 1200, ult: 5040.5 },
        ],
      },
      ativoBase: 'WDO',
      preferReplay: true,
      startedMs: 1000,
      closedMs: 2000,
      refPrice: 5040.0,
    });
    assert.ok(disambig);
    assert.equal(disambig.symbol, 'WDOFUT_F_0');
    assert.equal(disambig.samples.length, 2);
  });

  it('reproduces Video_Project_57 DOLFUT 25V trade (+3.80 pts, +R$ 4.750, MEP +7.80, MEN -3.70) even when workspace defaults to WDO', () => {
    const t0 = 1_760_000_000_000;
    const res = reconstructTradeFromBundle({
      bundleId: 57,
      side: 'VENDA',
      startedMs: t0,
      closedMs: t0 + 11_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO', // Workspace defaulted to WDO while trader operated DOLFUT!
      rdBeforeValues: [0, 0, 0],
      rdAfterValues: [4636.38, 4636.38, 4636.38],
      qtdSamples: [
        { tsMs: t0 + 50, qty: 25, side: 'VENDA' },
        { tsMs: t0 + 5000, qty: 25, side: 'VENDA' },
        { tsMs: t0 + 10900, qty: 25, side: 'VENDA' },
      ],
      medioSamples: [
        { tsMs: t0 + 50, value: 5042.8 },
        { tsMs: t0 + 5000, value: 5042.8 },
      ],
      resAbertoSamples: [
        { tsMs: t0 + 1500, value: -4625.0 }, // MEN -3.70 pts on DOL (25 * 50 * -3.70 = -4625)
        { tsMs: t0 + 6000, value: 9750.0 },  // MEP +7.80 pts on DOL (25 * 50 * +7.80 = +9750)
        { tsMs: t0 + 10800, value: 4750.0 }, // Exit +3.80 pts on DOL (25 * 50 * +3.80 = +4750)
      ],
      ultimoSamples: [
        { tsMs: t0 + 50, value: 5042.8 },
        { tsMs: t0 + 1500, value: 5046.5 }, // +3.70 against short -> MEN -3.70
        { tsMs: t0 + 6000, value: 5035.0 }, // -7.80 in favor of short -> MEP +7.80
        { tsMs: t0 + 10800, value: 5039.0 }, // exit at 5039.0 -> +3.80 pts
      ],
      workspace: WDO_WORKSPACE,
      mode: 'TREINO',
      activeOpKey: 'EXAUSTAO_LOTAO',
      activeOperacional: null,
      extraTranscript: [{ time: '09:00:40', role: 'trader', text: 'Exaustão de lotão no dólar cheio, vendi 25.' }],
    });

    assert.ok(res.draft);
    assert.equal(res.draft.corretora?.ativo_base, 'DOL');
    assert.equal(res.draft.corretora?.qtd, 25);
    assert.equal(res.draft.corretora?.res_bruto, 4750);
    assert.equal(res.draft.corretora?.res_pontos, 3.8);
    assert.equal(res.draft.ficha?.mep, 7.8);
    assert.equal(res.draft.ficha?.men, -3.7);
    assert.ok((res.draft.live_transcript ?? []).some((t) => t.text.includes('Exaustão de lotão')));
  });

  it('cross-validates OCR qtd and res_aberto outliers against RTD ULT + medio before computing MEP/MEN', () => {
    const t0 = 1_760_000_050_000;
    const res = reconstructTradeFromBundle({
      bundleId: 88,
      side: 'VENDA',
      startedMs: t0,
      closedMs: t0 + 8_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0, 0],
      rdAfterValues: [150.91, 150.91, 150.91], // +R$160 gross (2V * +8.00 pts) - R$9.09 fee
      qtdSamples: [
        { tsMs: t0 + 50, qty: 2, side: 'VENDA' },
        { tsMs: t0 + 3000, qty: 1, side: 'VENDA' }, // OCR glitch: dropped to 1 while RA = +160 at +8.00 pts (true qty = 2!)
        { tsMs: t0 + 7900, qty: 2, side: 'VENDA' },
      ],
      medioSamples: [
        { tsMs: t0 + 50, value: 5060.0 },
        { tsMs: t0 + 3000, value: 5060.0 },
      ],
      resAbertoSamples: [
        { tsMs: t0 + 1000, value: 40.0 },   // +2 pts * 2 * 10 = +40 (valid)
        { tsMs: t0 + 3000, value: 160.0 },  // +8 pts * 2 * 10 = +160 (valid)
        { tsMs: t0 + 5000, value: 2400.0 }, // bogus dropped-comma OCR spike!
      ],
      ultimoSamples: [],
      rtdTicksBySym: {
        WDOFUT_G_0: [
          { tsMs: t0 + 50, ult: 5060.0 },
          { tsMs: t0 + 1000, ult: 5058.0 },
          { tsMs: t0 + 2200, ult: 5062.0 }, // sub-second adverse wick: MEN -2.00
          { tsMs: t0 + 3000, ult: 5052.0 },
          { tsMs: t0 + 5000, ult: 5054.0 },
          { tsMs: t0 + 7900, ult: 5052.0 },
        ],
      },
      rtdEntrySnapshot: {
        WDOFUT_G_0: { symbol: 'WDOFUT_G_0', ult: 5060.0, ocp: 5059.5, ovd: 5060.0, ptax: null, aju: null, fec: null, agrSaldo: null, isReplay: true },
      },
      preferReplay: true,
      workspace: WDO_WORKSPACE,
      mode: 'TREINO',
      activeOpKey: 'CROSS_CHECK',
      activeOperacional: null,
    });

    assert.ok(res.draft);
    assert.equal(res.crossCheck.rtdSymbol, 'WDOFUT_G_0');
    assert.ok(res.crossCheck.raOutliersDropped >= 1);
    assert.equal(res.crossCheck.qtdCorrected, 1);
    assert.equal(res.draft.corretora?.qtd, 2);
    assert.equal(res.draft.ficha?.mep, 8);
    assert.equal(res.draft.ficha?.men, -2);
  });

  it('reconstructs exact ENTRY + ADD + PARTIAL legs crossing Boleta Médio identity with RTD ULT', () => {
    const t0 = 1_760_000_090_000;
    const res = reconstructTradeFromBundle({
      bundleId: 89,
      side: 'COMPRA',
      startedMs: t0,
      closedMs: t0 + 12_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0, 0, 0],
      rdAfterValues: [180, 180, 180],
      qtdSamples: [
        { tsMs: t0 + 50, qty: 2, side: 'COMPRA' },   // Entry 2C @ 5050.00
        { tsMs: t0 + 3000, qty: 4, side: 'COMPRA' }, // Add 2C @ 5054.00 -> Médio = 5052.00
        { tsMs: t0 + 7000, qty: 2, side: 'COMPRA' }, // Partial 2C @ 5056.00
      ],
      medioSamples: [
        { tsMs: t0 + 50, value: 5050.0 },
        { tsMs: t0 + 3140, value: 5052.0 },
      ],
      resAbertoSamples: [
        { tsMs: t0 + 1500, value: 40.0 },
        { tsMs: t0 + 5000, value: 160.0 },
      ],
      ultimoSamples: [],
      rtdTicksBySym: {
        WDOFUT_F_0: [
          { tsMs: t0 + 50, ult: 5050.0 },
          { tsMs: t0 + 3000, ult: 5054.0 },
          { tsMs: t0 + 7000, ult: 5056.0 },
          { tsMs: t0 + 11500, ult: 5056.5 },
        ],
      },
      preferReplay: false,
      workspace: WDO_WORKSPACE,
      mode: 'REGISTRO',
      activeOpKey: 'ESCALA',
      activeOperacional: null,
    });

    assert.ok(res.draft);
    assert.equal(res.crossCheck.entryLegs.length, 3);
    assert.equal(res.crossCheck.entryLegs[0].type, 'ENTRY');
    assert.equal(res.crossCheck.entryLegs[0].price, 5050);
    assert.equal(res.crossCheck.entryLegs[1].type, 'ADD');
    assert.equal(res.crossCheck.entryLegs[1].qtyDelta, 2);
    assert.equal(res.crossCheck.entryLegs[1].price, 5054);
    assert.equal(res.crossCheck.entryLegs[1].source, 'BOLETA_MEDIO');
    assert.equal(res.crossCheck.entryLegs[2].type, 'PARTIAL');
    assert.equal(res.crossCheck.entryLegs[2].qtyDelta, -2);
    assert.equal(res.crossCheck.entryLegs[2].price, 5056);
    assert.ok((res.draft.nota ?? '').includes('Pernas:'));
  });

  it('falls back to RTD OCP/OVD bid-ask midpoint when Boleta Médio and ULT are absent at entry', () => {
    const t0 = 1_760_000_120_000;
    const res = reconstructTradeFromBundle({
      bundleId: 90,
      side: 'COMPRA',
      startedMs: t0,
      closedMs: t0 + 5_000,
      ativo: 'WDOFUT',
      ativoBase: 'WDO',
      rdBeforeValues: [0],
      rdAfterValues: [50],
      qtdSamples: [{ tsMs: t0 + 50, qty: 1, side: 'COMPRA' }],
      medioSamples: [],
      resAbertoSamples: [{ tsMs: t0 + 2000, value: 50 }],
      ultimoSamples: [],
      rtdTicksBySym: {
        WDOFUT_F_0: [{ tsMs: t0 + 2000, ult: 5055.0 }],
      },
      rtdEntrySnapshot: {
        WDOFUT_F_0: { symbol: 'WDOFUT_F_0', ult: null, ocp: 5049.5, ovd: 5050.5, ptax: null, aju: null, fec: null, agrSaldo: null, isReplay: false },
      },
      preferReplay: false,
      workspace: WDO_WORKSPACE,
      mode: 'REGISTRO',
      activeOpKey: 'TESTE',
      activeOperacional: null,
    });

    assert.ok(res.draft);
    assert.equal(res.crossCheck.entryPriceSource, 'RTD_BID_ASK');
    assert.equal(res.crossCheck.entryLegs[0].price, 5050);
  });
});
