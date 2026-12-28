import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateOpenProfitFeeCt,
  evaluateExitHesitation,
  inferLastPriceFromBoleta,
  pickPreEntryResDia,
  pickTickAlignedFallbackPrice,
  resolveLiveLastPrice,
  resolveTradeFinancials,
} from './profitFinancials.ts';
import type { Workspace } from '../types/diario.ts';

const WDO_WS_AUTO: Partial<Workspace> = {
  id: 'ws_b3',
  modo_custo: 'auto',
  ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
};

describe('profitFinancials', () => {
  it('infers exact P_Last from Medio and Res. Aberto without Bid/Ask spread error', () => {
    // 2 cts COMPRA WDO @ 5690.00, 1.5 pts gain => bruto = +30.00; half fee ~ 4.5455 -> RA = 30 - 4.55 = 25.45
    const pLast = inferLastPriceFromBoleta({
      curMedio: 5690.0,
      resAberto: 25.45,
      qty: 2,
      side: 'COMPRA',
      bid: 5691.0,
      ask: 5691.5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      feeCtHint: 50 / 11,
    });
    assert.equal(pLast, 5691.5);
  });

  it('autodetects Profit Pro embedded fee (~R$ 4.54/ct WDO) while open before partials', () => {
    // 1 ct COMPRA @ 5690.00, Last=5692.00 (+20 bruto), embedded 1-side fee = 2.27 -> RA = 17.73
    const feeCt = estimateOpenProfitFeeCt({
      resAberto: 17.73,
      qty: 1,
      medio: 5690.0,
      bid: 5691.5,
      ask: 5692.0,
      side: 'COMPRA',
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.ok(feeCt != null);
    assert.ok(Math.abs(feeCt - 4.54) < 0.05);
  });

  it('matches POC app.log WDO x5 trade using 2-layer Δ Res. do Dia resolution', () => {
    // Verified POC log: WDO VENDA x5 | +2.70 pts | Bruto=+135.00 | Cust=22.27 | Liq=+112.73
    const autoFin = resolveTradeFinancials({
      deltaResDia: 112.73,
      qtd: 5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [4.454, 4.454, 4.454],
    });
    assert.equal(autoFin.resBruto, 135);
    assert.equal(autoFin.custos, 22.27);
    assert.equal(autoFin.resLiquido, 112.73);
    assert.equal(autoFin.resPontos, 2.7);
    assert.equal(autoFin.custoFonte, 'AUTO_PROFIT');

    // Workspace forced cost mode ignores Profit's embedded fee and uses R$ 2.50/ct * 5 = R$ 12.50
    const wsMode = resolveTradeFinancials({
      deltaResDia: 112.73,
      qtd: 5,
      ativo: 'WDO',
      ws: { ...WDO_WS_AUTO, modo_custo: 'workspace' },
      openFeeSamples: [4.454, 4.454, 4.454],
    });
    assert.equal(wsMode.resBruto, 135);
    assert.equal(wsMode.custos, 12.5);
    assert.equal(wsMode.resLiquido, 122.5);
    assert.equal(wsMode.resPontos, 2.7);
    assert.equal(wsMode.custoFonte, 'WORKSPACE_FORCADO');
  });

  it('picks pre-entry Res. do Dia rollback >= 1.5s and applies >6s exit hesitation rule', () => {
    const picked = pickPreEntryResDia(
      [
        { ms: 1000, value: -10 },
        { ms: 2500, value: -10 },
        { ms: 3800, value: 5 },
      ],
      4000
    );
    assert.deepEqual(picked, { value: -10, source: 'FLAT_PRE_1.5S' });

    assert.equal(evaluateExitHesitation(10_000, 14_500), 'SAIDA_DECIDIDA_VOZ');
    assert.equal(evaluateExitHesitation(10_000, 16_500), 'HESITACAO_SAIDA');
    assert.equal(evaluateExitHesitation(null, 16_500), null);
  });

  it('discards noisy 6x-replay fee samples (e.g. 0.38/ct) so WDO 6V R$202.73 resolves to R$230 gross (+3.83 pts)', () => {
    // Exact Video_Project_14 bug: noisy openFeeSamples=[0.38] aliased 202.73 + 6*0.38 = 205 (+3.42 pts)
    // instead of real Profit fee 50/11 -> 202.73 + 27.27 = 230.00 (+3.83 pts).
    const noPrior = resolveTradeFinancials({
      deltaResDia: 202.73,
      qtd: 6,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [0.38],
    });
    assert.equal(noPrior.resBruto, 230);
    assert.equal(noPrior.custos, 27.27);
    assert.equal(noPrior.resLiquido, 202.73);
    assert.equal(noPrior.resPontos, 3.83);

    // Also when priorFeeCt is already learned (50/11) and 2 noisy samples occurred during volatile ticks
    const withPrior = resolveTradeFinancials({
      deltaResDia: 202.73,
      qtd: 6,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [0.38, 1.9],
      priorFeeCt: 50 / 11,
    });
    assert.equal(withPrior.resBruto, 230);
    assert.equal(withPrior.custos, 27.27);
    assert.equal(withPrior.resLiquido, 202.73);
    assert.equal(withPrior.resPontos, 3.83);

    // estimateOpenProfitFeeCt itself refuses to emit sub-floor WDO fee noise (~0.38/ct)
    const noisyEst = estimateOpenProfitFeeCt({
      resAberto: -0.57, // implies feeRt = 0.38/ct on 3 cts @ flat gross 0
      qty: 3,
      medio: 5080.0,
      bid: 5080.0,
      ask: 5080.0,
      side: 'VENDA',
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.equal(noisyEst, null);
  });

  it('infers exact P_Last on Trade 1 (without prior feeCtHint) on large lots and avoids off-tick .25 midpoints', () => {
    // 6 cts COMPRA @ 5076.00, Last = 5073.00 -> bruto = -180.00, embedded 1-side fee = 6 * 2.2727 = 13.64 -> RA = -193.64
    const pLast6 = inferLastPriceFromBoleta({
      curMedio: 5076.0,
      resAberto: -193.64,
      qty: 6,
      side: 'COMPRA',
      bid: 5073.0,
      ask: 5073.5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      feeCtHint: null,
    });
    assert.equal(pLast6, 5073.0);

    // Tick-aligned fallback never produces off-tick 5081.25 and rejects crossed auction books
    assert.equal(
      pickTickAlignedFallbackPrice({ bid: 5081.0, ask: 5081.5, side: 'COMPRA', ativo: 'WDO', ws: WDO_WS_AUTO }),
      5081.0
    );
    assert.equal(
      pickTickAlignedFallbackPrice({ bid: 5081.0, ask: 5081.5, side: 'VENDA', ativo: 'WDO', ws: WDO_WS_AUTO }),
      5081.5
    );
    assert.equal(
      pickTickAlignedFallbackPrice({ bid: 5351.0, ask: 4949.0, side: 'COMPRA', ativo: 'WDO', ws: WDO_WS_AUTO }),
      null
    );
  });

  it('accepts +1 tick print above Ask (5043.00) but rejects 3-tick UI-desync spike (5044.00) on WDO 2V', () => {
    // Video_Project_17 frame 00:55: 2V @ 5042.25, Bid 5042.00 / Ask 5042.50
    // Real RA = -19.55 -> gross -15.00 -> 5043.00 (1 tick above Ask -> accepted!)
    const valid = inferLastPriceFromBoleta({
      curMedio: 5042.25,
      resAberto: -19.55,
      qty: 2,
      side: 'VENDA',
      bid: 5042.0,
      ask: 5042.5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      feeCtHint: 50 / 11,
    });
    assert.equal(valid, 5043.0);

    // 16ms UI repaint desync (RA = -39.55 while Qtd still 2V -> implies 5044.00, 3 ticks above Ask -> rejected!)
    const desynced = inferLastPriceFromBoleta({
      curMedio: 5042.25,
      resAberto: -39.55,
      qty: 2,
      side: 'VENDA',
      bid: 5042.0,
      ask: 5042.5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      feeCtHint: 50 / 11,
    });
    assert.equal(desynced, null);
  });

  it('cross-validates direct LAST ROI against boleta P_Last, Bid/Ask book, and tick grid', () => {
    // 1. Direct LAST and boleta agree -> DIRECT_CONFIRMED
    const confirmed = resolveLiveLastPrice({
      directLast: 5081.0,
      boletaLast: 5081.0,
      bid: 5081.0,
      ask: 5081.5,
      side: 'VENDA',
      refPrice: 5080.0,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(confirmed, { price: 5081.0, source: 'DIRECT_CONFIRMED' });

    // 2. Res. Aberto missed on this frame (boletaLast = null), direct LAST saves us from +0.50 Ask spread fallback!
    const directOnly = resolveLiveLastPrice({
      directLast: 5081.0,
      boletaLast: null,
      bid: 5081.0,
      ask: 5081.5,
      side: 'VENDA',
      refPrice: 5080.0,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(directOnly, { price: 5081.0, source: 'DIRECT_LAST' });

    // 3. Direct LAST OCR glitch off-tick (5081.33 on 0.50-tick WDO) -> rejected, falls back cleanly to boletaLast
    const offTickRejected = resolveLiveLastPrice({
      directLast: 5081.33,
      boletaLast: 5081.0,
      bid: 5081.0,
      ask: 5081.5,
      side: 'VENDA',
      refPrice: 5080.0,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(offTickRejected, { price: 5081.0, source: 'BOLETA_INFERRED' });

    // 4. Direct LAST OCR glitch far outside valid Bid/Ask book -> rejected, falls back to boletaLast
    const outOfBookRejected = resolveLiveLastPrice({
      directLast: 5098.0,
      boletaLast: 5081.0,
      bid: 5081.0,
      ask: 5081.5,
      side: 'VENDA',
      refPrice: 5080.0,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(outOfBookRejected, { price: 5081.0, source: 'BOLETA_INFERRED' });

    // 5. No LAST ROI configured -> identical boleta behavior
    const noDirect = resolveLiveLastPrice({
      directLast: null,
      boletaLast: 5081.5,
      bid: 5081.0,
      ask: 5081.5,
      side: 'COMPRA',
      refPrice: 5080.0,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(noDirect, { price: 5081.5, source: 'BOLETA_INFERRED' });

    // 6. estimateOpenProfitFeeCt uses directLast directly without Bid/Ask spread ambiguity
    const feeFromDirect = estimateOpenProfitFeeCt({
      resAberto: 25.45, // 2 cts COMPRA @ 5690, Last = 5691.5 -> bruto 30.00, 1-side fee = 4.55 -> rt = 4.55/ct
      qty: 2,
      medio: 5690.0,
      directLast: 5691.5,
      bid: 5691.0,
      ask: 5691.5,
      side: 'COMPRA',
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.ok(feeFromDirect != null);
    assert.ok(Math.abs(feeFromDirect - 4.55) < 0.05);

    // 7. Fast 1-tick LAST print outside lagging Bid/Ask (Video_Project_21 Trade 2) MUST be preserved
    const fastTick = resolveLiveLastPrice({
      directLast: 5034.0,
      boletaLast: 5035.0,
      bid: 5034.5,
      ask: 5035.0,
      side: 'VENDA',
      refPrice: 5038.33,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(fastTick, { price: 5034.0, source: 'DIRECT_LAST' });

    // 8. Trusted RTD directLast (directTrusted: true) passes through even on fast multi-tick sweep
    const rtdSweep = resolveLiveLastPrice({
      directLast: 5033.0,
      directTrusted: true,
      boletaLast: 5035.5,
      bid: 5035.0,
      ask: 5035.5,
      side: 'VENDA',
      refPrice: 5038.33,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(rtdSweep, { price: 5033.0, source: 'DIRECT_LAST' });
  });

  it('prefers exact Profit default fee (50/11) over loose lagging sensor guess on Video_Project_21 Trade 1 (8V -> R$410, +5.13 pts)', () => {
    const fin = resolveTradeFinancials({
      deltaResDia: 373.64,
      qtd: 8,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      sensorBruto: 385, // lagging last open frame before close (would loosely snap to R$395 @ 2.67/ct)
      openFeeSamples: [],
      priorFeeCt: null,
    });
    assert.equal(fin.resBruto, 410);
    assert.equal(fin.custos, 36.36);
    assert.equal(fin.resLiquido, 373.64);
    assert.equal(fin.resPontos, 5.13);
    assert.equal(fin.feeDetectSource, 'DEFAULT_FEE_SNAP');
  });

  it('isolates back-to-back trade Res. do Dia baseline and rejects stale entry-frame cross-screen LAST (Video_Project_24 Trade 2)', () => {
    // Trade 1 closed at t=51_800ms with Res. Dia = +106.37; Trade 2 opened 1.1s later at t=52_900ms.
    // Must NEVER reach back before minValidMs (51_800ms) to pick pre-Trade-1 0.00!
    const picked = pickPreEntryResDia(
      [
        { ms: 49_000, value: 0 },
        { ms: 51_800, value: 106.37 },
      ],
      52_900,
      51_800
    );
    assert.deepEqual(picked, { value: 106.37, source: 'FLAT_RECENT' });

    // Even when minValidMs is omitted and both samples are within 1.5s, must pick the LATEST sample (not index 0)
    const pickedRecent = pickPreEntryResDia(
      [
        { ms: 51_600, value: 0 },
        { ms: 52_000, value: 106.37 },
      ],
      52_900
    );
    assert.deepEqual(pickedRecent, { value: 106.37, source: 'FLAT_RECENT' });

    // With isolated res_dia_antes = 106.37 and res_dia_depois = 273.64 -> delta = +167.27 (5V WDO -> EXACT R$190, +3.80 pts!)
    const fin = resolveTradeFinancials({
      deltaResDia: Number((273.64 - 106.37).toFixed(2)),
      qtd: 5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      priorFeeCt: 50 / 11,
    });
    assert.equal(fin.resBruto, 190);
    assert.equal(fin.custos, 22.73);
    assert.equal(fin.resLiquido, 167.27);
    assert.equal(fin.resPontos, 3.8);

    // Entry frame of Trade 2: Médio=5039.25, boletaLast=5039.00, Bid/Ask missed (null),
    // stale cross-screen LAST OCR reads 5041.00 (from Trade 1!). Must pick boletaLast 5039.00!
    const resolvedEntry = resolveLiveLastPrice({
      directLast: 5041.0,
      directTrusted: false,
      boletaLast: 5039.0,
      bid: null,
      ask: null,
      side: 'VENDA',
      refPrice: 5039.25,
      lastValidPrice: null,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
    });
    assert.deepEqual(resolvedEntry, { price: 5039.0, source: 'BOLETA_INFERRED' });
  });

  it('recovers missed fast contract from Δ Res. do Dia fee fingerprint on Video_Project_25 Trade 1 (6V -> 7V, R$425, +6.07 pts) without altering exact trades', () => {
    // Video_Project_25 Trade 1: Profit had 7V (Bruto R$425.00, Custos R$31.81, Líquido R$393.19, +6.07 pts).
    // OCR missed 1 fast scale-in+partial and reported 6V: 393.19 + 6*(50/11) = 420.46 (broken R$0.46 error!)
    // while 393.19 + 7*(50/11) = 425.01 (exact R$0.008 hit!) -> uniquely recovers 7V!
    const recovered = resolveTradeFinancials({
      deltaResDia: 393.19,
      qtd: 6,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [50 / 11, 50 / 11],
      priorFeeCt: null,
    });
    assert.equal(recovered.qtd, 7);
    assert.equal(recovered.resBruto, 425);
    assert.equal(recovered.custos, 31.81);
    assert.equal(recovered.resLiquido, 393.19);
    assert.equal(recovered.resPontos, 6.07);
    assert.equal(recovered.feeDetectSource, 'FEE_RECOVERED_QTD');

    // Exact trades (Trade 2: 2V, +70.91 -> +80.00; Trade 3: 2V, -4.09 -> +5.00) must NOT change qtd!
    const trade2 = resolveTradeFinancials({
      deltaResDia: 70.91,
      qtd: 2,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      priorFeeCt: 50 / 11,
    });
    assert.equal(trade2.qtd, 2);
    assert.equal(trade2.resBruto, 80);
    assert.equal(trade2.resPontos, 4);

    // Zero-fee broker (exact R$420.00) must NEVER alter qtd!
    const zeroFee = resolveTradeFinancials({
      deltaResDia: 420.0,
      qtd: 6,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      priorFeeCt: 50 / 11,
    });
    assert.equal(zeroFee.qtd, 6);
    assert.equal(zeroFee.resBruto, 420);
  });

  it('rejects noisy single OPEN_RA sample drifting near wrong fee tier when 50/11 hits exact cent grid (Video_Project_48 Trade 1)', () => {
    // 297.28 + 5*(50/11) = 320.007 (err 0.007!) whereas 297.28 + 5*2.50 = 309.78 (err 0.22!)
    // Even if 1 noisy OCR frame yields openFeeSamples=[2.54], it must snap to 50/11 -> R$320.00 (+6.40 pts).
    const fin = resolveTradeFinancials({
      deltaResDia: 297.28,
      qtd: 5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [2.54],
      priorFeeCt: null,
    });
    assert.equal(fin.resBruto, 320);
    assert.equal(fin.resLiquido, 297.28);
    assert.equal(fin.resPontos, 6.4);
    assert.equal(fin.feeDetectSource, 'DEFAULT_FEE_SNAP');

    // Genuine 2.50 broker fee where 297.50 + 5*2.50 = 310.00 (exact err 0.00) MUST still be honored!
    const genuine = resolveTradeFinancials({
      deltaResDia: 297.5,
      qtd: 5,
      ativo: 'WDO',
      ws: WDO_WS_AUTO,
      openFeeSamples: [2.5],
      priorFeeCt: null,
    });
    assert.equal(genuine.resBruto, 310);
    assert.equal(genuine.resPontos, 6.2);
  });
});



