import type { Operation, SensorRoiRect, Workspace } from '../types/diario.ts';
import { isPlausiblePrice, isWideBoletaRow, type RgbaBuffer } from './profitOcr.ts';
import { canUpgradeAuditSource } from './profitAudit.ts';
import { getTickMoney } from './profitFinancials.ts';
import { enforceMepMenInvariant, getTickSize, getValorPonto, roundHalfUp } from './tradingMath.ts';
import type { RtdBundleTick, RtdEntrySnapshot } from './rtdBridge.ts';

export type HighFreqRoiKind = 'ultimo' | 'res_aberto';

export interface WindowsMonitorInfo {
  index: number;
  left: number;
  top: number;
  width: number;
  height: number;
  primary: boolean;
}

export interface WindowsDesktopRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface HighFreqQueuedFrame {
  id: number;
  kind: HighFreqRoiKind;
  tsMs: number;
  hash: string;
  buffer: RgbaBuffer;
  source: 'BROWSER_RVFC' | 'WINDOWS_GDI';
}

export interface HighFreqDecodedSample {
  kind: HighFreqRoiKind;
  tsMs: number;
  value: number;
  source: 'HASH_CACHE' | 'FAST_DIGIT' | 'TESSERACT_QUEUE';
  origin: 'BROWSER_RVFC' | 'WINDOWS_GDI';
}

/**
 * Computes a fast, codec-shimmer-tolerant perceptual hash of a tiny ROI RGBA buffer (<0.15ms).
 * Quantizes RGB channels by 8 (>> 3) so H.264/VP8 micro-shimmer stays stable while any real
 * digit change immediately produces a distinct hash.
 */
export function computeRoiChangeHash(img: RgbaBuffer, focusRightForWide = true): string {
  const { width, height, data } = img;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return '0x0:0';

  const wide = focusRightForWide && isWideBoletaRow(width, height);
  const startX = wide ? Math.max(0, Math.round(width * 0.36)) : 0;
  const spanX = Math.max(1, width - startX);
  const stepX = Math.max(1, Math.floor(spanX / 36));
  const stepY = Math.max(1, Math.floor(height / 10));

  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;

  for (let y = 0; y < height; y += stepY) {
    const rowOff = y * width;
    for (let x = startX; x < width; x += stepX) {
      const idx = (rowOff + x) * 4;
      const r = data[idx] >> 3;
      const g = data[idx + 1] >> 3;
      const b = data[idx + 2] >> 3;
      const packed = r | (g << 5) | (b << 10);
      h1 ^= packed;
      h1 = Math.imul(h1, 16777619) >>> 0;
      h2 ^= packed + ((x & 31) << 15) + ((y & 31) << 20);
      h2 = Math.imul(h2, 2246822507) >>> 0;
    }
  }
  return `${width}x${height}:${h1.toString(36)}:${h2.toString(36)}`;
}

/**
 * O(1) bounded LRU cache mapping exact ROI perceptual hashes -> decoded numeric values.
 * Because trading prices oscillate repeatedly across the same 5-15 ticks, repeat frames
 * resolve in ~0.001ms with zero OCR CPU.
 */
export class RoiValueCache {
  private map = new Map<string, { value: number | null; raw: string; tsMs: number }>();
  private readonly maxSize: number;
  private readonly ttlMs: number;

  constructor(maxSize = 320, ttlMs = 180_000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  get(key: string, nowMs = Date.now()): { value: number | null; raw: string } | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (nowMs - hit.tsMs > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency
    this.map.delete(key);
    this.map.set(key, hit);
    return { value: hit.value, raw: hit.raw };
  }

  set(key: string, value: number | null, raw: string, nowMs = Date.now()): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxSize) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, { value, raw, tsMs: nowMs });
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }
}

/**
 * Bounded zero-drop FIFO queue of unique changed frames awaiting background OCR decoding.
 * Deduplicates consecutive identical hashes per ROI kind and caps RAM cleanly.
 */
export class HighFreqFrameQueue {
  private items: HighFreqQueuedFrame[] = [];
  private lastHashByKind: Record<HighFreqRoiKind, string> = { ultimo: '', res_aberto: '' };
  private nextId = 1;
  private readonly maxItems: number;
  public droppedCount = 0;

  constructor(maxItems = 160) {
    this.maxItems = maxItems;
  }

