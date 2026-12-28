import {
  buildGlyphOcrCanvas,
  buildStandardOcrCanvas,
  computeLumaStats,
  detectPillSide,
  detectRedText,
  extractVideoRoiImageData,
  isBoletaRowOccludedBuffer,
  isWideBoletaRow,
  parseBidAskText,
  parseMoneyOcr,
  parsePriceOcr,
  parseQtdText,
  sliceCanvasRight,
  type OcrFrameSource,
  type QtdReadState,
  type RgbaBuffer,
} from '../utils/profitOcr.ts';
import type { SensorRoiRect } from '../types/diario.ts';
import {
  computeRoiChangeHash,
  FastDigitReader,
  RoiValueCache,
  type HighFreqRoiKind,
} from '../utils/highFreqCapture.ts';

const TESSERACT_CDN_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js';
const OCR_WORKER_POOL_SIZE = 1;

const OEM = {
  LSTM_ONLY: 1,
} as const;

const PSM = {
  SINGLE_LINE: '7',
  SINGLE_WORD: '8',
} as const;

type PsmValue = (typeof PSM)[keyof typeof PSM];

interface TesseractWorkerLike {
  setParameters: (params: Record<string, string | number>) => Promise<unknown>;
  recognize: (image: HTMLCanvasElement) => Promise<{ data?: { text?: string } }>;
  terminate: () => Promise<unknown>;
}

interface TesseractModuleLike {
  createWorker?: (
    langs?: string,
    oem?: number,
    options?: { logger?: (m: { status?: string; progress?: number }) => void }
  ) => Promise<TesseractWorkerLike>;
  OEM?: { LSTM_ONLY?: number };
  PSM?: { SINGLE_LINE?: string; SINGLE_WORD?: string };
  default?: TesseractModuleLike;
}

interface ResolvedTesseractFactory {
  createWorker: NonNullable<TesseractModuleLike['createWorker']>;
  lstmOnly: number;
  singleLine: PsmValue;
  singleWord: PsmValue;
}

interface WorkerSlot {
  worker: TesseractWorkerLike;
  busy: boolean;
  lastPsm: string | null;
  lastWhitelist: string | null;
}

interface CachedEntry<T> {
  sig: string;
  ts: number;
  value: T;
}

const FRAME_CACHE_TTL_MS = 8000;
const FRAME_CACHE_MAX_KEYS = 48;

function roiCacheKey(prefix: string, roi: SensorRoiRect, extra = ''): string {
  return `${prefix}|${roi.x.toFixed(3)}:${roi.y.toFixed(3)}:${roi.w.toFixed(3)}:${roi.h.toFixed(3)}|${extra}`;
}

/**
 * Lightweight sampled pixel signature (~64 evenly spaced RGBA samples + dimensions).
 * Avoids running expensive WASM OCR when the captured ROI frame is visually identical.
 */
function computeFastFrameSignature(img: RgbaBuffer): string {
  const { width, height, data } = img;
  const totalPixels = width * height;
  if (totalPixels <= 0) return '0x0';
  const step = Math.max(1, Math.floor(totalPixels / 64));
  let h1 = 2166136261 >>> 0;
  let h2 = 0x9e3779b9 >>> 0;
  for (let p = 0; p < totalPixels; p += step) {
    const i = p * 4;
    // Quantize slightly (±3) so subtle video codec shimmer still hits cache cleanly
    const r = data[i] >> 2;
    const g = data[i + 1] >> 2;
    const b = data[i + 2] >> 2;
    h1 ^= r | (g << 6) | (b << 12);
    h1 = Math.imul(h1, 16777619) >>> 0;
    h2 ^= r + g * 3 + b * 7 + (p & 255);
    h2 = Math.imul(h2, 2246822507) >>> 0;
  }
  return `${width}x${height}:${h1.toString(36)}:${h2.toString(36)}`;
}

function resolveTesseractFactory(mod: TesseractModuleLike): ResolvedTesseractFactory {
  const candidate = mod.default && typeof mod.default.createWorker === 'function' ? mod.default : mod;
  if (typeof candidate.createWorker !== 'function') {
    throw new Error('Falha ao carregar o motor OCR local (createWorker indisponível no módulo CDN).');
  }
  return {
    createWorker: candidate.createWorker.bind(candidate),
    lstmOnly: typeof candidate.OEM?.LSTM_ONLY === 'number' ? candidate.OEM.LSTM_ONLY : OEM.LSTM_ONLY,
    singleLine: (candidate.PSM?.SINGLE_LINE as PsmValue | undefined) ?? PSM.SINGLE_LINE,
    singleWord: (candidate.PSM?.SINGLE_WORD as PsmValue | undefined) ?? PSM.SINGLE_WORD,
  };
}

