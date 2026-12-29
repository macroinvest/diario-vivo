using System.Buffers.Binary;
using System.Diagnostics;
using System.IO.Compression;
using System.Text;
using System.Text.Json;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;
using DiarioVivo.Engine.Rtd;
using DiarioVivo.Engine.Video;

namespace DiarioVivo.Engine.Capture;

public sealed class CapturedMaskFrame
{
    public long TsMs { get; init; }
    public ulong Hash64 { get; init; }
    public string Hash { get; init; } = "";
    public int Width { get; init; }
    public int Height { get; init; }
    public byte[] Bgra { get; init; } = Array.Empty<byte>();
}

public sealed class SealedTradeBundle
{
    public int BundleId { get; init; }
    public string Side { get; init; } = "COMPRA";
    public long StartedMs { get; init; }
    public long ClosedMs { get; set; }
    public List<CapturedMaskFrame> RdBefore { get; } = new();
    public List<CapturedMaskFrame> RdAfter { get; } = new();
    public Dictionary<string, List<CapturedMaskFrame>> Frames { get; } = new()
    {
        ["qtd"] = new(),
        ["medio"] = new(),
        ["res_aberto"] = new(),
        ["ultimo"] = new(),
        ["bid_ask"] = new(),
    };
    public Dictionary<string, RtdQuoteDto> RtdEntrySnapshot { get; init; } = new();
    public Dictionary<string, List<RtdTickDto>> RtdTicksBySym { get; set; } = new();
}

/// <summary>
/// Zero-GDI DXGI Shared-VRAM Boleta Watcher (v2.0.6, 15 Hz idle / 30 Hz in-position):
/// - Reads ONLY the compact Boleta union bounding box (~300 KB) directly from NativeVideoEngine's
///   shared DXGI Desktop Duplication VRAM surface via CopySubresourceRegion!
/// - ZERO GetDC(0) / BitBlt desktop locks during live trading -> ZERO Windows mouse cursor lag
///   and ZERO Profit Pro UI freezes!
/// - When the desktop did not repaint since the last tick, returns in ~0.01 ms with 0 GPU/CPU work.
/// - Never alters system-wide Windows timer resolution (no timeBeginPeriod).
/// - Transparently falls back to ReusableGdiCapture ONLY on non-DXGI monitors (e.g. RDP/DisplayLink).
/// </summary>
public sealed unsafe class BoletaWatcher : IDisposable
{
    private const int MaxUnionWidth = 1000;
    private const int MaxUnionHeight = 600;

    private readonly ProfitRtdClient _rtd;
    private readonly NativeVideoEngine? _videoEngine;
    private readonly CancellationTokenSource _cts = new();
    private readonly object _lock = new();
    private readonly Queue<SealedTradeBundle> _sealedQueue = new();
    private readonly List<CapturedMaskFrame> _idleRdRing = new();

    private bool _enabled;
    private int _idleHz = 30;
    private int _activeHz = 90;
    private Dictionary<string, RoiRectDto> _rois = new(StringComparer.OrdinalIgnoreCase);
    private string _boletaBackend = "dxgi_zero_gdi";

    private string _phase = "IDLE";
    private bool _inPosition;
    private string? _activeSide;
    private long? _activeStartedMs;
    private long? _lastClosedMs;
    private double _actualHz;
    private int _nextBundleId = 1;
    private int? _activeBundleId;
    private int _lastBuyPx;
    private int _lastRedPx;
    private int _lastBrightPx;
    private string? _lastError;

    private Thread? _worker;

    public BoletaWatcher(ProfitRtdClient rtd, NativeVideoEngine? videoEngine = null)
    {
        _rtd = rtd;
        _videoEngine = videoEngine;
    }

    public string CurrentBackend
    {
        get { lock (_lock) return _boletaBackend; }
    }

    public void Start()
    {
        _worker = new Thread(WatchLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.BoletaWatcher",
            Priority = ThreadPriority.BelowNormal,
        };
        _worker.Start();
    }

    public BundleConfigResponse Configure(BundleConfigRequest req)
    {
        lock (_lock)
        {
            _enabled = req.enabled;
            // Zero-GDI DXGI cadence: 30 Hz flat (~33ms), 90 Hz in-position (~11ms) — unchanged pixels return in ~0.01ms
            _idleHz = Math.Clamp(req.idleHz <= 0 ? 30 : req.idleHz, 10, 60);
            _activeHz = Math.Clamp(req.activeHz <= 0 ? 90 : req.activeHz, 20, 120);
            _rois = req.rois != null
                ? new Dictionary<string, RoiRectDto>(req.rois, StringComparer.OrdinalIgnoreCase)
                : new Dictionary<string, RoiRectDto>(StringComparer.OrdinalIgnoreCase);

            if (req.reset)
            {
                _sealedQueue.Clear();
                _idleRdRing.Clear();
                _inPosition = false;
                _activeSide = null;
                _activeStartedMs = null;
                _phase = "IDLE";
                _activeBundleId = null;
            }

            return new BundleConfigResponse
            {
                ok = true,
                enabled = _enabled,
                connectorVersion = EngineConstants.Version,
            };
        }
    }