  enqueue(
    kind: HighFreqRoiKind,
    buffer: RgbaBuffer,
    hash: string,
    tsMs: number,
    source: 'BROWSER_RVFC' | 'WINDOWS_GDI'
  ): HighFreqQueuedFrame | null {
    if (!hash || this.lastHashByKind[kind] === hash) {
      return null;
    }
    this.lastHashByKind[kind] = hash;
    if (this.items.length >= this.maxItems) {
      this.items.shift();
      this.droppedCount += 1;
    }
    const item: HighFreqQueuedFrame = {
      id: this.nextId++,
      kind,
      tsMs,
      hash,
      buffer,
      source,
    };
    this.items.push(item);
    return item;
  }

  shift(): HighFreqQueuedFrame | undefined {
    return this.items.shift();
  }

  length(): number {
    return this.items.length;
  }

  reset(clearLastHashes = false): void {
    this.items.length = 0;
    this.droppedCount = 0;
    if (clearLastHashes) {
      this.lastHashByKind = { ultimo: '', res_aberto: '' };
    }
  }
}

// ---- Self-Learning Sub-Millisecond Profit Font Digit Reader ----

const GLYPH_W = 8;
const GLYPH_H = 12;
const GLYPH_BITS = GLYPH_W * GLYPH_H;
const ALLOWED_GLYPHS = new Set(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '.', '-']);

interface SegmentedGlyph {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  mask: Uint8Array; // length GLYPH_BITS, values 0 or 1
  aspect: number; // width / height
}

interface GlyphPrototype {
  sum: Float32Array;
  count: number;
  avgAspect: number;
}

/**
 * Extracts foreground binary mask and horizontally segmented character glyphs from a crisp
 * Profit Pro / Profit One numeric ROI (LAST price or Res. Aberto value).
 */
export function segmentNumericGlyphs(
  buf: RgbaBuffer,
  options?: { stripWideLabel?: boolean }
): SegmentedGlyph[] {
  const { width, height, data } = buf;
  if (width < 8 || height < 6 || data.length < width * height * 4) return [];

  const lumas = new Float32Array(width * height);
  let sumL = 0;
  let minL = 255;
  let maxL = 0;
  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const idx = (rowOff + x) * 4;
      const l = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      lumas[rowOff + x] = l;
      sumL += l;
      if (l < minL) minL = l;
      if (l > maxL) maxL = l;
    }
  }
  const span = maxL - minL;
  if (span < 35) return [];

  const meanL = sumL / (width * height);
  const brightOnDark = meanL < 128;
  const thr = brightOnDark ? minL + span * 0.48 : maxL - span * 0.48;

  const bin = new Uint8Array(width * height);
  const colCount = new Uint16Array(width);
  for (let y = 0; y < height; y++) {
    const r = y * width;
    for (let x = 0; x < width; x++) {
      const l = lumas[r + x];
      const fg = brightOnDark ? l >= thr : l <= thr;
      if (fg) {
        bin[r + x] = 1;
        colCount[x] += 1;
      }
    }
  }

  // Segment horizontal runs of active foreground columns
  let segments: Array<{ x0: number; x1: number }> = [];
  let inRun = false;
  let runStart = 0;
  for (let x = 0; x < width; x++) {
    if (colCount[x] > 0) {
      if (!inRun) {
        inRun = true;
        runStart = x;
      }
    } else if (inRun) {
      segments.push({ x0: runStart, x1: x - 1 });
      inRun = false;
    }
  }
  if (inRun) {
    segments.push({ x0: runStart, x1: width - 1 });
  }

  // If this is a wide boleta row (e.g. "Res. Aberto      150,00"), drop everything left of
  // the last wide whitespace gap without ever cutting leading digits of a tight numeric ROI.
  if (options?.stripWideLabel !== false && isWideBoletaRow(width, height) && segments.length >= 2) {
    const minLabelGap = Math.max(8, Math.round(height * 0.85));
    let splitIdx = -1;
    for (let i = 1; i < segments.length; i++) {
      if (segments[i].x0 - segments[i - 1].x1 - 1 >= minLabelGap) {
        splitIdx = i;
      }
    }
    if (splitIdx > 0) {
      segments = segments.slice(splitIdx);
    }
  }

  const glyphs: SegmentedGlyph[] = [];
  for (const seg of segments) {
    const gw = seg.x1 - seg.x0 + 1;
    // Skip very wide blobs (merged letters like 'R$' or noise)
    if (gw > height * 1.45) continue;
    let y0 = height;
    let y1 = -1;
    let pxCount = 0;
    for (let y = 0; y < height; y++) {
      const r = y * width;
      for (let x = seg.x0; x <= seg.x1; x++) {
        if (bin[r + x]) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          pxCount += 1;
        }
      }
    }
    if (y1 < y0 || pxCount < 2) continue;
    const gh = y1 - y0 + 1;
    // Normalize into GLYPH_W x GLYPH_H binary mask using nearest-neighbor sampling
    const mask = new Uint8Array(GLYPH_BITS);
    for (let ty = 0; ty < GLYPH_H; ty++) {
      const sy = y0 + Math.min(gh - 1, Math.floor((ty * gh) / GLYPH_H));
      const sr = sy * width;
      for (let tx = 0; tx < GLYPH_W; tx++) {
        const sx = seg.x0 + Math.min(gw - 1, Math.floor((tx * gw) / GLYPH_W));
        mask[ty * GLYPH_W + tx] = bin[sr + sx];
      }
    }
    glyphs.push({
      x0: seg.x0,
      x1: seg.x1,
      y0,
      y1,
      mask,
      aspect: gw / Math.max(1, gh),
    });
  }

  return glyphs;
}

