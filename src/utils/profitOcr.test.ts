import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeLumaStats,
  computeNormalizedGlyphMaskHash,
  computeRgbaSimilarityMae,
  detectPillSide,
  detectQtdOpenSignal,
  detectRedText,
  detectMissedScalpByResDia,
  isBoletaRowOccludedBuffer,
  isLikelyWhiteOccludedFrame,
  normPosRaw,
  parseBidAskText,
  parseMoneyOcr,
  parsePriceOcr,
  parsePriceToken,
  parseQtdText,
  isPlausiblePrice,
  resolveMatchedAssetForPrice,
  shiftBoletaRois,
  shouldRejectUnconfirmedOcrOpen,
  type RgbaBuffer,
} from './profitOcr.ts';
import type { SensorRoiRect } from '../types/diario.ts';

function makeSolidBuffer(width: number, height: number, r: number, g: number, b: number): RgbaBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = r;
    data[i + 1] = g;
    data[i + 2] = b;
    data[i + 3] = 255;
  }
  return { data, width, height };
}

describe('profitOcr', () => {
  it('normalizes rounded Profit Pro pill border noise around Qtd', () => {
    assert.equal(normPosRaw('C1C'), '1C');
    assert.equal(normPosRaw('C2V'), '2V');
    assert.equal(normPosRaw('1C|'), '1C');
    assert.equal(normPosRaw('1VI'), '1V');
    assert.equal(normPosRaw('1CC'), '1C');
    assert.equal(normPosRaw('IC'), '1C');
    assert.equal(normPosRaw('IV'), '1V');
    assert.equal(normPosRaw(' 3 v '), '3V');
  });

  it('parses Qtd states and restricts color-digit fallback strictly', () => {
    assert.deepEqual(parseQtdText('C2C'), { state: 'COMPRA', qty: 2, normalized: '2C' });
    assert.deepEqual(parseQtdText('5V|'), { state: 'VENDA', qty: 5, normalized: '5V' });
    assert.deepEqual(parseQtdText('0C'), { state: 'ZERADO', qty: 0, normalized: '0C' });
    assert.deepEqual(parseQtdText('-', { meanLuma: 40, p75: 35 }), { state: 'ZERADO', qty: 0, normalized: '-' });

    // Color+digit fallback allowed ONLY when opening
    const blocked = parseQtdText('2', { pillSide: 'COMPRA', allowColorDigit: false, diffRatio: 0.2, hasBaseline: true });
    assert.equal(blocked.state, 'UNKNOWN');
    const allowed = parseQtdText('2', { pillSide: 'COMPRA', allowColorDigit: true, diffRatio: 0.2, hasBaseline: true });
    assert.deepEqual(allowed, { state: 'COMPRA', qty: 2, normalized: '2C*' });
  });

  it('detects pill color side and red negative P&L text', () => {
    const green = makeSolidBuffer(10, 4, 25, 165, 65);
    const red = makeSolidBuffer(10, 4, 200, 45, 50);
    assert.equal(detectPillSide(green), 'COMPRA');
    assert.equal(detectPillSide(red), 'VENDA');
    assert.equal(detectRedText(red), true);
    assert.equal(detectRedText(green), false);
  });

  it('detects boleta occlusion from left OR right white-window overlap while ignoring colored pills', () => {
    const base = makeSolidBuffer(160, 24, 24, 28, 34);
    const tradeOpen = makeSolidBuffer(160, 24, 24, 28, 34);
    // Simulate colored pill changing ONLY on the right side (x >= 100)
    for (let y = 0; y < 24; y++) {
      for (let x = 100; x < 160; x++) {
        const idx = (y * 160 + x) * 4;
        tradeOpen.data[idx] = 20;
        tradeOpen.data[idx + 1] = 170;
        tradeOpen.data[idx + 2] = 70;
      }
    }
    const openCheck = isBoletaRowOccludedBuffer(tradeOpen, base);
    assert.equal(openCheck.occluded, false);
    assert.ok(openCheck.leftDiff < 0.05);

    // Simulate another window covering left 44%
    const covered = makeSolidBuffer(160, 24, 220, 220, 220);
    const covCheck = isBoletaRowOccludedBuffer(covered, base);
    assert.equal(covCheck.occluded, true);
    assert.ok(covCheck.leftDiff >= 0.38);

    // Simulate a white Chrome window sliding ONLY over the right 25% of Qtd ROI (left "Qtd" stays untouched)
    const rightChrome = makeSolidBuffer(160, 24, 24, 28, 34);
    for (let y = 0; y < 24; y++) {
      for (let x = 128; x < 160; x++) {
        const idx = (y * 160 + x) * 4;
        rightChrome.data[idx] = 248;
        rightChrome.data[idx + 1] = 250;
        rightChrome.data[idx + 2] = 252;
      }
    }
    const rightCov = isBoletaRowOccludedBuffer(rightChrome, base);
    assert.equal(rightCov.occluded, true);
    assert.equal(rightCov.leftDiff, 0);

    // Neighbor window grazing ONLY the outermost 12% right edge (x >= 142) must NOT freeze the boleta
    const edgeGraze = makeSolidBuffer(160, 24, 24, 28, 34);
    for (let y = 0; y < 24; y++) {
      for (let x = 142; x < 160; x++) {
        const idx = (y * 160 + x) * 4;
        edgeGraze.data[idx] = 250;
        edgeGraze.data[idx + 1] = 250;
        edgeGraze.data[idx + 2] = 250;
      }
    }
    assert.equal(isBoletaRowOccludedBuffer(edgeGraze, base).occluded, false);
  });

  it('recovers missed scalp from stable Δ Res. do Dia only after recent occlusion with no trade closed in between', () => {
    const recovered = detectMissedScalpByResDia({
      history: [
        { ms: 10_000, value: 0 },
        { ms: 13_000, value: 0 },
        { ms: 20_000, value: 177.28 },
        { ms: 23_000, value: 177.28 },
      ],
      lastTradeClosedMs: 5_000,
      lastOcclusionMs: 16_000,
      nowMs: 24_000,
    });
    assert.ok(recovered);
    assert.equal(recovered?.resDiaAntes, 0);
    assert.equal(recovered?.resDiaDepois, 177.28);
    assert.equal(recovered?.deltaResDia, 177.28);

    // Rejected if no occlusion occurred
    assert.equal(
      detectMissedScalpByResDia({
        history: [
          { ms: 10_000, value: 0 },
          { ms: 13_000, value: 0 },
          { ms: 20_000, value: 177.28 },
          { ms: 23_000, value: 177.28 },
        ],
        lastTradeClosedMs: 5_000,
        lastOcclusionMs: 0,
        nowMs: 24_000,
      }),
      null
    );

    // Rejected if a trade was already closed after the pre-jump baseline
    assert.equal(
      detectMissedScalpByResDia({
        history: [
          { ms: 10_000, value: 0 },
          { ms: 13_000, value: 0 },
          { ms: 20_000, value: 177.28 },
          { ms: 23_000, value: 177.28 },
        ],
        lastTradeClosedMs: 15_000,
        lastOcclusionMs: 16_000,
        nowMs: 24_000,
      }),
      null
    );

    // Rejected on noisy unstable OCR readings
    assert.equal(
      detectMissedScalpByResDia({
        history: [
          { ms: 10_000, value: 0 },
          { ms: 13_000, value: 0 },
          { ms: 20_000, value: 177.28 },
          { ms: 23_000, value: 120.0 },
        ],
        lastTradeClosedMs: 5_000,
        lastOcclusionMs: 16_000,
        nowMs: 24_000,
      }),
      null
    );
  });

  it('rejects unconfirmed flat->open reads when Médio is R$0/null and Res. Aberto is R$0/null', () => {
    // Phantom open while flat (Médio=R$0,00 -> null, Res. Aberto=R$0,00 -> 0)
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: null,
        resAberto: 0,
      }),
      true
    );
    // Phantom open when Chrome covers boleta (both null)
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: null,
        resAberto: null,
      }),
      true
    );
    // Real open with valid Médio (even if RA=0 on zero-fee broker) -> allowed immediately
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: 5042.25,
        resAberto: 0,
      }),
      false
    );
    // Real open with 1-frame Médio glitch but non-zero Res. Aberto (-R$19,55) -> allowed immediately
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: null,
        resAberto: -19.55,
      }),
      false
    );
    // Minimal setup with only Qtd ROI calibrated -> never blocked
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: false,
        hasResAbertoRoi: false,
        precoMedio: null,
        resAberto: null,
      }),
      false
    );
    // Replay entry at breakeven (Res. Aberto = 0.00, Médio missed 1 frame) WITH explicit C/V + colored pill -> allowed
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: null,
        resAberto: 0,
        hasExplicitQtdSide: true,
        pillSide: 'COMPRA',
      }),
      false
    );
    // Without explicit Qtd C/V + pill confirmation, Res. Aberto = 0 & Médio = null stays rejected
    assert.equal(
      shouldRejectUnconfirmedOcrOpen({
        hasMedioRoi: true,
        hasResAbertoRoi: true,
        precoMedio: null,
        resAberto: 0,
        hasExplicitQtdSide: false,
        pillSide: 'COMPRA',
      }),
      true
    );
  });

  it('parses PT-BR monetary values and uses red-text fallback when minus is lost', () => {
    assert.equal(parseMoneyOcr('R$ 87,73'), 87.73);
    assert.equal(parseMoneyOcr('R$ -103,64'), -103.64);
    assert.equal(parseMoneyOcr('R$ 1.245,50'), 1245.5);
    assert.equal(parseMoneyOcr('R$ 42,50', true), -42.5);
    assert.equal(parseMoneyOcr('R$ (18,00)'), -18);
    assert.equal(parseMoneyOcr('US$ -12.75'), -12.75);
    assert.equal(parseMoneyOcr('---'), null);
  });

  it('parses futures prices, guards plausibility, and splits Bid/Ask ranges', () => {
    assert.equal(parsePriceToken('5.668,25'), 5668.25);
    assert.equal(parsePriceToken('168.345'), 168345);
    assert.equal(parsePriceOcr('R$ $.668,00'), 5668);
    assert.equal(isPlausiblePrice(5.75, 'WDO'), false);
    assert.equal(isPlausiblePrice(68.33, 'WDO'), false);
    assert.equal(isPlausiblePrice(5668.5, 'WDO'), true);
    assert.equal(isPlausiblePrice(168345, 'WIN'), true);
    assert.equal(resolveMatchedAssetForPrice(129000, 'WDO', ['WDO', 'WIN']), 'WIN');
    assert.equal(resolveMatchedAssetForPrice(5668.5, 'WDO', ['WDO', 'WIN']), 'WDO');

    assert.deepEqual(parseBidAskText('Bid: 5.747,50  Ask: 5.748,00', 'WDO'), {
      bid: 5747.5,
      ask: 5748,
    });
  });

  it('auto-shifts sibling boleta ROIs by (dx, dy) while keeping context/privacy ROIs pinned', () => {
    const rois: SensorRoiRect[] = [
      { id: 'q', label: 'Qtd', kind: 'qtd', x: 0.2, y: 0.4, w: 0.1, h: 0.02 },
      { id: 'm', label: 'Médio', kind: 'medio', x: 0.2, y: 0.46, w: 0.1, h: 0.02 },
      { id: 'ra', label: 'Res. Aberto', kind: 'res_aberto', x: 0.2, y: 0.42, w: 0.1, h: 0.02 },
      { id: 'p', label: 'Privacidade', kind: 'privacidade', x: 0.5, y: 0.1, w: 0.1, h: 0.05 },
    ];
    const shifted = shiftBoletaRois(rois, 0.05, -0.1, 'q');
    assert.equal(shifted[0].x, 0.2); // excluded anchor
    assert.equal(shifted[1].x, 0.25);
    assert.equal(shifted[1].y, 0.36);
    assert.equal(shifted[2].x, 0.25);
    assert.equal(shifted[2].y, 0.32);
    assert.equal(shifted[3].x, 0.5); // privacy unchanged
    assert.equal(shifted[3].y, 0.1);
  });

  it('computes RGBA similarity MAE for pixel-verified monitor matching and detects open Qtd signals including neutral pills', () => {
    const darkFlat = makeSolidBuffer(140, 22, 30, 32, 36);
    const sameDark = makeSolidBuffer(140, 22, 32, 34, 38);
    const whiteMonitor = makeSolidBuffer(140, 22, 245, 245, 245);

    assert.ok(computeRgbaSimilarityMae(darkFlat, sameDark) < 5);
    assert.ok(computeRgbaSimilarityMae(darkFlat, whiteMonitor) > 180);

    // Wide row with only 2.37% changed pixels (exact Video_Project_42 '2 V' ratio!) must open with allowColorDigit=true
    const wideOpen = parseQtdText('2', {
      pillSide: 'COMPRA',
      allowColorDigit: true,
      diffRatio: 0.0237,
      hasBaseline: true,
      isWide: true,
    });
    assert.equal(wideOpen.state, 'COMPRA');
    assert.equal(wideOpen.qty, 2);
    assert.equal(wideOpen.normalized, '2C*');

    // Neutral monochrome digits (no green/red saturation) over dark baseline still trigger detectQtdOpenSignal
    const neutralOpen = makeSolidBuffer(140, 22, 30, 32, 36);
    for (let y = 5; y < 14; y++) {
      for (let x = 115; x < 120; x++) {
        const idx = (y * 140 + x) * 4;
        neutralOpen.data[idx] = 220;
        neutralOpen.data[idx + 1] = 220;
        neutralOpen.data[idx + 2] = 220;
      }
    }
    assert.equal(detectQtdOpenSignal(darkFlat, darkFlat).inPosition, false);
    assert.equal(detectQtdOpenSignal(neutralOpen, darkFlat).inPosition, true);
    // White window occlusion (>= 30% bright) must NOT trigger fake open
    assert.equal(detectQtdOpenSignal(whiteMonitor, darkFlat).inPosition, false);
  });

  it('flags white/light-gray occluded frames and null buffers without false positives on dark boleta rows', () => {
    const whiteOverlay = makeSolidBuffer(140, 22, 245, 245, 245);
    const darkBoleta = makeSolidBuffer(140, 22, 30, 32, 36);
    assert.equal(isLikelyWhiteOccludedFrame(null), true);
    assert.equal(isLikelyWhiteOccludedFrame(whiteOverlay), true);
    assert.equal(isLikelyWhiteOccludedFrame(darkBoleta), false);
  });

  it('computes O(n) histogram luma stats accurately and hashes glyph shapes identically on green vs red pills', () => {
    const buf = makeSolidBuffer(10, 10, 20, 20, 20);
    // Top 20% bright white (255), rest dark (20)
    for (let i = 0; i < 20 * 4; i += 4) {
      buf.data[i] = 255;
      buf.data[i + 1] = 255;
      buf.data[i + 2] = 255;
    }
    const stats = computeLumaStats(buf);
    assert.equal(stats.pmin, 20);
    assert.equal(stats.pmax, 255);
    assert.equal(stats.p75, 20);
    assert.equal(stats.p84, 255);
    assert.ok(Math.abs(stats.mean - 67) <= 1);

    const drawShape = (bgR: number, bgG: number, bgB: number, altShape: boolean): RgbaBuffer => {
      const b = makeSolidBuffer(40, 18, bgR, bgG, bgB);
      for (let y = 4; y < 14; y++) {
        for (let x = 10; x < 15; x++) {
          const idx = (y * 40 + x) * 4;
          b.data[idx] = 248;
          b.data[idx + 1] = 248;
          b.data[idx + 2] = 248;
        }
      }
      if (altShape) {
        for (let y = 4; y < 14; y++) {
          for (let x = 22; x < 28; x++) {
            const idx = (y * 40 + x) * 4;
            b.data[idx] = 248;
            b.data[idx + 1] = 248;
            b.data[idx + 2] = 248;
          }
        }
      }
      return b;
    };

    const greenPill = drawShape(22, 130, 62, false);
    const redPill = drawShape(165, 38, 42, false);
    const diffShape = drawShape(22, 130, 62, true);
    assert.equal(computeNormalizedGlyphMaskHash(greenPill), computeNormalizedGlyphMaskHash(redPill));
    assert.notEqual(computeNormalizedGlyphMaskHash(greenPill), computeNormalizedGlyphMaskHash(diffShape));
  });
});
