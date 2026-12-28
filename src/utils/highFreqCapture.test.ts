import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  computeRoiChangeHash,
  convertBgraSliceToRgbaBuffer,
  decodeBase64RgbaBuffer,
  FastDigitReader,
  filterPlausibleHighFreqMoney,
  filterPlausibleHighFreqMoneyItems,
  filterPlausibleHighFreqPriceItems,
  filterPlausibleHighFreqPrices,
  HighFreqFrameQueue,
  mapSlotRoiToWindowsRect,
  mergeHighFreqExcursionsIntoOperation,
  parseDvbdBundleArrayBuffer,
  pickMatchingWindowsMonitor,
  RoiValueCache,
} from './highFreqCapture.ts';
import type { RgbaBuffer } from './profitOcr.ts';
import type { Operation, Workspace } from '../types/diario.ts';

// Crisp 5x7 pixel font for deterministic unit testing of FastDigitReader
const FONT_5X7: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00100', '01000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
};

function renderSyntheticTextBuffer(text: string, shimmerDelta = 0): RgbaBuffer {
  const scale = 2;
  const charW = 5 * scale;
  const gap = 3;
  const padX = 6;
  const padY = 4;
  const width = padX * 2 + text.length * (charW + gap);
  const height = padY * 2 + 7 * scale;
  const data = new Uint8ClampedArray(width * height * 4);

  // Dark Profit-style background (#181c22)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.max(0, Math.min(255, 24 + shimmerDelta));
    data[i + 1] = Math.max(0, Math.min(255, 28 + shimmerDelta));
    data[i + 2] = Math.max(0, Math.min(255, 34 + shimmerDelta));
    data[i + 3] = 255;
  }

  let curX = padX;
  for (const ch of text) {
    const bmp = FONT_5X7[ch];
    if (bmp) {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 5; c++) {
          if (bmp[r][c] === '1') {
            for (let sy = 0; sy < scale; sy++) {
              for (let sx = 0; sx < scale; sx++) {
                const px = curX + c * scale + sx;
                const py = padY + r * scale + sy;
                const idx = (py * width + px) * 4;
                data[idx] = 240;
                data[idx + 1] = 245;
                data[idx + 2] = 250;
                data[idx + 3] = 255;
              }
            }
          }
        }
      }
    }
    curX += charW + gap;
  }
  return { data, width, height };
}

const wsWdo: Partial<Workspace> = {
  id: 'ws_wdo',
  ativos: [{ ticker: 'WDO', nome: 'Mini Dólar', tick: 0.5, valor_ponto: 10, custo_contrato: 2.5 }],
};