    public BundleStatusResponse GetStatus()
    {
        lock (_lock)
        {
            return new BundleStatusResponse
            {
                ok = true,
                enabled = _enabled,
                connectorVersion = EngineConstants.Version,
                phase = _phase,
                inPosition = _inPosition,
                side = _activeSide,
                startedMs = _activeStartedMs,
                lastClosedMs = _lastClosedMs,
                actualHz = Math.Round(_actualHz, 1),
                activeBundleId = _activeBundleId,
                sealedCount = _sealedQueue.Count,
                lastBuyPx = _lastBuyPx,
                lastRedPx = _lastRedPx,
                lastBrightPx = _lastBrightPx,
                lastError = _lastError,
                boletaBackend = _boletaBackend,
            };
        }
    }

    public BundleProbeResponse ProbeMonitors(BundleProbeRequest req)
    {
        var resp = new BundleProbeResponse { ok = true };
        if (req.relRect == null) return resp;
        var monitors = Win32Native.EnumerateMonitors();
        foreach (var m in monitors)
        {
            int left = m.left + (int)Math.Round(req.relRect.x * m.width);
            int top = m.top + (int)Math.Round(req.relRect.y * m.height);
            int w = Math.Max(4, Math.Min(400, (int)Math.Round(req.relRect.w * m.width)));
            int h = Math.Max(4, Math.Min(200, (int)Math.Round(req.relRect.h * m.height)));
            var bgra = Win32Native.CaptureScreenRectBgra(left, top, w, h);
            if (bgra == null) continue;
            var rgba = new byte[bgra.Length];
            for (int i = 0; i < bgra.Length; i += 4)
            {
                rgba[i] = bgra[i + 2];
                rgba[i + 1] = bgra[i + 1];
                rgba[i + 2] = bgra[i];
                rgba[i + 3] = 255;
            }
            resp.probes.Add(new BundleProbeItemDto
            {
                monitorIndex = m.index,
                width = w,
                height = h,
                rgbaB64 = Convert.ToBase64String(rgba),
            });
        }
        return resp;
    }

    public (byte[]? dvbdBytes, int remaining) PopSealedBundleBinary()
    {
        SealedTradeBundle? bundle;
        int remaining;
        lock (_lock)
        {
            if (_sealedQueue.Count == 0) return (null, 0);
            bundle = _sealedQueue.Dequeue();
            remaining = _sealedQueue.Count;
        }
        return (SerializeDvbdV1Zlib(bundle, remaining), remaining);
    }

