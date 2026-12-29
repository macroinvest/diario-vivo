import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDefaultMosaicLayout,
  computeQuadrantZoomTransform,
  inferReplayMosaicLayout,
  parseMosaicVideoLayout,
} from './mosaicPlayer';

test('buildDefaultMosaicLayout produces 1x1 1080p, 2x1 2560x720, and 2x2 2560x1440', () => {
  const one = buildDefaultMosaicLayout(1);
  assert.equal(one.width, 1920);
  assert.equal(one.height, 1080);
  assert.equal(one.quadrants.length, 1);

  const two = buildDefaultMosaicLayout(2);
  assert.equal(two.width, 2560);
  assert.equal(two.height, 720);
  assert.equal(two.quadrants.length, 2);
  assert.equal(two.quadrants[1].x, 0.5);

  const four = buildDefaultMosaicLayout(4);
  assert.equal(four.width, 2560);
  assert.equal(four.height, 1440);
  assert.equal(four.fps, 10);
  assert.equal(four.quadrants.length, 4);
  assert.deepEqual(
    four.quadrants.map((q) => [q.slot, q.x, q.y, q.w, q.h]),
    [
      [1, 0, 0, 0.5, 0.5],
      [2, 0.5, 0, 0.5, 0.5],
      [3, 0, 0.5, 0.5, 0.5],
      [4, 0.5, 0.5, 0.5, 0.5],
    ]
  );

  const lowPower = buildDefaultMosaicLayout(4, { lowPowerFallback: true });
  assert.equal(lowPower.width, 1920);
  assert.equal(lowPower.height, 1080);
  assert.equal(lowPower.fps, 8);
});

test('computeQuadrantZoomTransform computes exact 2x2 scale & translate offsets', () => {
  const layout = buildDefaultMosaicLayout(4);
  const all = computeQuadrantZoomTransform(layout, 'ALL');
  assert.equal(all.cssTransform, 'none');

  const q1 = computeQuadrantZoomTransform(layout, 1);
  assert.equal(q1.scaleX, 2);
  assert.equal(q1.scaleY, 2);
  assert.equal(q1.translateXPct, 0);
  assert.equal(q1.translateYPct, 0);

  const q4 = computeQuadrantZoomTransform(layout, 4);
  assert.equal(q4.scaleX, 2);
  assert.equal(q4.scaleY, 2);
  assert.equal(q4.translateXPct, -50);
  assert.equal(q4.translateYPct, -50);
  assert.equal(q4.cssTransform, 'scale(2.0000, 2.0000) translate(-50.0000%, -50.0000%)');
});

test('parseMosaicVideoLayout rejects malformed layouts and accepts valid sidecar JSON', () => {
  assert.equal(parseMosaicVideoLayout(null), null);
  assert.equal(parseMosaicVideoLayout({ width: 100, height: 100, quadrants: [] }), null);

  const valid = parseMosaicVideoLayout({
    width: 2560,
    height: 1440,
    fps: 10,
    gridCols: 2,
    gridRows: 2,
    quadrants: [
      { slot: 1, label: 'Gráfico WDO', x: 0, y: 0, w: 0.5, h: 0.5 },
      { slot: 2, label: 'Fluxo / Book', x: 0.5, y: 0, w: 0.5, h: 0.5 },
    ],
  });
  assert.ok(valid);
  assert.equal(valid.quadrants.length, 2);
  assert.equal(valid.quadrants[0].label, 'Gráfico WDO');
});

test('inferReplayMosaicLayout detects mosaic replays from filename or 1440p resolution', () => {
  const byName = inferReplayMosaicLayout({ fileName: '2026-04-01_WDO_MOSAIC_4telas.mp4' });
  assert.ok(byName);
  assert.equal(byName.quadrants.length, 4);

  const single = inferReplayMosaicLayout({ fileName: 'trade_T1.webm', resolution: '1920x1080', screenCount: 1 });
  assert.equal(single, null);
});