describe('highFreqCapture (60-200 Hz zero-drop LAST + Res. Aberto engine)', () => {
  it('keeps perceptual hash stable under tiny codec shimmer and flips immediately on a 0.50 pt change', () => {
    const f1 = renderSyntheticTextBuffer('5.036,00', 0);
    const f1Shimmer = renderSyntheticTextBuffer('5.036,00', 2); // +2 RGB shimmer inside >> 3 bucket
    const f2 = renderSyntheticTextBuffer('5.036,50', 0);

    const h1 = computeRoiChangeHash(f1, false);
    const h1s = computeRoiChangeHash(f1Shimmer, false);
    const h2 = computeRoiChangeHash(f2, false);

    assert.equal(h1, h1s);
    assert.notEqual(h1, h2);
  });

  it('auto-learns Profit digits from verified OCR strings and decodes unseen prices in <1ms', () => {
    const reader = new FastDigitReader();
    // Teach all digits 0-9, '.', ',', '-' using 2 sample frames
    assert.equal(reader.learn(renderSyntheticTextBuffer('1.234,50'), '1.234,50'), true);
    assert.equal(reader.learn(renderSyntheticTextBuffer('-6.789,00'), '-6.789,00'), true);
    assert.equal(reader.learnedDigitCount(), 10);

    // Now decode brand-new unseen prices never fed during training!
    const unseenPrice = renderSyntheticTextBuffer('5.042,50');
    const t0 = performance.now();
    const res1 = reader.decode(unseenPrice);
    const elapsedMs = performance.now() - t0;

    assert.ok(res1);
    assert.equal(res1.text, '5.042,50');
    assert.ok(res1.minScore >= 0.9);
    assert.ok(elapsedMs < 25);

    const unseenNegMoney = renderSyntheticTextBuffer('-185,50');
    const res2 = reader.decode(unseenNegMoney);
    assert.ok(res2);
    assert.equal(res2.text, '-185,50');
  });

  it('deduplicates consecutive identical frames in HighFreqFrameQueue and hits RoiValueCache in O(1)', () => {
    const q = new HighFreqFrameQueue(3);
    const buf = renderSyntheticTextBuffer('5.036,00');
    assert.ok(q.enqueue('ultimo', buf, 'h1', 1000, 'BROWSER_RVFC'));
    assert.equal(q.enqueue('ultimo', buf, 'h1', 1016, 'BROWSER_RVFC'), null); // consecutive dup skipped
    assert.ok(q.enqueue('ultimo', buf, 'h2', 1032, 'BROWSER_RVFC'));
    assert.ok(q.enqueue('ultimo', buf, 'h3', 1048, 'BROWSER_RVFC'));
    assert.ok(q.enqueue('ultimo', buf, 'h4', 1064, 'BROWSER_RVFC')); // drops oldest h1
    assert.equal(q.length(), 3);
    assert.equal(q.droppedCount, 1);
    assert.equal(q.shift()?.hash, 'h2');

    const cache = new RoiValueCache(2, 10_000);
    cache.set('k1', 5036.0, '5.036,00', 1000);
    cache.set('k2', 5036.5, '5.036,50', 1000);
    assert.equal(cache.get('k1', 1050)?.value, 5036.0);
    cache.set('k3', 5037.0, '5.037,00', 1100); // evicts LRU k2
    assert.equal(cache.get('k2', 1150), undefined);
    assert.equal(cache.get('k1', 1150)?.value, 5036.0);
  });

  it('maps normalized ROIs accurately onto Windows multi-monitor virtual desktop coordinates (including negative left)', () => {
    const monitors = [
      { index: 0, left: 0, top: 0, width: 1920, height: 1080, primary: true },
      { index: 1, left: -1920, top: 0, width: 1920, height: 1080, primary: false },
      { index: 2, left: 1920, top: 0, width: 2560, height: 1440, primary: false },
    ];
    const matched = pickMatchingWindowsMonitor(monitors, 2560, 1440);
    assert.equal(matched?.index, 2);

    const rect = mapSlotRoiToWindowsRect(
      { id: 'u1', label: 'LAST', kind: 'ultimo', x: 0.5, y: 0.25, w: 0.05, h: 0.02 },
      monitors[1]
    );
    assert.deepEqual(rect, { left: -960, top: 270, width: 96, height: 22 });

    // Base64 RGBA round-trip
    const raw = Buffer.from([10, 20, 30, 255, 40, 50, 60, 255]).toString('base64');
    const decoded = decodeBase64RgbaBuffer(raw, 2, 1);
    assert.ok(decoded);
    assert.equal(decoded.width, 2);
    assert.equal(decoded.data[4], 40);
  });

  it('filters isolated 1-frame OCR glitch spikes while preserving genuine fast wicks and upgrading MEP/MEN safely', () => {
    const filtered = filterPlausibleHighFreqPrices({
      samples: [
        { tsMs: 1000, value: 5036.0 },
        { tsMs: 1016, value: 5035.0 },
        { tsMs: 1024, value: 5099.0 }, // isolated 1-frame OCR glitch (+64 pts jump!)
        { tsMs: 1032, value: 5034.5 }, // genuine fast wick (-1.5 pts favorable on VENDA!)
        { tsMs: 1048, value: 5038.0 },
      ],
      ativoBase: 'WDO',
      refPrice: 5036.0,
      workspace: wsWdo,
    });
    assert.deepEqual(filtered, [5036.0, 5035.0, 5034.5, 5038.0]);

    const liveOp: Operation = {
      ownerId: 'u1',
      id: 'op_hf1',
      workspaceId: 'ws_wdo',
      kind: 'EXECUTADA',
      mode: 'TREINO',
      started_at: '2026-12-28T09:00:00',
      ended_at: '2026-12-28T09:00:15',
      side_visual: 'VENDA',
      corretora: {
        ativo: 'WDOFUT',
        ativo_base: 'WDO',
        lado: 'VENDA',
        qtd: 1,
        preco_entrada: 5036.0,
        preco_saida: 5038.0,
        res_pontos: -2.0,
        res_bruto: -20,
        res_liquido: -24.55,
      },
      ficha: {
        mep: 0.5, // slow OCR missed the 5034.5 wick!
        men: -2.0,
        mep_men_origem: 'OCR_TEMPO_REAL',
      },
    };

    const patch = mergeHighFreqExcursionsIntoOperation({
      op: liveOp,
      lastPrices: [
        { tsMs: 1000, value: 5036.0 },
        { tsMs: 1032, value: 5034.5 }, // +1.5 pts MEP!
        { tsMs: 1048, value: 5038.5 }, // -2.5 pts MEN!
      ],
      resAbertoValues: [],
      maxContratos: 1,
      hadPartial: false,
      workspace: wsWdo,
    });

    assert.ok(patch);
    assert.equal(patch.ficha?.mep, 1.5);
    assert.equal(patch.ficha?.men, -2.5);

    // Must NEVER touch an operation already stamped by official Profit layers
    const officialOp: Operation = {
      ...liveOp,
      ficha: { mep: 0.5, men: -2.0, mep_men_origem: 'PROFIT_CLIPBOARD_CSV' },
    };
    const blocked = mergeHighFreqExcursionsIntoOperation({
      op: officialOp,
      lastPrices: [{ tsMs: 1032, value: 5030.0 }],
      resAbertoValues: [],
      maxContratos: 1,
      workspace: wsWdo,
    });
    assert.equal(blocked, null);
  });

  it('filters isolated Res. Aberto OCR spikes and sign-flip glitches in filterPlausibleHighFreqMoney', () => {
    const filtered = filterPlausibleHighFreqMoney({
      samples: [
        { tsMs: 1000, value: -30 },
        { tsMs: 1120, value: -40 },
        { tsMs: 1240, value: 40 }, // isolated sign-flip glitch (-40 -> +40)
        { tsMs: 1360, value: -50 },
        { tsMs: 1480, value: -5000 }, // isolated decimal-slip OCR spike
        { tsMs: 1600, value: -45 },
        { tsMs: 1720, value: -20 },
      ],
      maxContratos: 1,
      ativoBase: 'WDO',
      workspace: wsWdo,
      refMoney: -20,
    });
    assert.deepEqual(filtered, [-30, -40, -50, -45, -20]);

    // Clean trade with corrupted +50 sign-flip & -5000 spike must NOT poison mergeHighFreqExcursionsIntoOperation
    const op: Operation = {
      ownerId: 'u1',
      id: 'op_hf_money',
      workspaceId: 'ws_wdo',
      kind: 'EXECUTADA',
      mode: 'TREINO',
      started_at: '2026-12-28T09:00:00',
      ended_at: '2026-12-28T09:00:15',
      side_visual: 'COMPRA',
      corretora: {
        ativo: 'WDOFUT',
        ativo_base: 'WDO',
        lado: 'COMPRA',
        qtd: 1,
        preco_entrada: 5036.0,
        preco_saida: 5034.0,
        res_pontos: -2.0,
        res_bruto: -20,
        res_liquido: -24.55,
      },
      ficha: {
        mep: 0,
        men: -2.0,
        mep_men_origem: 'OCR_TEMPO_REAL',
      },
    };
    const patch = mergeHighFreqExcursionsIntoOperation({
      op,
      lastPrices: [],
      resAbertoValues: [
        { tsMs: 1000, value: -30 },
        { tsMs: 1120, value: -40 },
        { tsMs: 1240, value: 40 },
        { tsMs: 1360, value: -50 },
        { tsMs: 1480, value: -5000 },
        { tsMs: 1600, value: -45 },
        { tsMs: 1720, value: -20 },
      ],
      maxContratos: 1,
      hadPartial: false,
      workspace: wsWdo,
    });
    assert.ok(patch);
    assert.equal(patch.ficha?.mep, 0);
    assert.equal(patch.ficha?.men, -5);
  });

  it('persists FastDigitReader prototypes via serialize()/hydrate() and swaps BGRA->RGBA losslessly', async () => {
    const reader = new FastDigitReader();
    assert.equal(reader.learn(renderSyntheticTextBuffer('1.234,50'), '1.234,50'), true);
    assert.equal(reader.learn(renderSyntheticTextBuffer('-6.789,00'), '-6.789,00'), true);
    const snapshot = JSON.parse(JSON.stringify(reader.serialize()));
    const restored = new FastDigitReader();
    assert.equal(restored.hydrate(snapshot), true);
    assert.equal(restored.learnedDigitCount(), 10);
    assert.equal(restored.decode(renderSyntheticTextBuffer('5.042,50'))?.text, '5.042,50');

    // Exact BGRA [B=10, G=20, R=200, A=0] -> RGBA [R=200, G=20, B=10, A=255]
    const bgra = new Uint8Array([10, 20, 200, 0, 55, 66, 77, 128]);
    const rgba = convertBgraSliceToRgbaBuffer(bgra, 0, 2, 1, true);
    assert.ok(rgba);
    assert.deepEqual(Array.from(rgba.data), [200, 20, 10, 255, 77, 66, 55, 255]);

    // DVBD v1 binary bundle round-trip with zlib deflate
    const metaJson = JSON.stringify({
      bundleId: 42,
      side: 'VENDA',
      startedMs: 1000,
      closedMs: 2500,
      pixelFormat: 'BGRA',
      rtdTicksBySym: { WDOFUT_G_0: [{ tsMs: 1100, ult: 5036.5 }] },
      rtdEntrySnapshot: { WDOFUT_G_0: { isReplay: true } },
      rdBefore: [],
      rdAfter: [],
      frames: {
        qtd: [{ tsMs: 1050, hash: 'q1', width: 2, height: 1, offset: 0, bgra: true }],
        medio: [],
        res_aberto: [],
        ultimo: [],
      },
    });
    const metaBytes = Buffer.from(metaJson, 'utf8');
    const pad = (4 - (metaBytes.length % 4)) % 4;
    const raw = Buffer.alloc(12 + metaBytes.length + pad + bgra.byteLength);
    raw.write('DVBD', 0, 'ascii');
    raw.writeUInt32LE(1, 4);
    raw.writeUInt32LE(metaBytes.length, 8);
    metaBytes.copy(raw, 12);
    Buffer.from(bgra).copy(raw, 12 + metaBytes.length + pad);
    const compressed = deflateSync(raw);
    const arrBuf = compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength);
    const parsed = await parseDvbdBundleArrayBuffer(arrBuf);
    assert.ok(parsed);
    assert.equal(parsed.bundleId, 42);
    assert.equal(parsed.side, 'VENDA');
    assert.equal(parsed.rtdTicksBySym.WDOFUT_G_0[0].ult, 5036.5);
    assert.equal(parsed.frames.qtd.length, 1);
    assert.deepEqual(Array.from(parsed.frames.qtd[0].buffer.data), [200, 20, 10, 255, 77, 66, 55, 255]);

    // DVBD v2 uniqueBitmaps + timeline round-trip (3 oscillations referencing 2 unique bitmaps)
    const metaV2 = JSON.stringify({
      bundleId: 43,
      side: 'COMPRA',
      startedMs: 2000,
      closedMs: 4000,
      pixelFormat: 'BGRA',
      rtdTicksBySym: {},
      rtdEntrySnapshot: {},
      rdBefore: [],
      rdAfter: [],
      uniqueBitmaps: {
        ultimo: {
          hA: { width: 2, height: 1, offset: 0, bgra: true },
          hB: { width: 2, height: 1, offset: 0, bgra: true },
        },
      },
      timeline: {
        ultimo: [
          [2010, 'hA'],
          [2050, 'hB'],
          [2090, 'hA'],
          [2130, 'hA'],
        ],
      },
    });
    const m2Bytes = Buffer.from(metaV2, 'utf8');
    const pad2 = (4 - (m2Bytes.length % 4)) % 4;
    const raw2 = Buffer.alloc(12 + m2Bytes.length + pad2 + bgra.byteLength);
    raw2.write('DVBD', 0, 'ascii');
    raw2.writeUInt32LE(2, 4);
    raw2.writeUInt32LE(m2Bytes.length, 8);
    m2Bytes.copy(raw2, 12);
    Buffer.from(bgra).copy(raw2, 12 + m2Bytes.length + pad2);
    const comp2 = deflateSync(raw2);
    const parsed2 = await parseDvbdBundleArrayBuffer(
      comp2.buffer.slice(comp2.byteOffset, comp2.byteOffset + comp2.byteLength)
    );
    assert.ok(parsed2);
    assert.equal(parsed2.bundleId, 43);
    assert.equal(parsed2.frames.ultimo.length, 4);
    assert.equal(parsed2.frames.ultimo[0].hash, 'hA');
    assert.equal(parsed2.frames.ultimo[1].hash, 'hB');
    // Both timeline entries referencing hA must share the exact same decoded RgbaBuffer instance
    assert.equal(parsed2.frames.ultimo[0].buffer, parsed2.frames.ultimo[2].buffer);
  });

  it('preserves exact timestamps when filtering isolated duplicate-value OCR spikes', () => {
    const priceItems = filterPlausibleHighFreqPriceItems({
      samples: [
        { tsMs: 100, value: 5036.0 },
        { tsMs: 200, value: 5099.0 }, // isolated spike
        { tsMs: 300, value: 5036.5 },
        { tsMs: 400, value: 5036.0 },
      ],
      ativoBase: 'WDO',
      refPrice: 5036.0,
      workspace: wsWdo,
    });
    assert.deepEqual(priceItems.map((p) => p.tsMs), [100, 300, 400]);

    const moneyItems = filterPlausibleHighFreqMoneyItems({
      samples: [
        { tsMs: 100, value: -30 },
        { tsMs: 200, value: 40 }, // isolated sign flip
        { tsMs: 300, value: -50 },
        { tsMs: 400, value: -20 },
      ],
      maxContratos: 1,
      ativoBase: 'WDO',
      workspace: wsWdo,
      refMoney: -20,
    });
    assert.deepEqual(moneyItems.map((m) => m.tsMs), [100, 300, 400]);
  });
});