export interface QtdOcrReading {
  state: QtdReadState;
  qty: number | null;
  raw: string;
  diffRatio: number;
  pillSide: 'COMPRA' | 'VENDA' | null;
}

/**
 * Browser-only parallel Tesseract.js WebAssembly OCR pool (up to 3 Web Workers, 0 tokens).
 * Loaded on demand from jsDelivr CDN so no 45 MB WASM package bloats the server build.
 */
export class LocalOcrWorker {
  private pool: WorkerSlot[] = [];
  private factoryPromise: Promise<ResolvedTesseractFactory> | null = null;
  private primaryInitPromise: Promise<WorkerSlot> | null = null;
  private spawningCount = 0;
  private waiters: Array<{ resolve: (slot: WorkerSlot) => void; reject: (err: Error) => void }> = [];
  private psmSingleLine: PsmValue = PSM.SINGLE_LINE;
  private psmSingleWord: PsmValue = PSM.SINGLE_WORD;
  private generation = 0;
  private frameCache = new Map<string, CachedEntry<unknown>>();
  private hfValueCache = new RoiValueCache(380, 180_000);
  private fastPriceReader = new FastDigitReader();
  private fastMoneyReader = new FastDigitReader();
  private fastHitCount = 0;
  private onProgress?: (status: string, progress: number) => void;

  constructor(onProgress?: (status: string, progress: number) => void) {
    this.onProgress = onProgress;
  }

  getFastDigitStats(): { priceDigits: number; moneyDigits: number; fastHits: number; cacheSize: number } {
    return {
      priceDigits: this.fastPriceReader.learnedDigitCount(),
      moneyDigits: this.fastMoneyReader.learnedDigitCount(),
      fastHits: this.fastHitCount,
      cacheSize: this.hfValueCache.size(),
    };
  }

  /**
   * Synchronous sub-millisecond (<0.3ms) decoder for high-frequency LAST / Res. Aberto frames.
   * Checks O(1) perceptual hash cache first, then self-learned Profit font digit templates.
   * Returns null when uncertain so the frame is safely queued for async Tesseract decoding.
   */
  tryFastDecodeBuffer(
    kind: HighFreqRoiKind,
    img: RgbaBuffer,
    hash?: string
  ): { value: number; raw: string; source: 'HASH_CACHE' | 'FAST_DIGIT' } | null {
    const h = hash || computeRoiChangeHash(img, kind === 'res_aberto');
    const cacheKey = `${kind}|${h}`;
    const cached = this.hfValueCache.get(cacheKey);
    if (cached && cached.value != null) {
      this.fastHitCount += 1;
      return { value: cached.value, raw: cached.raw, source: 'HASH_CACHE' };
    }

    const reader = kind === 'ultimo' ? this.fastPriceReader : this.fastMoneyReader;
    const decoded = reader.decode(img);
    if (!decoded) return null;

    if (kind === 'ultimo') {
      const value = parsePriceOcr(decoded.text);
      if (value != null && value > 0) {
        this.hfValueCache.set(cacheKey, value, decoded.text);
        this.fastHitCount += 1;
        return { value, raw: decoded.text, source: 'FAST_DIGIT' };
      }
      return null;
    }

    const isRed = detectRedText(img);
    const value = parseMoneyOcr(decoded.text, isRed);
    if (value != null) {
      this.hfValueCache.set(cacheKey, value, decoded.text);
      this.fastHitCount += 1;
      return { value, raw: decoded.text, source: 'FAST_DIGIT' };
    }
    return null;
  }

  private createCanvasFromBuffer(img: RgbaBuffer): { canvas: HTMLCanvasElement; imageData: ImageData } | null {
    if (typeof document === 'undefined' || img.width <= 0 || img.height <= 0) return null;
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    const clamped =
      img.data instanceof Uint8ClampedArray && img.data.buffer instanceof ArrayBuffer
        ? (img.data as Uint8ClampedArray<ArrayBuffer>)
        : new Uint8ClampedArray(img.data);
    const imageData = new ImageData(clamped, img.width, img.height);
    ctx.putImageData(imageData, 0, 0);
    return { canvas, imageData };
  }

