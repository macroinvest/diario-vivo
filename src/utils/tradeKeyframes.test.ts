import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  estimateKeyframeAuditTokens,
  minKeyframeDeltaForAsset,
  pickPreEntryFrame,
  selectBestAuditKeyframes,
  shouldUpdateExtremeKeyframe,
  type TradeKeyframe,
} from './tradeKeyframes.ts';

function mkFrame(
  moment: TradeKeyframe['moment'],
  capturedMs: number,
  pontos: number | null = null
): TradeKeyframe {
  return {
    id: `${moment}_${capturedMs}`,
    moment,
    label: moment,
    capturedAt: '2026-12-24T10:00:00',
    capturedMs,
    elapsedSec: Math.round((capturedMs - 10_000) / 1000),
    pontos,
    resultadoAberto: null,
    imageDataUrl: 'data:image/jpeg;base64,AAA',
  };
}

describe('tradeKeyframes', () => {
  it('picks a pre-entry frame captured at least 4s before entry', () => {
    const buf = [
      { ms: 1000, capturedAt: 't1', imageDataUrl: 'f1' },
      { ms: 6000, capturedAt: 't2', imageDataUrl: 'f2' },
      { ms: 9000, capturedAt: 't3', imageDataUrl: 'f3' },
    ];
    assert.equal(pickPreEntryFrame(buf, 11000, 4000)?.imageDataUrl, 'f2');
    assert.equal(pickPreEntryFrame(buf, 3000, 4000)?.imageDataUrl, 'f1');
    assert.equal(pickPreEntryFrame([], 11000, 4000), null);
  });

  it('updates MEP/MEN extremes only when meaningful delta and cooldown interval are reached', () => {
    assert.equal(shouldUpdateExtremeKeyframe('MEP', null, 0.5), true);
    assert.equal(shouldUpdateExtremeKeyframe('MEP', null, 0), false);
    assert.equal(shouldUpdateExtremeKeyframe('MEP', 1.0, 1.1), false);
    assert.equal(shouldUpdateExtremeKeyframe('MEP', 1.0, 1.5), true);

    assert.equal(shouldUpdateExtremeKeyframe('MEN', null, -0.5), true);
    assert.equal(shouldUpdateExtremeKeyframe('MEN', null, 0), false);
    assert.equal(shouldUpdateExtremeKeyframe('MEN', -1.0, -1.1), false);
    assert.equal(shouldUpdateExtremeKeyframe('MEN', -1.0, -1.5), true);

    assert.equal(minKeyframeDeltaForAsset('WDOFUT'), 1.5);
    assert.equal(minKeyframeDeltaForAsset('WINFUT'), 30);
    // Blocked inside 2500ms cooldown even with large delta
    assert.equal(
      shouldUpdateExtremeKeyframe('MEP', 1.5, 4.0, 1.5, { lastSavedMs: 10_000, nowMs: 11_800, minIntervalMs: 2500 }),
      false
    );
    // Allowed once cooldown elapses and delta >= 1.5
    assert.equal(
      shouldUpdateExtremeKeyframe('MEP', 1.5, 3.0, 1.5, { lastSavedMs: 10_000, nowMs: 12_600, minIntervalMs: 2500 }),
      true
    );
  });

  it('deduplicates moments, keeps strongest extremes, caps at 6, and sorts chronologically', () => {
    const all: TradeKeyframe[] = [
      mkFrame('PRE_ENTRADA', 5000),
      mkFrame('ENTRADA', 10000, 0),
      mkFrame('ENTRADA', 11000, 0.25),
      mkFrame('MEP', 20000, 1.5),
      mkFrame('MEP', 25000, 3.0),
      mkFrame('MEP', 30000, 2.0),
      mkFrame('MEN', 35000, -1.0),
      mkFrame('MEN', 40000, -2.5),
      mkFrame('ADICAO', 45000, -1.0),
      mkFrame('PARCIAL', 50000, 1.5),
      mkFrame('SAIDA', 60000, 2.5),
    ];

    const selected = selectBestAuditKeyframes(all, 6);
    assert.equal(selected.length, 6);
    // Priority drops ADICAO first when capping 7 -> 6
    assert.equal(selected.some((f) => f.moment === 'ADICAO'), false);
    // Keeps earliest ENTRADA
    assert.equal(selected.find((f) => f.moment === 'ENTRADA')?.capturedMs, 10000);
    // Keeps highest MEP and lowest MEN
    assert.equal(selected.find((f) => f.moment === 'MEP')?.pontos, 3.0);
    assert.equal(selected.find((f) => f.moment === 'MEN')?.pontos, -2.5);
    // Sorted chronologically
    for (let i = 1; i < selected.length; i++) {
      assert.ok(selected[i].capturedMs >= selected[i - 1].capturedMs);
    }
  });

  it('estimates compact token budget for 6-frame keyframe audits', () => {
    const est = estimateKeyframeAuditTokens(6, 400);
    assert.ok(est > 2000 && est < 3500, `Unexpected estimate: ${est}`);
  });
});