    private void WatchLoop()
    {
        var sw = Stopwatch.StartNew();
        using var unionSurface = new ReusableGdiCapture();
        using var fallbackSurface = new ReusableGdiCapture();

        // Reusable RAM buffers for Zero-GDI DXGI sub-rect capture (0 per-tick allocations!)
        byte[] dxgiUnionBuf = Array.Empty<byte>();
        byte[] dxgiSingleBuf = Array.Empty<byte>();
        ulong lastDxgiUnionSeq = 0;
        int lastUnionL = int.MinValue, lastUnionT = int.MinValue, lastUnionW = 0, lastUnionH = 0;

        SealedTradeBundle? active = null;
        int openStreak = 0;
        int flatStreak = 0;
        int flipStreak = 0;
        int loopCount = 0;
        long hzWindowStart = sw.ElapsedMilliseconds;
        long lastIdleRdMs = 0;

        // Cached pill state when DXGI reports desktop pixels completely unchanged (0 GPU/CPU work!)
        bool hasCachedPill = false;
        int cachedBuyPx = 0, cachedRedPx = 0, cachedBrightPx = 0;
        bool cachedWhiteOccluded = false;
        string? cachedSide = null;

        while (!_cts.Token.IsCancellationRequested)
        {
            bool enabled;
            int idleHz, activeHz;
            Dictionary<string, RoiRectDto> rois;
            lock (_lock)
            {
                enabled = _enabled;
                idleHz = _idleHz;
                activeHz = _activeHz;
                // _rois is replaced atomically on Configure(), so reading the reference avoids per-tick heap allocs
                rois = _rois;
            }

            if (!enabled || !rois.TryGetValue("qtd", out var qtdRoi) || qtdRoi.width <= 0 || qtdRoi.height <= 0)
            {
                if (active != null)
                {
                    CapturePostCloseResDia(active, rois, fallbackSurface, ref dxgiSingleBuf);
                    SealActiveBundle(active);
                    active = null;
                }
                openStreak = 0;
                flatStreak = 0;
                hasCachedPill = false;
                lastDxgiUnionSeq = 0;
                lock (_lock)
                {
                    _phase = "IDLE";
                    _inPosition = false;
                    _activeSide = null;
                    _activeStartedMs = null;
                    _actualHz = 0;
                    _activeBundleId = null;
                }
                if (_cts.Token.WaitHandle.WaitOne(150)) break;
                continue;
            }

            long tickStart = sw.ElapsedMilliseconds;
            long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            bool includeUltimoFallback = !_rtd.IsRtdConnected;

            bool wantIdleRd = active == null && (nowMs - lastIdleRdMs >= 800) &&
                              rois.TryGetValue("res_dia", out var idleRdRoi) && idleRdRoi.width > 0 && idleRdRoi.height > 0;

            // Compute compact capture bounding box (Qtd only when flat; active union box while in position)
            int boxLeft, boxTop, boxW, boxH;
            bool isActiveUnion = false;
            if (active != null && TryComputeUnionBounds(rois, includeUltimoFallback, out int uL, out int uT, out int uW, out int uH) &&
                ContainsRect(uL, uT, uW, uH, qtdRoi))
            {
                boxLeft = uL;
                boxTop = uT;
                boxW = uW;
                boxH = uH;
                isActiveUnion = true;
            }
            else
            {
                boxLeft = qtdRoi.left;
                boxTop = qtdRoi.top;
                boxW = qtdRoi.width;
                boxH = qtdRoi.height;
            }

            // Reset DXGI change-seq whenever bounding box geometry changes (e.g. idle -> in-position expansion)
            if (boxLeft != lastUnionL || boxTop != lastUnionT || boxW != lastUnionW || boxH != lastUnionH)
            {
                lastDxgiUnionSeq = 0;
                lastUnionL = boxLeft;
                lastUnionT = boxTop;
                lastUnionW = boxW;
                lastUnionH = boxH;
            }

            int neededBytes = boxW * boxH * 4;
            if (dxgiUnionBuf.Length < neededBytes)
            {
                dxgiUnionBuf = new byte[neededBytes];
            }

            // FAST ZERO-GDI PATH: read directly from NativeVideoEngine's shared DXGI VRAM surface (0 GetDC/BitBlt locks!)
            bool usedZeroGdi = false;
            bool dxgiChanged = false;
            bool hasSurfacePixels = false;
            bool pixelsInDxgiBuf = false;

            if (_videoEngine != null &&
                _videoEngine.TryReadBoletaBoxZeroGdi(boxLeft, boxTop, boxW, boxH, dxgiUnionBuf, ref lastDxgiUnionSeq, out dxgiChanged))
            {
                usedZeroGdi = true;
                pixelsInDxgiBuf = true;
                hasSurfacePixels = dxgiChanged || hasCachedPill;
            }
            else
            {
                // Transparent GDI fallback ONLY if DXGI is unavailable or rect sits on a secondary monitor
                lastDxgiUnionSeq = 0;
                if (unionSurface.CaptureScreenRect(boxLeft, boxTop, boxW, boxH))
                {
                    hasSurfacePixels = true;
                    dxgiChanged = true;
                }
            }

            if (hasSurfacePixels)
            {
                int buyPx, redPx, brightPx;
                bool isWhiteOccluded;
                string? side;

                if (usedZeroGdi && !dxgiChanged && hasCachedPill)
                {
                    // Desktop pixels completely unchanged -> zero pixel scan!
                    buyPx = cachedBuyPx;
                    redPx = cachedRedPx;
                    brightPx = cachedBrightPx;
                    isWhiteOccluded = cachedWhiteOccluded;
                    side = cachedSide;
                }
                else
                {
                    int qtdRelX = qtdRoi.left - boxLeft;
                    int qtdRelY = qtdRoi.top - boxTop;
                    if (pixelsInDxgiBuf)
                    {
                        fixed (byte* p = dxgiUnionBuf)
                        {
                            (buyPx, redPx, brightPx, isWhiteOccluded) = AnalyzePillPixelsPtr(
                                p, boxW, boxH, qtdRelX, qtdRelY, qtdRoi.width, qtdRoi.height);
                        }
                    }
                    else
                    {
                        (buyPx, redPx, brightPx, isWhiteOccluded) = AnalyzePillPixelsPtr(
                            (byte*)unionSurface.BitsPtr, unionSurface.Width, unionSurface.Height,
                            qtdRelX, qtdRelY, qtdRoi.width, qtdRoi.height);
                    }
                    side = DetectPillSide(buyPx, redPx, qtdRoi.width, qtdRoi.height);

                    cachedBuyPx = buyPx;
                    cachedRedPx = redPx;
                    cachedBrightPx = brightPx;
                    cachedWhiteOccluded = isWhiteOccluded;
                    cachedSide = side;
                    hasCachedPill = true;
                }

                lock (_lock)
                {
                    _lastBuyPx = buyPx;
                    _lastRedPx = redPx;
                    _lastBrightPx = brightPx;
                    _boletaBackend = usedZeroGdi ? "dxgi_zero_gdi" : "gdi_fallback";
                    _lastError = isWhiteOccluded ? "Boleta temporariamente coberta" : null;
                }

                if (active == null)
                {
                    // Sample Res. do Dia at ~1.5 Hz while flat using Zero-GDI DXGI first so every trade has clean rdBefore
                    if (!isWhiteOccluded && side == null && wantIdleRd &&
                        rois.TryGetValue("res_dia", out var rdRoi) && rdRoi.width > 0 && rdRoi.height > 0)
                    {
                        lastIdleRdMs = nowMs;
                        var rdFrame = CaptureSingleMaskZeroGdiOrFallback(rdRoi, nowMs, ref dxgiSingleBuf, fallbackSurface);
                        if (rdFrame != null)
                        {
                            lock (_lock)
                            {
                                _idleRdRing.Add(rdFrame);
                                if (_idleRdRing.Count > 5) _idleRdRing.RemoveRange(0, _idleRdRing.Count - 5);
                            }
                        }
                    }

                    if (side != null && !isWhiteOccluded)
                    {
                        openStreak++;
                        if (openStreak >= 2)
                        {
                            int id = Interlocked.Increment(ref _nextBundleId);
                            var entrySnap = _rtd.BeginTradeTickCollection();
                            active = new SealedTradeBundle
                            {
                                BundleId = id,
                                Side = side,
                                StartedMs = nowMs,
                                RtdEntrySnapshot = entrySnap,
                            };
                            lock (_lock)
                            {
                                foreach (var f in _idleRdRing) active.RdBefore.Add(f);
                            }

                            // Immediately capture initial union of all active masks on entry via Zero-GDI DXGI!
                            if (TryComputeUnionBounds(rois, includeUltimoFallback, out int eL, out int eT, out int eW, out int eH))
                            {
                                int eBytes = eW * eH * 4;
                                if (dxgiUnionBuf.Length < eBytes) dxgiUnionBuf = new byte[eBytes];
                                ulong entrySeq = 0;
                                bool entryZeroGdi = _videoEngine != null &&
                                    _videoEngine.TryReadBoletaBoxZeroGdi(eL, eT, eW, eH, dxgiUnionBuf, ref entrySeq, out _);
                                if (entryZeroGdi)
                                {
                                    fixed (byte* ep = dxgiUnionBuf)
                                    {
                                        CaptureAllActiveMasksPtr(active, rois, nowMs, ep, eL, eT, eW, eH, ref dxgiSingleBuf, fallbackSurface, includeUltimoFallback);
                                    }
                                    lastUnionL = eL;
                                    lastUnionT = eT;
                                    lastUnionW = eW;
                                    lastUnionH = eH;
                                    lastDxgiUnionSeq = entrySeq;
                                }
                                else if (unionSurface.CaptureScreenRect(eL, eT, eW, eH))
                                {
                                    CaptureAllActiveMasksPtr(active, rois, nowMs, (byte*)unionSurface.BitsPtr, eL, eT, eW, eH, ref dxgiSingleBuf, fallbackSurface, includeUltimoFallback);
                                }
                            }

                            openStreak = 0;
                            flatStreak = 0;
                            lock (_lock)
                            {
                                _inPosition = true;
                                _activeSide = side;
                                _activeStartedMs = nowMs;
                                _phase = "IN_POSITION";
                                _activeBundleId = id;
                            }
                        }
                    }
                    else
                    {
                        openStreak = 0;
                    }
                }
                else
                {
                    // While in position, hash EVERY active mask in-place from the shared DXGI buffer
                    // ONLY when pixels actually changed (0 CPU work on static ticks, captures every MEP/MEN/partial tick!)
                    if (!isWhiteOccluded && dxgiChanged)
                    {
                        if (isActiveUnion && pixelsInDxgiBuf)
                        {
                            fixed (byte* p = dxgiUnionBuf)
                            {
                                CaptureAllActiveMasksPtr(active, rois, nowMs, p, boxLeft, boxTop, boxW, boxH, ref dxgiSingleBuf, fallbackSurface, includeUltimoFallback);
                            }
                        }
                        else if (isActiveUnion && !pixelsInDxgiBuf)
                        {
                            CaptureAllActiveMasksPtr(active, rois, nowMs, (byte*)unionSurface.BitsPtr, boxLeft, boxTop, unionSurface.Width, unionSurface.Height, ref dxgiSingleBuf, fallbackSurface, includeUltimoFallback);
                        }
                        else
                        {
                            CaptureAllActiveMasksPtr(active, rois, nowMs, null, 0, 0, 0, 0, ref dxgiSingleBuf, fallbackSurface, includeUltimoFallback);
                        }
                    }

                    if (side == null && !isWhiteOccluded)
                    {
                        flipStreak = 0;
                        flatStreak++;
                        // 3 consecutive flat ticks (~33ms at 90 Hz) debounces single-frame flicker while separating rapid scalps
                        if (flatStreak >= 3)
                        {
                            CapturePostCloseResDia(active, rois, fallbackSurface, ref dxgiSingleBuf);
                            SealActiveBundle(active);
                            long closedAt = active.ClosedMs;
                            active = null;
                            flatStreak = 0;
                            lastDxgiUnionSeq = 0;
                            lock (_lock)
                            {
                                _inPosition = false;
                                _activeSide = null;
                                _activeStartedMs = null;
                                _lastClosedMs = closedAt;
                                _phase = "IDLE";
                                _activeBundleId = null;
                            }
                        }
                    }
                    else if (side != null && side != active.Side && !isWhiteOccluded)
                    {
                        // Direct reversal / flip without flat gap: seal old bundle cleanly and immediately open new one
                        flatStreak = 0;
                        flipStreak++;
                        if (flipStreak >= 3)
                        {
                            CapturePostCloseResDia(active, rois, fallbackSurface, ref dxgiSingleBuf);
                            SealActiveBundle(active);
                            long closedAt = active.ClosedMs;

                            int newId = Interlocked.Increment(ref _nextBundleId);
                            var entrySnap = _rtd.BeginTradeTickCollection();
                            active = new SealedTradeBundle
                            {
                                BundleId = newId,
                                Side = side,
                                StartedMs = nowMs,
                                RtdEntrySnapshot = entrySnap,
                            };
                            lock (_lock)
                            {
                                if (active.RdBefore.Count == 0 && _idleRdRing.Count > 0)
                                {
                                    foreach (var f in _idleRdRing) active.RdBefore.Add(f);
                                }
                            }
                            flipStreak = 0;
                            lastDxgiUnionSeq = 0;
                            lock (_lock)
                            {
                                _inPosition = true;
                                _activeSide = side;
                                _activeStartedMs = nowMs;
                                _lastClosedMs = closedAt;
                                _phase = "IN_POSITION";
                                _activeBundleId = newId;
                            }
                        }
                    }
                    else
                    {
                        flatStreak = 0;
                        flipStreak = 0;
                    }
                }
            }

            loopCount++;
            long elapsedHzWin = sw.ElapsedMilliseconds - hzWindowStart;
            if (elapsedHzWin >= 1000)
            {
                double hz = loopCount * 1000.0 / Math.Max(1, elapsedHzWin);
                lock (_lock) _actualHz = hz;
                loopCount = 0;
                hzWindowStart = sw.ElapsedMilliseconds;
            }

            int targetHz = active != null ? activeHz : idleHz;
            int targetMs = Math.Max(10, 1000 / Math.Max(10, targetHz));
            int spent = (int)(sw.ElapsedMilliseconds - tickStart);
            int waitMs = Math.Max(1, targetMs - spent);
            if (_cts.Token.WaitHandle.WaitOne(waitMs)) break;
        }
    }