  async readPriceFromBuffer(
    img: RgbaBuffer,
    ativoBase: string,
    hash?: string,
    cacheKind: 'ultimo' | 'medio' = 'ultimo'
  ): Promise<{ value: number | null; raw: string; source: 'HASH_CACHE' | 'FAST_DIGIT' | 'TESSERACT_QUEUE' }> {
    const h = hash || computeRoiChangeHash(img, false);
    if (cacheKind !== 'ultimo') {
      const cachedKind = this.hfValueCache.get(`${cacheKind}|${h}`);
      if (cachedKind && cachedKind.value != null) {
        this.fastHitCount += 1;
        return { value: cachedKind.value, raw: cachedKind.raw, source: 'HASH_CACHE' };
      }
    }
    const fast = this.tryFastDecodeBuffer('ultimo', img, h);
    if (fast) return fast;

    const prepared = this.createCanvasFromBuffer(img);
    if (!prepared) return { value: null, raw: '', source: 'TESSERACT_QUEUE' };

    const wide = isWideBoletaRow(img.width, img.height);
    const rightSlice =
      wide && img.width - Math.round(img.width * 0.36) >= 48
        ? sliceCanvasRight(prepared.canvas, 0.36)
        : null;
    const candidates = rightSlice
      ? [
          { canvas: rightSlice.canvas, data: rightSlice.imageData },
          { canvas: prepared.canvas, data: prepared.imageData },
        ]
      : [{ canvas: prepared.canvas, data: prepared.imageData }];

    let lastRaw = '';
    for (const item of candidates) {
      const stats = computeLumaStats(item.data);
      if (stats.pmax < 75 && stats.mean < 42) continue;
      const canvas = buildStandardOcrCanvas(item.data);
      const raw = await this.runLineOcr(canvas, '0123456789., ', this.psmSingleLine);
      lastRaw = raw;
      const value = parsePriceOcr(raw);
      const cacheKey = `${cacheKind}|${h}`;
      if (value != null && (!ativoBase || value > 0)) {
        this.hfValueCache.set(cacheKey, value, raw);
        this.hfValueCache.set(`ultimo|${h}`, value, raw);
        if (/^\d[\d.,\s]*$/.test(raw.trim())) {
          this.fastPriceReader.learn(item.data, raw);
        }
        return { value, raw, source: 'TESSERACT_QUEUE' };
      }
      if (stats.mean < 145) {
        const glyphCanvas = buildGlyphOcrCanvas(item.canvas, item.data);
        const rawGlyph = await this.runLineOcr(glyphCanvas, '0123456789., ', this.psmSingleLine);
        const valGlyph = parsePriceOcr(rawGlyph);
        if (valGlyph != null && (!ativoBase || valGlyph > 0)) {
          this.hfValueCache.set(cacheKey, valGlyph, rawGlyph);
          this.hfValueCache.set(`ultimo|${h}`, valGlyph, rawGlyph);
          return { value: valGlyph, raw: rawGlyph, source: 'TESSERACT_QUEUE' };
        }
      }
    }
    return { value: null, raw: lastRaw, source: 'TESSERACT_QUEUE' };
  }

  async readMoneyFromBuffer(
    img: RgbaBuffer,
    hash?: string,
    cacheKind: 'res_aberto' | 'res_dia' = 'res_aberto'
  ): Promise<{ value: number | null; raw: string; source: 'HASH_CACHE' | 'FAST_DIGIT' | 'TESSERACT_QUEUE' }> {
    const h = hash || computeRoiChangeHash(img, true);
    const cacheKey = `${cacheKind}|${h}`;
    const cachedKind = this.hfValueCache.get(cacheKey);
    if (cachedKind && cachedKind.value != null) {
      this.fastHitCount += 1;
      return { value: cachedKind.value, raw: cachedKind.raw, source: 'HASH_CACHE' };
    }
    if (cacheKind === 'res_aberto') {
      const fast = this.tryFastDecodeBuffer('res_aberto', img, h);
      if (fast) return fast;
    }

    const prepared = this.createCanvasFromBuffer(img);
    if (!prepared) return { value: null, raw: '', source: 'TESSERACT_QUEUE' };

    const wide = isWideBoletaRow(img.width, img.height);
    const rightSlice =
      wide && img.width - Math.round(img.width * 0.36) >= 48
        ? sliceCanvasRight(prepared.canvas, 0.36)
        : null;
    const candidates = rightSlice ? [rightSlice.imageData, prepared.imageData] : [prepared.imageData];

    let lastRaw = '';
    for (const targetData of candidates) {
      const isRed = detectRedText(targetData);
      const stats = computeLumaStats(targetData);
      if (!isRed && stats.pmax < 75 && stats.mean < 42) continue;
      const canvas = buildStandardOcrCanvas(targetData);
      const raw = await this.runLineOcr(canvas, '0123456789R$.,-+–— ', this.psmSingleLine);
      lastRaw = raw;
      const value = parseMoneyOcr(raw, isRed);
      if (value != null) {
        this.hfValueCache.set(cacheKey, value, raw);
        if (cacheKind === 'res_aberto') {
          this.hfValueCache.set(`res_aberto|${h}`, value, raw);
        }
        if (/^(?:(?:US|R)\s*[$S]\s*)?[-–—+]?\s*\d[\d.,\s]*$/i.test(raw.trim())) {
          this.fastMoneyReader.learn(targetData, raw);
        }
        return { value, raw, source: 'TESSERACT_QUEUE' };
      }
    }
    return { value: null, raw: lastRaw, source: 'TESSERACT_QUEUE' };
  }