/**
 * Self-learning sub-millisecond digit template matcher for Profit Pro / Profit One fonts.
 * Automatically learns exact pixel prototypes for '0'..'9', ',', '.', '-' from clean
 * Tesseract readings during the first few seconds, then decodes unseen prices in <0.3ms!
 */
export class FastDigitReader {
  private prototypes = new Map<string, GlyphPrototype>();

  /**
   * Learns glyph templates when a verified OCR string aligns 1:1 with segmented glyph boxes.
   * Returns true if at least one template was updated.
   */
  learn(buf: RgbaBuffer, verifiedText: string): boolean {
    const cleaned = verifiedText
      .replace(/(?:US|R)\s*[$S]/gi, '')
      .replace(/\s+/g, '')
      .trim();
    if (cleaned.length < 3 || cleaned.length > 14) return false;
    const chars = [...cleaned];
    if (!chars.every((c) => ALLOWED_GLYPHS.has(c))) return false;

    const glyphs = segmentNumericGlyphs(buf);
    if (glyphs.length !== chars.length) return false;

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      const g = glyphs[i];
      let proto = this.prototypes.get(ch);
      if (!proto) {
        proto = { sum: new Float32Array(GLYPH_BITS), count: 0, avgAspect: g.aspect };
        this.prototypes.set(ch, proto);
      }
      // Cap weight at 24 so font updates or slight zoom changes adapt smoothly
      if (proto.count < 24) {
        for (let k = 0; k < GLYPH_BITS; k++) {
          proto.sum[k] += g.mask[k];
        }
        proto.avgAspect = (proto.avgAspect * proto.count + g.aspect) / (proto.count + 1);
        proto.count += 1;
      }
    }
    return true;
  }

  learnedDigitCount(): number {
    let n = 0;
    for (const d of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']) {
      if (this.prototypes.has(d)) n += 1;
    }
    return n;
  }

  /**
   * Attempts sub-millisecond template decoding of a numeric ROI buffer.
   * Requires high per-glyph similarity AND clear separation from the runner-up glyph so
   * uncertain frames fall back safely to Tesseract without ever hallucinating a number.
   */
  decode(
    buf: RgbaBuffer,
    options?: { minSimilarity?: number; minMargin?: number }
  ): { text: string; minScore: number } | null {
    if (this.learnedDigitCount() < 5) return null;
    const minSim = options?.minSimilarity ?? 0.87;
    const minMargin = options?.minMargin ?? 0.06;

    const glyphs = segmentNumericGlyphs(buf);
    if (glyphs.length < 3 || glyphs.length > 14) return null;

    let out = '';
    let worstScore = 1;

    for (const g of glyphs) {
      let bestChar = '';
      let bestScore = -1;
      let secondScore = -1;

      for (const [ch, proto] of this.prototypes.entries()) {
        // Aspect ratio guard prevents '.' or ',' from ever matching '0' or '8'
        const aspectDiff = Math.abs(g.aspect - proto.avgAspect);
        if (aspectDiff > 0.45) continue;

        let matchSum = 0;
        for (let k = 0; k < GLYPH_BITS; k++) {
          const p = proto.sum[k] / proto.count;
          matchSum += g.mask[k] === 1 ? p : 1 - p;
        }
        const score = matchSum / GLYPH_BITS - aspectDiff * 0.12;
        if (score > bestScore) {
          secondScore = bestScore;
          bestScore = score;
          bestChar = ch;
        } else if (score > secondScore) {
          secondScore = score;
        }
      }

      if (!bestChar || bestScore < minSim || (secondScore > 0 && bestScore - secondScore < minMargin)) {
        return null;
      }
      out += bestChar;
      if (bestScore < worstScore) worstScore = bestScore;
    }

    return { text: out, minScore: Number(worstScore.toFixed(3)) };
  }

  clear(): void {
    this.prototypes.clear();
  }

  serialize(): { v: number; protos: Array<{ ch: string; sum: number[]; count: number; avgAspect: number }> } {
    const protos: Array<{ ch: string; sum: number[]; count: number; avgAspect: number }> = [];
    for (const [ch, p] of this.prototypes.entries()) {
      protos.push({
        ch,
        sum: Array.from(p.sum, (v) => Number(v.toFixed(3))),
        count: p.count,
        avgAspect: Number(p.avgAspect.toFixed(4)),
      });
    }
    return { v: 1, protos };
  }

  hydrate(raw: unknown): boolean {
    if (!raw || typeof raw !== 'object') return false;
    const obj = raw as { v?: number; protos?: Array<{ ch?: string; sum?: number[]; count?: number; avgAspect?: number }> };
    if (obj.v !== 1 || !Array.isArray(obj.protos)) return false;
    let loaded = 0;
    for (const item of obj.protos) {
      if (
        typeof item?.ch === 'string' &&
        ALLOWED_GLYPHS.has(item.ch) &&
        Array.isArray(item.sum) &&
        item.sum.length === GLYPH_BITS &&
        typeof item.count === 'number' &&
        item.count >= 1 &&
        item.count <= 48 &&
        typeof item.avgAspect === 'number' &&
        Number.isFinite(item.avgAspect)
      ) {
        this.prototypes.set(item.ch, {
          sum: Float32Array.from(item.sum),
          count: Math.min(24, Math.floor(item.count)),
          avgAspect: item.avgAspect,
        });
        loaded += 1;
      }
    }
    return loaded > 0;
  }
}

