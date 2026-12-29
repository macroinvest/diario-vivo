/**
 * Dynamic multi-monitor mosaic layout & Replay Player quadrant zoom utilities.
 * Supports 1x1 (1080p), 2x1 (2560x720), and 2x2 (2560x1440 / 1920x1080) recordings
 * produced by the native Windows D3D11 + Media Foundation GOP ring engine.
 */

export interface MosaicQuadrantRect {
  slot: 1 | 2 | 3 | 4;
  label: string;
  /** Normalized [0..1] bounding box inside the composite video frame. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Optional physical monitor resolution captured into this quadrant. */
  sourceWidth?: number;
  sourceHeight?: number;
}

export interface MosaicVideoLayout {
  width: number;
  height: number;
  fps: number;
  gridCols: number;
  gridRows: number;
  quadrants: MosaicQuadrantRect[];
}

export type MosaicZoomTarget = 'ALL' | 1 | 2 | 3 | 4;

/**
 * Builds the canonical mosaic canvas dimensions and normalized quadrant rectangles
 * for 1 to 4 monitors (2560x1440 @ 10 FPS on hardware MFT, 1920x1080 @ 8 FPS on legacy CPU fallback).
 */
export function buildDefaultMosaicLayout(
  screenCount: number,
  options?: { lowPowerFallback?: boolean; labels?: Partial<Record<1 | 2 | 3 | 4, string>> }
): MosaicVideoLayout {
  const count = Math.max(1, Math.min(4, Math.round(screenCount || 1)));
  const lowPower = Boolean(options?.lowPowerFallback);
  const labelFor = (slot: 1 | 2 | 3 | 4) => options?.labels?.[slot]?.trim() || `Tela ${slot}`;

  if (count === 1) {
    return {
      width: lowPower ? 1280 : 1920,
      height: lowPower ? 720 : 1080,
      fps: lowPower ? 8 : 10,
      gridCols: 1,
      gridRows: 1,
      quadrants: [{ slot: 1, label: labelFor(1), x: 0, y: 0, w: 1, h: 1 }],
    };
  }

  if (count === 2) {
    return {
      width: lowPower ? 1920 : 2560,
      height: lowPower ? 540 : 720,
      fps: lowPower ? 8 : 10,
      gridCols: 2,
      gridRows: 1,
      quadrants: [
        { slot: 1, label: labelFor(1), x: 0, y: 0, w: 0.5, h: 1 },
        { slot: 2, label: labelFor(2), x: 0.5, y: 0, w: 0.5, h: 1 },
      ],
    };
  }

  const width = lowPower ? 1920 : 2560;
  const height = lowPower ? 1080 : 1440;
  const fps = lowPower ? 8 : 10;
  const slots: Array<1 | 2 | 3 | 4> = count === 3 ? [1, 2, 3] : [1, 2, 3, 4];
  const positions: Record<1 | 2 | 3 | 4, { x: number; y: number }> = {
    1: { x: 0, y: 0 },
    2: { x: 0.5, y: 0 },
    3: { x: 0, y: 0.5 },
    4: { x: 0.5, y: 0.5 },
  };

  return {
    width,
    height,
    fps,
    gridCols: 2,
    gridRows: 2,
    quadrants: slots.map((slot) => ({
      slot,
      label: labelFor(slot),
      x: positions[slot].x,
      y: positions[slot].y,
      w: 0.5,
      h: 0.5,
    })),
  };
}

/**
 * Validates and normalizes an untrusted MosaicVideoLayout loaded from a `.layout.json` sidecar.
 */