    private static readonly string[] ActiveKindsWithUltimo = { "qtd", "medio", "res_aberto", "ultimo", "bid_ask" };
    private static readonly string[] ActiveKindsNoUltimo = { "qtd", "medio", "res_aberto" };

    private static bool TryComputeUnionBounds(
        Dictionary<string, RoiRectDto> rois,
        bool includeUltimoFallback,
        out int unionLeft,
        out int unionTop,
        out int unionW,
        out int unionH)
    {
        unionLeft = int.MaxValue;
        unionTop = int.MaxValue;
        int maxRight = int.MinValue;
        int maxBottom = int.MinValue;
        int validCount = 0;

        string[] kinds = includeUltimoFallback ? ActiveKindsWithUltimo : ActiveKindsNoUltimo;
        for (int i = 0; i < kinds.Length; i++)
        {
            if (!rois.TryGetValue(kinds[i], out var r) || r.width <= 0 || r.height <= 0) continue;
            if (r.left < unionLeft) unionLeft = r.left;
            if (r.top < unionTop) unionTop = r.top;
            if (r.left + r.width > maxRight) maxRight = r.left + r.width;
            if (r.top + r.height > maxBottom) maxBottom = r.top + r.height;
            validCount++;
        }

        if (validCount == 0)
        {
            unionLeft = unionTop = unionW = unionH = 0;
            return false;
        }

        unionW = maxRight - unionLeft;
        unionH = maxBottom - unionTop;
        if (unionW <= 0 || unionH <= 0 || unionW > MaxUnionWidth || unionH > MaxUnionHeight)
        {
            unionLeft = unionTop = unionW = unionH = 0;
            return false;
        }
        return true;
    }