  async readQtdFromBuffer(
    img: RgbaBuffer,
    allowColorDigit = true,
    hash?: string
  ): Promise<QtdOcrReading> {
    const prepared = this.createCanvasFromBuffer(img);
    if (!prepared) {
      return { state: 'UNKNOWN', qty: null, raw: '', diffRatio: 0, pillSide: null };
    }

    const cacheKey = `qtd_buf|${allowColorDigit ? 1 : 0}`;
    const frameSig = hash || computeFastFrameSignature(prepared.imageData);
    const cached = this.getCached<QtdOcrReading>(cacheKey, frameSig);
    if (cached) return cached;

    const wide = isWideBoletaRow(img.width, img.height);
    const rightSlice =
      wide && img.width - Math.round(img.width * 0.56) >= 44
        ? sliceCanvasRight(prepared.canvas, 0.56)
        : null;
    const rCanvas = rightSlice ? rightSlice.canvas : prepared.canvas;
    const rData = rightSlice ? rightSlice.imageData : prepared.imageData;

    const stats = computeLumaStats(rData);
    const pillSide = detectPillSide(rData);

    if (pillSide === null && stats.pmax < 105 && stats.mean < 75) {
      const zeroRes: QtdOcrReading = { state: 'ZERADO', qty: 0, raw: '-', diffRatio: 1, pillSide };
      this.setCached(cacheKey, frameSig, zeroRes);
      return zeroRes;
    }

    const whitelist = '0123456789CVcvIl|-–—';
    const glyphCanvas = buildGlyphOcrCanvas(rCanvas, rData);
    const raw1 = (await this.runLineOcr(glyphCanvas, whitelist, this.psmSingleLine)).replace(/\s+/g, '');
    const p1 = parseQtdText(raw1, {
      meanLuma: stats.mean,
      p75: stats.p75,
      pillSide,
      allowColorDigit,
      diffRatio: 1,
      hasBaseline: false,
      isWide: wide,
    });
    if (p1.state === 'COMPRA' || p1.state === 'VENDA') {
      const res: QtdOcrReading = {
        state: p1.state,
        qty: p1.qty,
        raw: p1.normalized,
        diffRatio: 1,
        pillSide,
      };
      this.setCached(cacheKey, frameSig, res);
      return res;
    }

    const r2 = (await this.runLineOcr(buildStandardOcrCanvas(rData), whitelist, this.psmSingleLine)).replace(/\s+/g, '');
    const p2 = parseQtdText(r2, {
      meanLuma: stats.mean,
      p75: stats.p75,
      pillSide,
      allowColorDigit,
      diffRatio: 1,
      hasBaseline: false,
      isWide: wide,
    });
    if (p2.state === 'COMPRA' || p2.state === 'VENDA') {
      const res: QtdOcrReading = {
        state: p2.state,
        qty: p2.qty,
        raw: p2.normalized,
        diffRatio: 1,
        pillSide,
      };
      this.setCached(cacheKey, frameSig, res);
      return res;
    }

    const finalParsed = parseQtdText(p1.normalized || r2, {
      meanLuma: stats.mean,
      p75: stats.p75,
      pillSide,
      allowColorDigit,
      diffRatio: 1,
      hasBaseline: false,
      isWide: wide,
    });
    const finalRes: QtdOcrReading = {
      state: finalParsed.state,
      qty: finalParsed.qty,
      raw: finalParsed.normalized,
      diffRatio: 1,
      pillSide,
    };
    this.setCached(cacheKey, frameSig, finalRes);
    return finalRes;
  }