export function parseMosaicVideoLayout(raw: unknown): MosaicVideoLayout | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const width = Number(obj.width);
  const height = Number(obj.height);
  const fps = Number(obj.fps || 10);
  const gridCols = Number(obj.gridCols || 2);
  const gridRows = Number(obj.gridRows || 2);
  if (!Number.isFinite(width) || width < 320 || !Number.isFinite(height) || height < 240) {
    return null;
  }
  const rawQuads = Array.isArray(obj.quadrants) ? obj.quadrants : [];
  const quadrants: MosaicQuadrantRect[] = [];
  for (const item of rawQuads) {
    if (!item || typeof item !== 'object') continue;
    const q = item as Record<string, unknown>;
    const slotNum = Number(q.slot);
    if (slotNum !== 1 && slotNum !== 2 && slotNum !== 3 && slotNum !== 4) continue;
    const x = Number(q.x);
    const y = Number(q.y);
    const w = Number(q.w);
    const h = Number(q.h);
    if (![x, y, w, h].every((v) => Number.isFinite(v))) continue;
    if (w <= 0.05 || w > 1.001 || h <= 0.05 || h > 1.001) continue;
    if (x < -0.001 || y < -0.001 || x + w > 1.005 || y + h > 1.005) continue;
    quadrants.push({
      slot: slotNum,
      label: typeof q.label === 'string' && q.label.trim() ? q.label.trim().slice(0, 48) : `Tela ${slotNum}`,
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      w: Math.max(0.05, Math.min(1, w)),
      h: Math.max(0.05, Math.min(1, h)),
      sourceWidth: Number.isFinite(Number(q.sourceWidth)) ? Number(q.sourceWidth) : undefined,
      sourceHeight: Number.isFinite(Number(q.sourceHeight)) ? Number(q.sourceHeight) : undefined,
    });
  }
  if (quadrants.length === 0) return null;
  return {
    width: Math.round(width),
    height: Math.round(height),
    fps: Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 10,
    gridCols: Number.isFinite(gridCols) && gridCols >= 1 ? Math.round(gridCols) : 2,
    gridRows: Number.isFinite(gridRows) && gridRows >= 1 ? Math.round(gridRows) : 2,
    quadrants,
  };
}

/**
 * Infers whether a single composite replay file is a 2x2 mosaic (by explicit sidecar layout,
 * filename convention `_MOSAIC_`, or resolution >= 2200x1200).
 */
export function inferReplayMosaicLayout(params: {
  explicitLayout?: MosaicVideoLayout | null;
  fileName?: string | null;
  resolution?: string | null;
  screenCount?: number | null;
}): MosaicVideoLayout | null {
  if (params.explicitLayout && params.explicitLayout.quadrants.length > 1) {
    return params.explicitLayout;
  }
  const name = String(params.fileName || '');
  const res = String(params.resolution || '');
  const isMosaicName = /mosaic|mosaico|4telas|2x2/i.test(name);
  const resMatch = /(\d{3,4})\s*[x×]\s*(\d{3,4})/i.exec(res);
  const resW = resMatch ? Number(resMatch[1]) : 0;
  const resH = resMatch ? Number(resMatch[2]) : 0;
  const count = params.screenCount ?? 0;

  if (count >= 2 && count <= 4) {
    return buildDefaultMosaicLayout(count, { lowPowerFallback: resW > 0 && resW <= 1920 });
  }
  if (isMosaicName || (resW >= 2400 && resH >= 1300)) {
    return buildDefaultMosaicLayout(4, { lowPowerFallback: resW > 0 && resW <= 1920 });
  }
  return null;
}

export interface QuadrantZoomTransform {
  scaleX: number;
  scaleY: number;
  translateXPct: number;
  translateYPct: number;
  cssTransform: string;
  aspectRatio: number;
}

/**
 * Computes the exact CSS transform (with `transform-origin: 0 0`) to zoom a single `<video>`
 * element cleanly into one quadrant of a composite mosaic video with zero re-encoding.
 */
export function computeQuadrantZoomTransform(
  layout: MosaicVideoLayout | null,
  target: MosaicZoomTarget
): QuadrantZoomTransform {
  if (!layout || target === 'ALL') {
    const ar = layout && layout.height > 0 ? layout.width / layout.height : 16 / 9;
    return {
      scaleX: 1,
      scaleY: 1,
      translateXPct: 0,
      translateYPct: 0,
      cssTransform: 'none',
      aspectRatio: ar,
    };
  }

  const quad = layout.quadrants.find((q) => q.slot === target);
  if (!quad) {
    return computeQuadrantZoomTransform(layout, 'ALL');
  }

  const scaleX = 1 / quad.w;
  const scaleY = 1 / quad.h;
  const translateXPct = quad.x === 0 ? 0 : -quad.x * 100;
  const translateYPct = quad.y === 0 ? 0 : -quad.y * 100;
  const quadW = layout.width * quad.w;
  const quadH = layout.height * quad.h;
  const aspectRatio = quadH > 0 ? quadW / quadH : 16 / 9;

  return {
    scaleX,
    scaleY,
    translateXPct,
    translateYPct,
    // With transform-origin: 0 0, scale() then translate() shifts the element in its own unscaled coordinate space
    cssTransform: `scale(${scaleX.toFixed(4)}, ${scaleY.toFixed(4)}) translate(${translateXPct.toFixed(4)}%, ${translateYPct.toFixed(4)}%)`,
    aspectRatio,
  };
}