    private static bool ContainsRect(int uLeft, int uTop, int uW, int uH, RoiRectDto r)
    {
        return r.left >= uLeft &&
               r.top >= uTop &&
               r.left + r.width <= uLeft + uW &&
               r.top + r.height <= uTop + uH;
    }

    private CapturedMaskFrame? CaptureSingleMaskZeroGdiOrFallback(
        RoiRectDto r,
        long tsMs,
        ref byte[] singleBuf,
        ReusableGdiCapture fallbackSurface)
    {
        int bytes = r.width * r.height * 4;
        if (bytes <= 0) return null;
        if (singleBuf.Length < bytes) singleBuf = new byte[bytes];

        ulong seq = 0;
        if (_videoEngine != null &&
            _videoEngine.TryReadBoletaBoxZeroGdi(r.left, r.top, r.width, r.height, singleBuf, ref seq, out _))
        {
            fixed (byte* p = singleBuf)
            {
                ulong hash64 = HashSubRectFnv1aPtr(p, r.width, r.height, 0, 0, r.width, r.height);
                byte[] copy = new byte[bytes];
                Buffer.BlockCopy(singleBuf, 0, copy, 0, bytes);
                return new CapturedMaskFrame
                {
                    TsMs = tsMs,
                    Hash64 = hash64,
                    Hash = hash64.ToString("x16"),
                    Width = r.width,
                    Height = r.height,
                    Bgra = copy,
                };
            }
        }

        if (!fallbackSurface.CaptureScreenRect(r.left, r.top, r.width, r.height)) return null;
        ulong gdiHash = fallbackSurface.HashSubRectFnv1a(0, 0, r.width, r.height);
        byte[]? gdiBgra = fallbackSurface.CopySubRectBgra(0, 0, r.width, r.height);
        if (gdiBgra == null) return null;
        return new CapturedMaskFrame
        {
            TsMs = tsMs,
            Hash64 = gdiHash,
            Hash = gdiHash.ToString("x16"),
            Width = r.width,
            Height = r.height,
            Bgra = gdiBgra,
        };
    }