  private getCached<T>(key: string, sig: string): T | undefined {
    const entry = this.frameCache.get(key);
    if (!entry) return undefined;
    if (entry.sig === sig && Date.now() - entry.ts <= FRAME_CACHE_TTL_MS) {
      return entry.value as T;
    }
    return undefined;
  }

  private setCached<T>(key: string, sig: string, value: T): void {
    if (this.frameCache.size >= FRAME_CACHE_MAX_KEYS && !this.frameCache.has(key)) {
      const oldestKey = this.frameCache.keys().next().value;
      if (oldestKey !== undefined) this.frameCache.delete(oldestKey);
    }
    this.frameCache.set(key, { sig, ts: Date.now(), value });
  }

  private getFactory(): Promise<ResolvedTesseractFactory> {
    if (!this.factoryPromise) {
      this.factoryPromise = (async () => {
        const mod = (await import(/* @vite-ignore */ TESSERACT_CDN_URL)) as TesseractModuleLike;
        const factory = resolveTesseractFactory(mod);
        this.psmSingleLine = factory.singleLine;
        this.psmSingleWord = factory.singleWord;
        return factory;
      })().catch((err) => {
        this.factoryPromise = null;
        throw err;
      });
    }
    return this.factoryPromise;
  }

  private async spawnWorkerSlot(reportProgress: boolean): Promise<WorkerSlot> {
    const myGen = this.generation;
    this.spawningCount += 1;
    try {
      const factory = await this.getFactory();
      const w = await factory.createWorker(
        'eng',
        factory.lstmOnly,
        reportProgress
          ? {
              logger: (m) => {
                // Only report one-time WASM/traineddata initialization progress — NEVER per-frame
                // "recognizing text" updates (which fire 8–12x/sec and cause severe UI layout jitter).
                if (
                  myGen === this.generation &&
                  this.pool.length === 0 &&
                  this.onProgress &&
                  typeof m.progress === 'number' &&
                  m.status !== 'recognizing text'
                ) {
                  this.onProgress(m.status || 'Carregando OCR', m.progress);
                }
              },
            }
          : undefined
      );
      if (myGen !== this.generation) {
        try {
          await w.terminate();
        } catch {
          // ignore
        }
        throw new Error('OCR worker reiniciado.');
      }
      const slot: WorkerSlot = {
        worker: w,
        busy: false,
        lastPsm: null,
        lastWhitelist: null,
      };
      this.pool.push(slot);
      if (reportProgress && myGen === this.generation && this.onProgress) {
        this.onProgress('ready', 1);
      }
      return slot;
    } finally {
      this.spawningCount = Math.max(0, this.spawningCount - 1);
    }
  }

  async ensureReady(): Promise<TesseractWorkerLike> {
    if (this.pool.length > 0) return this.pool[0].worker;
    if (!this.primaryInitPromise) {
      const myGen = this.generation;
      this.primaryInitPromise = this.spawnWorkerSlot(true).catch((err) => {
        if (myGen === this.generation) {
          this.primaryInitPromise = null;
        }
        throw err;
      });
    }
    const primary = await this.primaryInitPromise;
    return primary.worker;
  }

  /**
   * Pre-warms parallel Tesseract Web Workers while the trader is flat (2 max to avoid CPU/RAM contention with Profit Pro).
   */
  async warmupPool(desiredSize = 1): Promise<void> {
    try {
      await this.ensureReady();
      const target = Math.max(1, Math.min(OCR_WORKER_POOL_SIZE, Math.floor(desiredSize)));
      const needed = Math.max(0, target - (this.pool.length + this.spawningCount));
      if (needed <= 0) return;
      await Promise.allSettled(Array.from({ length: needed }, () => this.spawnWorkerSlot(false)));
    } catch {
      // Ignore background warmup errors; normal acquireSlot will retry if needed
    }
  }

  isReady(): boolean {
    return this.pool.length > 0;
  }

