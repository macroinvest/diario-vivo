import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  countActiveSensorRois,
  defaultSensorSlots,
  findBoletaRoi,
  getBoletaCalibrationSummary,
  normalizeRectFromDrag,
  normalizeSensorSlots,
} from './sensorRoi.ts';

describe('sensorRoi', () => {
  it('returns 4 default enabled monitor slots with clean trading labels', () => {
    const slots = defaultSensorSlots();
    assert.equal(slots.length, 4);
    assert.deepEqual(
      slots.map((s) => s.slot),
      [1, 2, 3, 4]
    );
    assert.equal(slots[0].name, 'Gráfico');
    assert.equal(slots[1].name, 'SuperDOM');
    assert.equal(slots[2].name, 'Boleta / Posição');
    assert.equal(slots[3].name, 'Times & Trades');
    assert.ok(slots.every((s) => s.enabled && s.rois.length === 0));
  });

  it('normalizes drag coordinates in any direction, allows thin boleta rows, and rejects accidental clicks', () => {
    assert.equal(normalizeRectFromDrag(0.5, 0.5, 0.505, 0.503), null);

    // Exact Profit Pro Res. do Dia row: 163×18 on 1920×1080 ≈ 0.0849 × 0.0167
    const thinRow = normalizeRectFromDrag(0.2339, 0.4426, 0.3188, 0.4593);
    assert.ok(thinRow);
    assert.equal(thinRow.w, 0.0849);
    assert.equal(thinRow.h, 0.0167);

    const rect = normalizeRectFromDrag(0.8, 0.6, 0.2, 0.1);
    assert.deepEqual(rect, { x: 0.2, y: 0.1, w: 0.6, h: 0.5 });

    const clamped = normalizeRectFromDrag(-0.2, 1.4, 0.5, 0.5);
    assert.deepEqual(clamped, { x: 0, y: 0.5, w: 0.5, h: 0.5 });
  });

  it('normalizes persisted workspace slots and counts sensor vs privacy masks accurately', () => {
    const normalized = normalizeSensorSlots([
      {
        slot: 3,
        name: 'Boleta Profit',
        enabled: true,
        rois: [
          { id: 'r1', label: 'Contratos', kind: 'posicao', x: 0.1, y: 0.2, w: 0.3, h: 0.25 },
          { id: 'r2', label: 'Saldo', kind: 'privacidade', x: 0.7, y: 0.05, w: 0.5, h: 0.1 },
          { id: 'q1', label: 'Qtd', kind: 'qtd', x: 0.23, y: 0.4, w: 0.087, h: 0.023 },
          { id: 'ra1', label: 'Res. Aberto', kind: 'res_aberto', x: 0.23, y: 0.424, w: 0.087, h: 0.021 },
          { id: 'rd1', label: 'Res. do Dia', kind: 'res_dia', x: 0.23, y: 0.443, w: 0.085, h: 0.017 },
        ],
      },
      {
        slot: 2,
        name: 'DOM Oculto',
        enabled: false,
        rois: [{ id: 'r3', label: 'DOM', kind: 'superdom', x: 0.1, y: 0.1, w: 0.2, h: 0.3 }],
      },
    ]);

    assert.equal(normalized.length, 4);
    assert.equal(normalized[0].name, 'Gráfico');
    assert.equal(normalized[2].name, 'Boleta Profit');
    // Width clamped so x + w <= 1
    assert.equal(normalized[2].rois[1].x, 0.7);
    assert.equal(normalized[2].rois[1].w, 0.3);

    const counts = countActiveSensorRois(normalized);
    assert.deepEqual(counts, { sensorCount: 5, privacyCount: 1 });

    const cal = getBoletaCalibrationSummary(normalized);
    assert.equal(cal.configured, 3);
    assert.equal(cal.hasQtd, true);
    assert.equal(cal.hasResAberto, true);
    assert.equal(cal.hasResDia, true);
    assert.deepEqual(cal.missing, ['medio', 'bid_ask']);
  });

  it('finds saved boleta ROIs on disabled slots while preferring enabled slots when both have the kind', () => {
    const onlyDisabled = normalizeSensorSlots([
      {
        slot: 1,
        name: 'Principal Profit',
        enabled: false,
        rois: [
          { id: 'q1', label: 'Qtd', kind: 'qtd', x: 0.1, y: 0.2, w: 0.08, h: 0.02 },
          { id: 'm1', label: 'Médio', kind: 'medio', x: 0.1, y: 0.22, w: 0.08, h: 0.02 },
          { id: 'b1', label: 'Bid/Ask', kind: 'bid_ask', x: 0.1, y: 0.24, w: 0.08, h: 0.02 },
          { id: 'ra1', label: 'Res. Aberto', kind: 'res_aberto', x: 0.1, y: 0.26, w: 0.08, h: 0.02 },
          { id: 'rd1', label: 'Res. do Dia', kind: 'res_dia', x: 0.1, y: 0.28, w: 0.08, h: 0.02 },
        ],
      },
    ]);

    const foundDisabled = findBoletaRoi(onlyDisabled, 'qtd');
    assert.ok(foundDisabled);
    assert.equal(foundDisabled.slot.slot, 1);
    assert.equal(getBoletaCalibrationSummary(onlyDisabled).configured, 5);

    const withBoth = normalizeSensorSlots([
      onlyDisabled[0],
      {
        slot: 3,
        name: 'Boleta Ativa',
        enabled: true,
        rois: [{ id: 'q3', label: 'Qtd', kind: 'qtd', x: 0.5, y: 0.5, w: 0.08, h: 0.02 }],
      },
    ]);
    const preferred = findBoletaRoi(withBoth, 'qtd');
    assert.ok(preferred);
    assert.equal(preferred.slot.slot, 3);
  });

  it('tracks optional ultimo (LAST) ROI across any screen without altering core 5/5 boleta count', () => {
    const slots = normalizeSensorSlots([
      {
        slot: 1,
        name: 'Gráfico',
        enabled: true,
        rois: [{ id: 'u1', label: 'Último (Last)', kind: 'ultimo', x: 0.91, y: 0.32, w: 0.06, h: 0.025 }],
      },
      {
        slot: 3,
        name: 'Boleta',
        enabled: true,
        rois: [
          { id: 'q1', label: 'Qtd', kind: 'qtd', x: 0.1, y: 0.2, w: 0.08, h: 0.02 },
          { id: 'm1', label: 'Médio', kind: 'medio', x: 0.1, y: 0.22, w: 0.08, h: 0.02 },
          { id: 'b1', label: 'Bid/Ask', kind: 'bid_ask', x: 0.1, y: 0.24, w: 0.08, h: 0.02 },
          { id: 'ra1', label: 'Res. Aberto', kind: 'res_aberto', x: 0.1, y: 0.26, w: 0.08, h: 0.02 },
          { id: 'rd1', label: 'Res. do Dia', kind: 'res_dia', x: 0.1, y: 0.28, w: 0.08, h: 0.02 },
        ],
      },
    ]);

    const foundLast = findBoletaRoi(slots, 'ultimo');
    assert.ok(foundLast);
    assert.equal(foundLast.slot.slot, 1);
    assert.equal(foundLast.roi.kind, 'ultimo');

    const cal = getBoletaCalibrationSummary(slots);
    assert.equal(cal.configured, 5);
    assert.equal(cal.total, 5);
    assert.equal(cal.hasUltimo, true);
    assert.equal(cal.hasRelatorioOps, false);
    assert.deepEqual(cal.missing, []);
  });

  it('tracks optional relatorio_ops (REL) ROI for Camada 2 visual audit without altering core 5/5 count', () => {
    const slots = normalizeSensorSlots([
      {
        slot: 2,
        name: 'Relatório Profit',
        enabled: true,
        rois: [
          { id: 'rel1', label: 'Relatório Operações', kind: 'relatorio_ops', x: 0.05, y: 0.55, w: 0.9, h: 0.35 },
        ],
      },
      {
        slot: 3,
        name: 'Boleta',
        enabled: true,
        rois: [
          { id: 'q1', label: 'Qtd', kind: 'qtd', x: 0.1, y: 0.2, w: 0.08, h: 0.02 },
          { id: 'm1', label: 'Médio', kind: 'medio', x: 0.1, y: 0.22, w: 0.08, h: 0.02 },
          { id: 'b1', label: 'Bid/Ask', kind: 'bid_ask', x: 0.1, y: 0.24, w: 0.08, h: 0.02 },
          { id: 'ra1', label: 'Res. Aberto', kind: 'res_aberto', x: 0.1, y: 0.26, w: 0.08, h: 0.02 },
          { id: 'rd1', label: 'Res. do Dia', kind: 'res_dia', x: 0.1, y: 0.28, w: 0.08, h: 0.02 },
        ],
      },
    ]);

    const foundRel = findBoletaRoi(slots, 'relatorio_ops');
    assert.ok(foundRel);
    assert.equal(foundRel.slot.slot, 2);
    assert.equal(foundRel.roi.kind, 'relatorio_ops');

    const cal = getBoletaCalibrationSummary(slots);
    assert.equal(cal.configured, 5);
    assert.equal(cal.total, 5);
    assert.equal(cal.hasRelatorioOps, true);
    assert.deepEqual(cal.missing, []);
  });
});