    private void CaptureAllActiveMasksPtr(
        SealedTradeBundle bundle,
        Dictionary<string, RoiRectDto> rois,
        long nowMs,
        byte* unionPtr,
        int unionLeft,
        int unionTop,
        int unionW,
        int unionH,
        ref byte[] singleBuf,
        ReusableGdiCapture fallbackSurface,
        bool includeUltimoFallback)
    {
        string[] kinds = includeUltimoFallback ? ActiveKindsWithUltimo : ActiveKindsNoUltimo;

        for (int i = 0; i < kinds.Length; i++)
        {
            string kind = kinds[i];
            if (!rois.TryGetValue(kind, out var r) || r.width <= 0 || r.height <= 0) continue;
            var list = bundle.Frames[kind];
            int cap = kind == "res_aberto" || kind == "ultimo" ? 420 : 180;
            if (list.Count >= cap) continue;

            if (unionPtr != null && ContainsRect(unionLeft, unionTop, unionW, unionH, r))
            {
                int relX = r.left - unionLeft;
                int relY = r.top - unionTop;
                ulong hash64 = HashSubRectFnv1aPtr(unionPtr, unionW, unionH, relX, relY, r.width, r.height);
                if (list.Count > 0 && list[^1].Hash64 == hash64) continue;

                byte[]? bgra = CopySubRectBgraPtr(unionPtr, unionW, unionH, relX, relY, r.width, r.height);
                if (bgra == null) continue;

                list.Add(new CapturedMaskFrame
                {
                    TsMs = nowMs,
                    Hash64 = hash64,
                    Hash = hash64.ToString("x16"),
                    Width = r.width,
                    Height = r.height,
                    Bgra = bgra,
                });
            }
            else
            {
                var frame = CaptureSingleMaskZeroGdiOrFallback(r, nowMs, ref singleBuf, fallbackSurface);
                if (frame == null) continue;
                if (list.Count > 0 && list[^1].Hash64 == frame.Hash64) continue;
                list.Add(frame);
            }
        }
    }