  private async acquireSlot(): Promise<WorkerSlot> {
    // Make sure primary worker is initialized first so CDN & eng.traineddata are warmed once
    if (this.pool.length === 0) {
      await this.ensureReady();
    }

    const idle = this.pool.find((s) => !s.busy);
    if (idle) {
      idle.busy = true;
      return idle;
    }

    // Scale pool lazily up to OCR_WORKER_POOL_SIZE (3 parallel Web Workers) on concurrent calls
    if (this.pool.length + this.spawningCount < OCR_WORKER_POOL_SIZE) {
      try {
        const extra = await this.spawnWorkerSlot(false);
        if (!extra.busy) {
          extra.busy = true;
          return extra;
        }
      } catch {
        // Fall through to wait for an existing worker if extra spawn failed
      }
    }

    // Check once more if any slot became idle while awaiting
    const idleNow = this.pool.find((s) => !s.busy);
    if (idleNow) {
      idleNow.busy = true;
      return idleNow;
    }

    return new Promise<WorkerSlot>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  private releaseSlot(slot: WorkerSlot): void {
    if (!this.pool.includes(slot)) {
      slot.busy = false;
      return;
    }
    const next = this.waiters.shift();
    if (next) {
      slot.busy = true;
      next.resolve(slot);
    } else {
      slot.busy = false;
    }
  }

  private async runLineOcr(canvas: HTMLCanvasElement, whitelist: string, psm?: PsmValue): Promise<string> {
    const myGen = this.generation;
    const slot = await this.acquireSlot();
    try {
      if (myGen !== this.generation) return '';
      const targetPsm = psm ?? this.psmSingleLine;
      if (slot.lastPsm !== targetPsm || slot.lastWhitelist !== whitelist) {
        await slot.worker.setParameters({
          tessedit_pageseg_mode: targetPsm,
          tessedit_char_whitelist: whitelist,
        });
        slot.lastPsm = targetPsm;
        slot.lastWhitelist = whitelist;
      }
      const res = await slot.worker.recognize(canvas);
      return (res.data?.text ?? '').replace(/[\r\n\s]+/g, ' ').trim();
    } finally {
      this.releaseSlot(slot);
    }
  }

  async readQtd(
    source: OcrFrameSource,
    roi: SensorRoiRect,
    baseline: RgbaBuffer | null,
    allowColorDigit: boolean
  ): Promise<QtdOcrReading> {
    const cap = extractVideoRoiImageData(source, roi);
    if (!cap) return { state: 'UNKNOWN', qty: null, raw: 'NO_VIDEO', diffRatio: 0, pillSide: null };

    const wide = isWideBoletaRow(cap.width, cap.height);
    const occ = isBoletaRowOccludedBuffer(cap.imageData, baseline);
    if (occ.occluded) {
      return { state: 'OCCLUDED', qty: null, raw: 'OCCLUDED', diffRatio: occ.ratioFull, pillSide: null };
    }
    // Fast-path: pixel-diff < 0.6% against ZERADO baseline -> instant ZERADO with ZERO OCR CPU!
    if (baseline && occ.ratioFull < 0.006) {
      return { state: 'ZERADO', qty: 0, raw: '-', diffRatio: occ.ratioFull, pillSide: null };
    }

    const cacheKey = roiCacheKey('qtd', roi, `${allowColorDigit ? 1 : 0}:${baseline ? 1 : 0}`);
    const frameSig = computeFastFrameSignature(cap.imageData);
    const cached = this.getCached<QtdOcrReading>(cacheKey, frameSig);
    if (cached) {
      return { ...cached, diffRatio: occ.ratioFull };
    }

    const rightSlice =
      wide && cap.width - Math.round(cap.width * 0.56) >= 44 ? sliceCanvasRight(cap.canvas, 0.56) : null;
    const rCanvas = rightSlice ? rightSlice.canvas : cap.canvas;
    const rData = rightSlice ? rightSlice.imageData : cap.imageData;

    const stats = computeLumaStats(rData);
    const pillSide = detectPillSide(rData);

    if (pillSide === null && stats.pmax < 105 && stats.mean < 75) {
      const zeroRes: QtdOcrReading = { state: 'ZERADO', qty: 0, raw: '-', diffRatio: occ.ratioFull, pillSide };
      this.setCached(cacheKey, frameSig, zeroRes);
      return zeroRes;
    }

    const whitelist = '0123456789CVcvIl|-–—';
    const glyphCanvas = buildGlyphOcrCanvas(rCanvas, rData);
    const raw1 = (await this.runLineOcr(glyphCanvas, whitelist, this.psmSingleLine)).replace(/\s+/g, '');
    const p1 = parseQtdText(raw1, {
      meanLuma: stats.mean,
      p75: stats.p75,
      pillSide,
      allowColorDigit,
      diffRatio: occ.ratioFull,
      hasBaseline: Boolean(baseline),
      isWide: wide,
    });
    if (p1.state === 'COMPRA' || p1.state === 'VENDA') {
      const res: QtdOcrReading = {
        state: p1.state,
        qty: p1.qty,
        raw: p1.normalized,
        diffRatio: occ.ratioFull,
        pillSide,
      };
      this.setCached(cacheKey, frameSig, res);
      return res;
    }

    // Single fallback pass (2 passes max instead of 4) to keep CPU contention low
    const passes: Array<{ build: () => HTMLCanvasElement; psm: PsmValue }> = [
      { build: () => buildStandardOcrCanvas(rData), psm: this.psmSingleLine },
    ];
    let bestRaw = p1.normalized;
    for (const pass of passes) {
      const r2 = (await this.runLineOcr(pass.build(), whitelist, pass.psm)).replace(/\s+/g, '');
      const p2 = parseQtdText(r2, {
        meanLuma: stats.mean,
        p75: stats.p75,
        pillSide,
        allowColorDigit: false,
        diffRatio: occ.ratioFull,
        hasBaseline: Boolean(baseline),
        isWide: wide,
      });
      if (p2.state === 'COMPRA' || p2.state === 'VENDA') {
        const res: QtdOcrReading = {
          state: p2.state,
          qty: p2.qty,
          raw: p2.normalized,
          diffRatio: occ.ratioFull,
          pillSide,
        };
        this.setCached(cacheKey, frameSig, res);
        return res;
      }
      if (r2 && !bestRaw) bestRaw = r2;
    }

    const finalParsed = parseQtdText(bestRaw, {
      meanLuma: stats.mean,
      p75: stats.p75,
      pillSide,
      allowColorDigit,
      diffRatio: occ.ratioFull,
      hasBaseline: Boolean(baseline),
      isWide: wide,
    });
    const finalRes: QtdOcrReading = {
      state: finalParsed.state,
      qty: finalParsed.qty,
      raw: finalParsed.normalized,
      diffRatio: occ.ratioFull,
      pillSide,
    };
    this.setCached(cacheKey, frameSig, finalRes);
    return finalRes;
  }

  async readMoney(source: OcrFrameSource, roi: SensorRoiRect): Promise<{ value: number | null; raw: string }> {
    const cap = extractVideoRoiImageData(source, roi);
    if (!cap) return { value: null, raw: '' };

    const cacheKey = roiCacheKey('money', roi);
    const frameSig = computeFastFrameSignature(cap.imageData);
    const cached = this.getCached<{ value: number | null; raw: string }>(cacheKey, frameSig);
    if (cached) return cached;

    const wide = isWideBoletaRow(cap.width, cap.height);
    const rightSlice =
      wide && cap.width - Math.round(cap.width * 0.36) >= 48 ? sliceCanvasRight(cap.canvas, 0.36) : null;
    const candidates = rightSlice ? [rightSlice.imageData, cap.imageData] : [cap.imageData];

    for (const data of candidates) {
      const isRed = detectRedText(data);
      const stats = computeLumaStats(data);
      if (!isRed && stats.pmax < 75 && stats.mean < 42) continue;
      const canvas = buildStandardOcrCanvas(data);
      const raw = await this.runLineOcr(canvas, '0123456789R$.,-+–— ', this.psmSingleLine);
      const value = parseMoneyOcr(raw, isRed);
      if (value != null) {
        const res = { value, raw };
        this.setCached(cacheKey, frameSig, res);
        if (/^(?:(?:US|R)\s*[$S]\s*)?[-–—+]?\s*\d[\d.,\s]*$/i.test(raw.trim())) {
          this.fastMoneyReader.learn(data, raw);
        }
        this.hfValueCache.set(`res_aberto|${computeRoiChangeHash(cap.imageData, true)}`, value, raw);
        return res;
      }
    }
    const empty = { value: null, raw: '' };
    this.setCached(cacheKey, frameSig, empty);
    return empty;
  }

  async readPrice(
    source: OcrFrameSource,
    roi: SensorRoiRect,
    ativoBase: string,
    fastSinglePass = false
  ): Promise<{ value: number | null; raw: string }> {
    const cap = extractVideoRoiImageData(source, roi);
    if (!cap) return { value: null, raw: '' };

    const cacheKey = roiCacheKey('price', roi, ativoBase);
    const frameSig = computeFastFrameSignature(cap.imageData);
    const cached = this.getCached<{ value: number | null; raw: string }>(cacheKey, frameSig);
    if (cached) return cached;

    const wide = isWideBoletaRow(cap.width, cap.height);
    const rightSlice =
      wide && cap.width - Math.round(cap.width * 0.36) >= 48 ? sliceCanvasRight(cap.canvas, 0.36) : null;
    const candidates = rightSlice
      ? [
          { canvas: rightSlice.canvas, data: rightSlice.imageData },
          { canvas: cap.canvas, data: cap.imageData },
        ]
      : [{ canvas: cap.canvas, data: cap.imageData }];

    for (const item of candidates) {
      const stats = computeLumaStats(item.data);
      if (stats.pmax < 75 && stats.mean < 42) continue;
      const canvas = buildStandardOcrCanvas(item.data);
      // Strictly numeric whitelist so '5' never becomes '$' and '6' never becomes 'c'
      const raw = await this.runLineOcr(canvas, '0123456789., ', this.psmSingleLine);
      const value = parsePriceOcr(raw);
      if (value != null && (!ativoBase || value > 0)) {
        const res = { value, raw };
        this.setCached(cacheKey, frameSig, res);
        if (/^\d[\d.,\s]*$/.test(raw.trim())) {
          this.fastPriceReader.learn(item.data, raw);
        }
        this.hfValueCache.set(`ultimo|${computeRoiChangeHash(cap.imageData, false)}`, value, raw);
        return res;
      }
      // Fallback for bright digits on colored Profit Pro chart/DOM LAST tags (skipped in fastSinglePass mode)
      if (!fastSinglePass && stats.mean < 145) {
        const glyphCanvas = buildGlyphOcrCanvas(item.canvas, item.data);
        const rawGlyph = await this.runLineOcr(glyphCanvas, '0123456789., ', this.psmSingleLine);
        const valGlyph = parsePriceOcr(rawGlyph);
        if (valGlyph != null && (!ativoBase || valGlyph > 0)) {
          const res = { value: valGlyph, raw: rawGlyph };
          this.setCached(cacheKey, frameSig, res);
          return res;
        }
      }
      if (fastSinglePass) break;
    }
    const empty = { value: null, raw: '' };
    this.setCached(cacheKey, frameSig, empty);
    return empty;
  }

  async readBidAsk(
    source: OcrFrameSource,
    roi: SensorRoiRect,
    ativoBase: string
  ): Promise<{ bid: number | null; ask: number | null; raw: string }> {
    const cap = extractVideoRoiImageData(source, roi);
    if (!cap) return { bid: null, ask: null, raw: '' };

    const cacheKey = roiCacheKey('bidask', roi, ativoBase);
    const frameSig = computeFastFrameSignature(cap.imageData);
    const cached = this.getCached<{ bid: number | null; ask: number | null; raw: string }>(cacheKey, frameSig);
    if (cached) return cached;

    const stats = computeLumaStats(cap.imageData);
    if (stats.pmax < 75 && stats.mean < 42) {
      const empty = { bid: null, ask: null, raw: '' };
      this.setCached(cacheKey, frameSig, empty);
      return empty;
    }

    const canvas = buildStandardOcrCanvas(cap.imageData);
    const raw = await this.runLineOcr(canvas, '0123456789.,BidAsk: ', this.psmSingleLine);
    const parsed = parseBidAskText(raw, ativoBase);
    const res = { ...parsed, raw };
    this.setCached(cacheKey, frameSig, res);
    return res;
  }

  async terminate(): Promise<void> {
    this.generation += 1;
    this.frameCache.clear();
    this.hfValueCache.clear();
    this.fastPriceReader.clear();
    this.fastMoneyReader.clear();
    this.fastHitCount = 0;
    this.primaryInitPromise = null;
    const pendingWaiters = this.waiters.splice(0, this.waiters.length);
    for (const waiter of pendingWaiters) {
      waiter.reject(new Error('OCR worker encerrado.'));
    }
    const slots = this.pool.splice(0, this.pool.length);
    await Promise.allSettled(
      slots.map(async (s) => {
        try {
          await s.worker.terminate();
        } catch {
          // ignore
        }
      })
    );
  }
}