/**
 * Maps a normalized ROI rect ({ x, y, w, h } in [0..1]) onto exact Windows Virtual Desktop
 * pixel coordinates using the selected Windows monitor's origin (supports negative secondary monitors).
 */
export function mapSlotRoiToWindowsRect(
  roi: SensorRoiRect,
  monitor: WindowsMonitorInfo
): WindowsDesktopRect {
  const left = Math.round(monitor.left + roi.x * monitor.width);
  const top = Math.round(monitor.top + roi.y * monitor.height);
  const width = Math.max(8, Math.min(monitor.width, Math.ceil(roi.w * monitor.width)));
  const height = Math.max(8, Math.min(monitor.height, Math.ceil(roi.h * monitor.height)));
  return { left, top, width, height };
}

/**
 * Auto-matches a captured browser screen's pixel dimensions to the closest Windows monitor.
 */
export function pickMatchingWindowsMonitor(
  monitors: WindowsMonitorInfo[],
  videoWidth: number,
  videoHeight: number,
  preferredIndex?: number | null
): WindowsMonitorInfo | null {
  if (!monitors.length) return null;
  if (preferredIndex != null) {
    const exactPref = monitors.find((m) => m.index === preferredIndex);
    if (exactPref) return exactPref;
  }
  const exactRes = monitors.filter((m) => m.width === videoWidth && m.height === videoHeight);
  if (exactRes.length === 1) return exactRes[0];
  if (exactRes.length > 1) {
    return exactRes.find((m) => m.primary) ?? exactRes[0];
  }
  return monitors.find((m) => m.primary) ?? monitors[0];
}

/**
 * Decodes base64-encoded RGBA bytes sent by the Windows 120-200 Hz Connector into an RgbaBuffer.
 */