    private void CapturePostCloseResDia(
        SealedTradeBundle bundle,
        Dictionary<string, RoiRectDto> rois,
        ReusableGdiCapture surface,
        ref byte[] singleBuf)
    {
        if (!rois.TryGetValue("res_dia", out var rdRoi) || rdRoi.width <= 0 || rdRoi.height <= 0) return;
        // Take 2 brisk post-close settling samples (~85ms apart) to capture Profit Pro's updated Res. do Dia
        // while keeping turnaround short for consecutive same-direction scalps <1-2s apart.
        for (int i = 0; i < 2; i++)
        {
            if (i > 0 && _cts.Token.WaitHandle.WaitOne(85)) break;
            long ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            var frame = CaptureSingleMaskZeroGdiOrFallback(rdRoi, ts, ref singleBuf, surface);
            if (frame != null)
            {
                bundle.RdAfter.Add(frame);
            }
        }
    }

    private void SealActiveBundle(SealedTradeBundle bundle)
    {
        bundle.ClosedMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        bundle.RtdTicksBySym = _rtd.DetachTradeTicks();
        lock (_lock)
        {
            while (_sealedQueue.Count >= 20) _sealedQueue.Dequeue();
            _sealedQueue.Enqueue(bundle);
        }
    }

    private static (int buyPx, int redPx, int brightPx, bool isWhiteOccluded) AnalyzePillPixelsPtr(
        byte* basePtr,
        int surfW,
        int surfH,
        int relX,
        int relY,
        int w,
        int h)
    {
        if (basePtr == null || relX < 0 || relY < 0 || w <= 0 || h <= 0 ||
            relX + w > surfW || relY + h > surfH)
        {
            return (0, 0, 0, false);
        }

        int buyPx = 0, redPx = 0, brightPx = 0;
        int total = Math.Max(1, w * h);
        int stride = surfW * 4;

        for (int y = 0; y < h; y++)
        {
            byte* row = basePtr + (relY + y) * stride + relX * 4;
            for (int x = 0; x < w; x++)
            {
                int b = row[x * 4];
                int g = row[x * 4 + 1];
                int r = row[x * 4 + 2];
                if (g > 110 && g > r + 28 && g > b + 20) buyPx++;
                else if (r > 130 && r > g + 35 && r > b + 30) redPx++;
                if (r > 230 && g > 230 && b > 230) brightPx++;
            }
        }

        bool whiteOccluded = (brightPx / (double)total) > 0.62 && buyPx < 10 && redPx < 10;
        return (buyPx, redPx, brightPx, whiteOccluded);
    }

    private static ulong HashSubRectFnv1aPtr(byte* basePtr, int surfW, int surfH, int relX, int relY, int w, int h)
    {
        if (basePtr == null || relX < 0 || relY < 0 || w <= 0 || h <= 0 ||
            relX + w > surfW || relY + h > surfH)
        {
            return 0;
        }

        const ulong offsetBasis = 14695981039346656037UL;
        const ulong prime = 1099511628211UL;
        ulong hash = offsetBasis;
        int stride = surfW * 4;
        int rowBytes = w * 4;

        for (int y = 0; y < h; y++)
        {
            byte* row = basePtr + (relY + y) * stride + relX * 4;
            int x = 0;
            for (; x + 8 <= rowBytes; x += 8)
            {
                hash ^= *(ulong*)(row + x);
                hash *= prime;
            }
            for (; x < rowBytes; x++)
            {
                hash ^= row[x];
                hash *= prime;
            }
        }
        return hash;
    }

    private static byte[]? CopySubRectBgraPtr(byte* basePtr, int surfW, int surfH, int relX, int relY, int w, int h)
    {
        if (basePtr == null || relX < 0 || relY < 0 || w <= 0 || h <= 0 ||
            relX + w > surfW || relY + h > surfH)
        {
            return null;
        }

        int rowBytes = w * 4;
        var dst = new byte[rowBytes * h];
        int stride = surfW * 4;
        fixed (byte* dstPtr = dst)
        {
            for (int y = 0; y < h; y++)
            {
                Buffer.MemoryCopy(
                    basePtr + (relY + y) * stride + relX * 4,
                    dstPtr + y * rowBytes,
                    rowBytes,
                    rowBytes);
            }
        }
        return dst;
    }