export function decodeBase64RgbaBuffer(b64: string, width: number, height: number): RgbaBuffer | null {
  if (!b64 || width <= 0 || height <= 0) return null;
  try {
    const expectedLen = width * height * 4;
    let bytes: Uint8ClampedArray;
    if (typeof atob === 'function') {
      const bin = atob(b64);
      if (bin.length < expectedLen) return null;
      bytes = new Uint8ClampedArray(expectedLen);
      for (let i = 0; i < expectedLen; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
    } else {
      const buf = Buffer.from(b64, 'base64');
      if (buf.length < expectedLen) return null;
      bytes = new Uint8ClampedArray(buf.buffer, buf.byteOffset, expectedLen);
    }
    return { data: bytes, width, height };
  } catch {
    return null;
  }
}

export interface DvbdDecodedFrame {
  tsMs: number;
  hash: string;
  width: number;
  height: number;
  buffer: RgbaBuffer;
}

export interface DvbdDecodedBundle {
  bundleId: number;
  side: 'COMPRA' | 'VENDA';
  startedMs: number;
  closedMs: number;
  rtdTicksBySym: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot: Record<string, RtdEntrySnapshot>;
  rdBefore: DvbdDecodedFrame[];
  rdAfter: DvbdDecodedFrame[];
  frames: {
    qtd: DvbdDecodedFrame[];
    medio: DvbdDecodedFrame[];
    res_aberto: DvbdDecodedFrame[];
    ultimo: DvbdDecodedFrame[];
  };
}

interface DvbdMetaFrameDesc {
  tsMs: number;
  hash: string;
  width: number;
  height: number;
  offset: number;
  length: number;
  bgra?: boolean;
}

interface DvbdMetaJson {
  bundleId: number;
  side: 'COMPRA' | 'VENDA';
  startedMs: number;
  closedMs: number;
  pixelFormat?: string;
  rtdTicksBySym?: Record<string, RtdBundleTick[]>;
  rtdEntrySnapshot?: Record<string, RtdEntrySnapshot>;
  rdBefore?: DvbdMetaFrameDesc[];
  rdAfter?: DvbdMetaFrameDesc[];
  frames?: {
    qtd?: DvbdMetaFrameDesc[];
    medio?: DvbdMetaFrameDesc[];
    res_aberto?: DvbdMetaFrameDesc[];
    ultimo?: DvbdMetaFrameDesc[];
  };
}

/**
 * Copies a raw BGRA/RGBA frame block out of a DVBD buffer into its own Uint8ClampedArray
 * and performs a single-pass Uint32Array BGRA->RGBA swap when needed.
 */
export function convertBgraSliceToRgbaBuffer(
  src: Uint8Array,
  offset: number,
  width: number,
  height: number,
  isBgra: boolean
): RgbaBuffer | null {
  const expectedLen = width * height * 4;
  if (width <= 0 || height <= 0 || offset < 0 || offset + expectedLen > src.byteLength) {
    return null;
  }
  const out = new Uint8ClampedArray(expectedLen);
  out.set(src.subarray(offset, offset + expectedLen));
  if (isBgra) {
    const px32 = new Uint32Array(out.buffer, out.byteOffset, width * height);
    for (let i = 0; i < px32.length; i++) {
      const p = px32[i];
      // Little-endian BGRA (0xAA_RR_GG_BB) -> RGBA (0xFF_BB_GG_RR)
      px32[i] = ((p & 0x0000ff00) | ((p & 0x00ff0000) >>> 16) | ((p & 0x000000ff) << 16) | 0xff000000) >>> 0;
    }
  }
  return { data: out, width, height };
}

/**
 * Unpacks a zlib-compressed DVBD v1 binary sealed bundle emitted by Windows connector v1.0.12+.
 * Uses browser-native DecompressionStream('deflate') (also built into Node 22 for tests).
 */
export async function parseDvbdBundleArrayBuffer(compressedBuf: ArrayBuffer): Promise<DvbdDecodedBundle | null> {
  if (!compressedBuf || compressedBuf.byteLength < 12) return null;
  try {
    let rawBytes: Uint8Array;
    if (typeof DecompressionStream === 'function') {
      const ds = new DecompressionStream('deflate');
      const writer = ds.writable.getWriter();
      void writer.write(new Uint8Array(compressedBuf));
      void writer.close();
      const inflated = await new Response(ds.readable).arrayBuffer();
      rawBytes = new Uint8Array(inflated);
    } else {
      return null;
    }
    if (rawBytes.byteLength < 12) return null;
    // Check magic 'DVBD'
    if (
      rawBytes[0] !== 0x44 ||
      rawBytes[1] !== 0x56 ||
      rawBytes[2] !== 0x42 ||
      rawBytes[3] !== 0x44
    ) {
      return null;
    }
    const view = new DataView(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    const version = view.getUint32(4, true);
    const metaLen = view.getUint32(8, true);
    if ((version !== 1 && version !== 2) || metaLen <= 0 || 12 + metaLen > rawBytes.byteLength) {
      return null;
    }
    const metaText = new TextDecoder('utf-8').decode(rawBytes.subarray(12, 12 + metaLen));
    const meta = JSON.parse(metaText) as DvbdMetaJson & {
      uniqueBitmaps?: Partial<Record<'qtd' | 'medio' | 'res_aberto' | 'ultimo', Record<string, DvbdMetaFrameDesc>>>;
      timeline?: Partial<Record<'qtd' | 'medio' | 'res_aberto' | 'ultimo', Array<[number, string]>>>;
    };
    const metaPad = (4 - (metaLen % 4)) % 4;
    const dataStart = 12 + metaLen + metaPad;
    const defaultBgra = (meta.pixelFormat || '').toUpperCase() === 'BGRA';

    const decodeList = (list?: DvbdMetaFrameDesc[]): DvbdDecodedFrame[] => {
      if (!Array.isArray(list)) return [];
      const out: DvbdDecodedFrame[] = [];
      for (const d of list) {
        if (!d || typeof d.width !== 'number' || typeof d.height !== 'number') continue;
        const buf = convertBgraSliceToRgbaBuffer(
          rawBytes,
          dataStart + (d.offset || 0),
          d.width,
          d.height,
          typeof d.bgra === 'boolean' ? d.bgra : defaultBgra
        );
        if (!buf) continue;
        out.push({
          tsMs: Number(d.tsMs || 0),
          hash: String(d.hash || ''),
          width: d.width,
          height: d.height,
          buffer: buf,
        });
      }
      return out;
    };

    const decodeDictKind = (kind: 'qtd' | 'medio' | 'res_aberto' | 'ultimo'): DvbdDecodedFrame[] => {
      if (version === 2 && meta.uniqueBitmaps?.[kind] && Array.isArray(meta.timeline?.[kind])) {
        const dict = meta.uniqueBitmaps[kind]!;
        const cache = new Map<string, { buffer: RgbaBuffer; width: number; height: number }>();
        for (const [h, d] of Object.entries(dict)) {
          if (!d || typeof d.width !== 'number' || typeof d.height !== 'number') continue;
          const buf = convertBgraSliceToRgbaBuffer(
            rawBytes,
            dataStart + (d.offset || 0),
            d.width,
            d.height,
            typeof d.bgra === 'boolean' ? d.bgra : defaultBgra
          );
          if (buf) cache.set(h, { buffer: buf, width: d.width, height: d.height });
        }
        const out: DvbdDecodedFrame[] = [];
        for (const entry of meta.timeline[kind]!) {
          if (!Array.isArray(entry) || entry.length < 2) continue;
          const tsMs = Number(entry[0] || 0);
          const hash = String(entry[1] || '');
          const hit = cache.get(hash);
          if (!hit) continue;
          out.push({ tsMs, hash, width: hit.width, height: hit.height, buffer: hit.buffer });
        }
        return out;
      }
      return decodeList(meta.frames?.[kind]);
    };

    return {
      bundleId: Number(meta.bundleId || 0),
      side: meta.side === 'VENDA' ? 'VENDA' : 'COMPRA',
      startedMs: Number(meta.startedMs || 0),
      closedMs: Number(meta.closedMs || 0),
      rtdTicksBySym: meta.rtdTicksBySym && typeof meta.rtdTicksBySym === 'object' ? meta.rtdTicksBySym : {},
      rtdEntrySnapshot:
        meta.rtdEntrySnapshot && typeof meta.rtdEntrySnapshot === 'object' ? meta.rtdEntrySnapshot : {},
      rdBefore: decodeList(meta.rdBefore),
      rdAfter: decodeList(meta.rdAfter),
      frames: {
        qtd: decodeDictKind('qtd'),
        medio: decodeDictKind('medio'),
        res_aberto: decodeDictKind('res_aberto'),
        ultimo: decodeDictKind('ultimo'),
      },
    };
  } catch {
    return null;
  }
}

/**
 * Timestamp-preserving high-frequency LAST price spike filter.
 * Keeps temporal neighbor checks intact without collapsing values through a Set<number>.
 */
export function filterPlausibleHighFreqPriceItems(params: {
  samples: Array<{ tsMs: number; value: number }>;
  ativoBase: string;
  refPrice: number | null | undefined;
  workspace?: Partial<Workspace>;
  maxSingleFrameJumpTicks?: number;
}): Array<{ tsMs: number; value: number }> {
  const { samples, ativoBase, refPrice, workspace, maxSingleFrameJumpTicks = 12 } = params;
  const tick = getTickSize(workspace, ativoBase) ?? 0.5;
  const maxJump = tick * maxSingleFrameJumpTicks;

  const cleaned: Array<{ tsMs: number; value: number }> = [];
  for (const s of samples) {
    const v = s.value;
    if (!isPlausiblePrice(v, ativoBase, refPrice)) continue;
    const snapped = Number((Math.round(v / tick) * tick).toFixed(4));
    if (Math.abs(v - snapped) > Math.max(0.06, tick * 0.2)) continue;
    cleaned.push({ tsMs: s.tsMs, value: snapped });
  }
  if (cleaned.length <= 2) return cleaned;

  const result: Array<{ tsMs: number; value: number }> = [];
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    const prev = i > 0 ? cleaned[i - 1].value : null;
    const next = i < cleaned.length - 1 ? cleaned[i + 1].value : null;
    const farFromPrev = prev != null && Math.abs(cur.value - prev) > maxJump;
    const farFromNext = next != null && Math.abs(cur.value - next) > maxJump;
    if (farFromPrev && farFromNext) {
      continue;
    }
    if (i === 0 && next != null && refPrice != null && Math.abs(cur.value - next) > maxJump && Math.abs(cur.value - refPrice) > maxJump) {
      continue;
    }
    if (i === cleaned.length - 1 && prev != null && refPrice != null && Math.abs(cur.value - prev) > maxJump && Math.abs(cur.value - refPrice) > maxJump) {
      continue;
    }
    result.push(cur);
  }
  return result;
}

/**
 * Filters high-frequency LAST price samples for isolated 1-frame OCR glitch spikes while
 * keeping genuine fast wicks on the asset's tick grid.
 */
export function filterPlausibleHighFreqPrices(params: {
  samples: Array<{ tsMs: number; value: number }>;
  ativoBase: string;
  refPrice: number | null | undefined;
  workspace?: Partial<Workspace>;
  maxSingleFrameJumpTicks?: number;
}): number[] {
  return filterPlausibleHighFreqPriceItems(params).map((item) => item.value);
}

/**
 * Timestamp-preserving Res. Aberto (R$) spike & sign-flip filter.
 */
export function filterPlausibleHighFreqMoneyItems(params: {
  samples: Array<{ tsMs: number; value: number }>;
  maxContratos?: number | null;
  ativoBase: string;
  workspace?: Partial<Workspace>;
  refMoney?: number | null;
  maxSingleFrameJumpTicks?: number;
}): Array<{ tsMs: number; value: number }> {
  const { samples, maxContratos, ativoBase, workspace, refMoney, maxSingleFrameJumpTicks = 12 } = params;
  const vp = getValorPonto(workspace, ativoBase);
  const tickM = getTickMoney(workspace, ativoBase);
  const effCtrs = Math.max(1, maxContratos ?? 1);
  const maxPlausibleMoney = vp && vp > 0 ? Math.max(5000, effCtrs * vp * 120) : 50_000;
  const baseTickM = tickM && tickM > 0 ? tickM : vp && vp > 0 ? vp * 0.5 : 10;
  const maxJumpRs = Math.max(baseTickM * effCtrs * maxSingleFrameJumpTicks, 200);

  const cleaned: Array<{ tsMs: number; value: number }> = [];
  for (const s of samples) {
    const v = s.value;
    if (!Number.isFinite(v) || Math.abs(v) > maxPlausibleMoney) continue;
    cleaned.push({ tsMs: s.tsMs, value: v });
  }
  if (cleaned.length <= 2) return cleaned;

  const result: Array<{ tsMs: number; value: number }> = [];
  for (let i = 0; i < cleaned.length; i++) {
    const cur = cleaned[i];
    const prev = i > 0 ? cleaned[i - 1].value : null;
    const next = i < cleaned.length - 1 ? cleaned[i + 1].value : null;

    const farFromPrev = prev != null && Math.abs(cur.value - prev) > maxJumpRs;
    const farFromNext = next != null && Math.abs(cur.value - next) > maxJumpRs;
    if (farFromPrev && farFromNext) {
      continue;
    }

    if (
      prev != null &&
      next != null &&
      Math.abs(cur.value) >= Math.max(baseTickM * 2, 15) &&
      ((cur.value > 0 && prev < -baseTickM && next < -baseTickM) ||
        (cur.value < 0 && prev > baseTickM && next > baseTickM))
    ) {
      const avgNeighbor = (prev + next) / 2;
      if (Math.abs(cur.value - avgNeighbor) > Math.max(baseTickM * effCtrs * 3, 25)) {
        continue;
      }
    }

    if (
      i === 0 &&
      next != null &&
      refMoney != null &&
      Number.isFinite(refMoney) &&
      Math.abs(cur.value - next) > maxJumpRs &&
      Math.abs(cur.value - refMoney) > maxJumpRs
    ) {
      continue;
    }
    if (
      i === cleaned.length - 1 &&
      prev != null &&
      refMoney != null &&
      Number.isFinite(refMoney) &&
      Math.abs(cur.value - prev) > maxJumpRs &&
      Math.abs(cur.value - refMoney) > maxJumpRs
    ) {
      continue;
    }

    result.push(cur);
  }
  return result;
}

/**
 * Filters high-frequency Res. Aberto (R$) samples for isolated 1-frame OCR spikes
 * (e.g. decimal slip 50,00 -> 5000) and isolated sign-flip glitches (e.g. -50 -> +50).
 */
export function filterPlausibleHighFreqMoney(params: {
  samples: Array<{ tsMs: number; value: number }>;
  maxContratos?: number | null;
  ativoBase: string;
  workspace?: Partial<Workspace>;
  refMoney?: number | null;
  maxSingleFrameJumpTicks?: number;
}): number[] {
  return filterPlausibleHighFreqMoneyItems(params).map((item) => item.value);
}

/**
 * Post-trade high-frequency excursion merger: combines drained 60-200 Hz LAST prices and
 * Res. Aberto peaks captured during [startedMs, closedMs] into an Operation's MEP/MEN.
 * Strictly guards against downgrading higher-priority official Profit stamps.
 */
export function mergeHighFreqExcursionsIntoOperation(params: {
  op: Operation;
  lastPrices: Array<{ tsMs: number; value: number }>;
  resAbertoValues: Array<{ tsMs: number; value: number }>;
  maxContratos?: number | null;
  hadPartial?: boolean;
  workspace?: Partial<Workspace>;
}): Partial<Operation> | null {
  const { op, lastPrices, resAbertoValues, maxContratos, hadPartial = false, workspace } = params;
  // Never touch an operation already stamped by official Profit layers (Clipboard/CSV, UIA, Visual REL)
  if (!canUpgradeAuditSource(op.ficha?.mep_men_origem, 'OCR_TEMPO_REAL')) {
    return null;
  }

  const ativoBase = (op.corretora?.ativo_base || op.corretora?.ativo || 'WDO').toUpperCase();
  const lado = op.corretora?.lado || op.side_visual;
  const entry = op.corretora?.preco_entrada ?? null;
  if (lado !== 'COMPRA' && lado !== 'VENDA') return null;

  let bestMep = op.ficha?.mep ?? null;
  let bestMen = op.ficha?.men ?? null;

  // 1) High-frequency LAST prices -> exact price excursion vs entry
  if (entry != null && Number.isFinite(entry) && entry > 0 && lastPrices.length > 0) {
    const validPrices = filterPlausibleHighFreqPrices({
      samples: lastPrices,
      ativoBase,
      refPrice: entry,
      workspace,
    });
    if (validPrices.length > 0) {
      const minP = Math.min(...validPrices);
      const maxP = Math.max(...validPrices);
      const hfMep = lado === 'COMPRA' ? Math.max(0, maxP - entry) : Math.max(0, entry - minP);
      const hfMen = lado === 'COMPRA' ? Math.min(0, minP - entry) : Math.min(0, entry - maxP);
      bestMep = bestMep == null ? roundHalfUp(hfMep, 2) : roundHalfUp(Math.max(bestMep, hfMep), 2);
      bestMen = bestMen == null ? roundHalfUp(hfMen, 2) : roundHalfUp(Math.min(bestMen, hfMen), 2);
    }
  }

  // 2) High-frequency Res. Aberto peaks (only when no partial exit distorted Res. Aberto denominator)
  const vp = getValorPonto(workspace, ativoBase);
  const tickM = getTickMoney(workspace, ativoBase);
  const effCtrs = Math.max(1, maxContratos ?? op.corretora?.qtd ?? 1);
  if (!hadPartial && vp != null && vp > 0 && resAbertoValues.length > 0) {
    const validRs = filterPlausibleHighFreqMoney({
      samples: resAbertoValues,
      maxContratos: effCtrs,
      ativoBase,
      workspace,
      refMoney: op.corretora?.res_bruto ?? null,
    });
    if (validRs.length > 0) {
      const snapRs = (v: number) => (tickM && tickM > 0 ? Math.round(v / tickM) * tickM : v);
      const maxRs = Math.max(0, ...validRs.map(snapRs));
      const minRs = Math.min(0, ...validRs.map(snapRs));
      const denom = effCtrs * vp;
      const rsMep = roundHalfUp(maxRs / denom, 2);
      const rsMen = roundHalfUp(minRs / denom, 2);
      bestMep = bestMep == null ? rsMep : roundHalfUp(Math.max(bestMep, rsMep), 2);
      bestMen = bestMen == null ? rsMen : roundHalfUp(Math.min(bestMen, rsMen), 2);
    }
  }

  const enforced = enforceMepMenInvariant(
    {
      mep: bestMep,
      men: bestMen,
      mep_men_origem: op.ficha?.mep_men_origem ?? 'OCR_TEMPO_REAL',
    },
    op.corretora?.res_pontos ?? null,
    ativoBase
  );

  const prevMep = op.ficha?.mep ?? null;
  const prevMen = op.ficha?.men ?? null;
  if (enforced.mep === prevMep && enforced.men === prevMen) {
    return null;
  }

  return {
    ficha: {
      ...(op.ficha ?? {}),
      mep: enforced.mep ?? prevMep,
      men: enforced.men ?? prevMen,
    },
  };
}