    private static string? DetectPillSide(int buyPx, int redPx, int w, int h)
    {
        int minPx = Math.Max(14, (int)(w * h * 0.018));
        if (buyPx >= minPx && buyPx >= redPx * 1.4) return "COMPRA";
        if (redPx >= minPx && redPx >= buyPx * 1.4) return "VENDA";
        return null;
    }

    private static void AppendFrameListJson(StringBuilder sb, MemoryStream dataStream, List<CapturedMaskFrame> list)
    {
        sb.Append('[');
        for (int i = 0; i < list.Count; i++)
        {
            if (i > 0) sb.Append(',');
            var f = list[i];
            long offset = dataStream.Position;
            dataStream.Write(f.Bgra, 0, f.Bgra.Length);
            sb.Append("{\"tsMs\":").Append(f.TsMs)
              .Append(",\"hash\":\"").Append(f.Hash).Append('"')
              .Append(",\"width\":").Append(f.Width)
              .Append(",\"height\":").Append(f.Height)
              .Append(",\"offset\":").Append(offset)
              .Append(",\"length\":").Append(f.Bgra.Length)
              .Append(",\"bgra\":true}");
        }
        sb.Append(']');
    }

    private static byte[] SerializeDvbdV1Zlib(SealedTradeBundle bundle, int remaining)
    {
        using var dataStream = new MemoryStream();
        var sb = new StringBuilder();
        sb.Append('{');
        sb.Append("\"ok\":true,\"remaining\":").Append(remaining);
        sb.Append(",\"connectorVersion\":\"").Append(EngineConstants.Version).Append('"');
        sb.Append(",\"pixelFormat\":\"BGRA\"");
        sb.Append(",\"bundleId\":").Append(bundle.BundleId);
        sb.Append(",\"side\":\"").Append(bundle.Side).Append('"');
        sb.Append(",\"startedMs\":").Append(bundle.StartedMs);
        sb.Append(",\"closedMs\":").Append(bundle.ClosedMs);

        sb.Append(",\"rdBefore\":");
        AppendFrameListJson(sb, dataStream, bundle.RdBefore);
        sb.Append(",\"rdAfter\":");
        AppendFrameListJson(sb, dataStream, bundle.RdAfter);

        sb.Append(",\"frames\":{");
        bool firstKind = true;
        foreach (var kv in bundle.Frames)
        {
            if (!firstKind) sb.Append(',');
            firstKind = false;
            sb.Append('"').Append(kv.Key).Append("\":");
            AppendFrameListJson(sb, dataStream, kv.Value);
        }
        sb.Append('}');

        string ticksJson = JsonSerializer.Serialize(bundle.RtdTicksBySym, EngineJsonContext.Default.RtdTicksMap);
        string snapJson = JsonSerializer.Serialize(bundle.RtdEntrySnapshot, EngineJsonContext.Default.RtdEntrySnapshotMap);
        sb.Append(",\"rtdTicksBySym\":").Append(ticksJson);
        sb.Append(",\"rtdEntrySnapshot\":").Append(snapJson);
        sb.Append('}');

        byte[] metaBytes = Encoding.UTF8.GetBytes(sb.ToString());
        int pad = (4 - (metaBytes.Length % 4)) % 4;
        byte[] pixelBytes = dataStream.ToArray();

        using var rawOut = new MemoryStream(12 + metaBytes.Length + pad + pixelBytes.Length);
        Span<byte> header = stackalloc byte[12];
        header[0] = (byte)'D';
        header[1] = (byte)'V';
        header[2] = (byte)'B';
        header[3] = (byte)'D';
        BinaryPrimitives.WriteUInt32LittleEndian(header[4..8], 1);
        BinaryPrimitives.WriteUInt32LittleEndian(header[8..12], (uint)metaBytes.Length);
        rawOut.Write(header);
        rawOut.Write(metaBytes);
        for (int i = 0; i < pad; i++) rawOut.WriteByte(0);
        rawOut.Write(pixelBytes);

        byte[] rawArr = rawOut.ToArray();
        using var compOut = new MemoryStream(rawArr.Length / 2);
        using (var zs = new ZLibStream(compOut, CompressionLevel.Fastest, leaveOpen: true))
        {
            zs.Write(rawArr, 0, rawArr.Length);
        }
        return compOut.ToArray();
    }

    public void Dispose()
    {
        _cts.Cancel();
        _worker?.Join(1200);
        _cts.Dispose();
    }
}
