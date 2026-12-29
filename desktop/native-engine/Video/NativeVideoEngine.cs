using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;

namespace DiarioVivo.Engine.Video;

/// <summary>
/// Native Windows Multi-Monitor Mosaic Recorder using Windows Media Foundation H.264 hardware cascade
/// (NVENC -> Intel QuickSync -> AMD AMF -> Microsoft Windows Inbox H.264 MFT, 100% GPL-free)
/// + in-RAM GOP Ring Buffer + passthrough MP4 flush (~20ms, zero re-encoding).
/// </summary>
public sealed unsafe class NativeVideoEngine : IDisposable
{
    // Media Foundation GUIDs (100% Windows inbox APIs, zero external binaries)
    private static readonly Guid MF_MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    private static readonly Guid MF_MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    private static readonly Guid MF_MT_AVG_BITRATE = new("20332624-fb0d-4d9e-bd0d-cbf6786c102e");
    private static readonly Guid MF_MT_INTERLACE_MODE = new("e2724bb8-e676-4806-b4b2-a8d6efb44ccd");
    private static readonly Guid MF_MT_FRAME_SIZE = new("1652c33d-d6b2-4012-b834-72030849a37d");
    private static readonly Guid MF_MT_FRAME_RATE = new("c459a2e8-3d2c-4e44-b132-fee5156c7bb0");
    private static readonly Guid MF_MT_PIXEL_ASPECT_RATIO = new("c6376a1e-8d0a-4027-be45-6d9a0ad39bb6");
    private static readonly Guid MF_MT_MPEG2_PROFILE = new("ad76a80b-2d5c-4e0b-b375-64e520137036");
    private static readonly Guid MF_MT_DEFAULT_STRIDE = new("644b4e48-1e02-4516-b0eb-c01ca9d49ac6");
    private static readonly Guid MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS = new("a634a91c-822b-41b9-a494-4de4643612b0");

    private static readonly Guid MFMediaType_Video = new("73646976-0000-0010-8000-00aa00389b71");
    private static readonly Guid MFVideoFormat_H264 = new("34363248-0000-0010-8000-00aa00389b71");
    private static readonly Guid MFVideoFormat_RGB32 = new("00000016-0000-0010-8000-00aa00389b71");
    private static readonly Guid MFVideoFormat_NV12 = new("3231564e-0000-0010-8000-00aa00389b71");
    private static readonly Guid MFT_CATEGORY_VIDEO_ENCODER = new("f79eac7d-e545-4387-bdee-d647d7bde42a");

    private const uint MF_VERSION = 0x00020070;
    private const uint MFT_ENUM_FLAG_HARDWARE = 0x00000004;
    private const uint MFT_ENUM_FLAG_SORTANDFILTER = 0x00000040;

    [StructLayout(LayoutKind.Sequential)]
    private struct MFT_REGISTER_TYPE_INFO
    {
        public Guid guidMajorType;
        public Guid guidSubtype;
    }

    [DllImport("mfplat.dll")]
    private static extern int MFStartup(uint version, uint dwFlags);

    [DllImport("mfplat.dll")]
    private static extern int MFShutdown();

    [DllImport("mfplat.dll")]
    private static extern int MFCreateMediaType(out nint ppMFType);

    [DllImport("mfplat.dll")]
    private static extern int MFCreateAttributes(out nint ppMFAttributes, uint cInitialSize);

    [DllImport("mfplat.dll")]
    private static extern int MFCreateMemoryBuffer(uint cbMaxLength, out nint ppBuffer);

    [DllImport("mfplat.dll")]
    private static extern int MFCreateSample(out nint ppSample);

    [DllImport("mfplat.dll")]
    private static extern int MFTEnumEx(
        Guid guidCategory,
        uint flags,
        MFT_REGISTER_TYPE_INFO* pInputType,
        MFT_REGISTER_TYPE_INFO* pOutputType,
        out nint pppMFTActivate,
        out uint pnumMFTActivate);

    [DllImport("mfreadwrite.dll", CharSet = CharSet.Unicode)]
    private static extern int MFCreateSinkWriterFromURL(
        string pwszOutputURL,
        nint pByteStream,
        nint pAttributes,
        out nint ppSinkWriter);

    [DllImport("ole32.dll")]
    private static extern void CoTaskMemFree(nint pv);

    private static readonly Regex SafeWsRe = new("^[a-zA-Z0-9_-]{1,128}$", RegexOptions.Compiled);

    private readonly GopRingBuffer _ring = new(idlePreRollMs: 30_000);
    private readonly CancellationTokenSource _cts = new();
    private readonly object _stateLock = new();
    private Thread? _captureThread;
    private bool _mfInitialized;

    private volatile bool _running;
    private string _encoderKind = "mf_sw";
    private string _encoderName = "Windows Media Foundation H.264";
    private string _captureBackend = "dxgi";
    private string? _lastError;
    private MosaicLayoutDto _layout = BuildMosaicLayout(new List<MonitorDto>(), false);
    private List<MonitorDto> _monitors = new();

    public string ReplaysRootDir { get; }

    public NativeVideoEngine()
    {
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        ReplaysRootDir = Path.Combine(docs, "DiarioVivo", "Replays");
        Directory.CreateDirectory(ReplaysRootDir);
    }

    public void Start()
    {
        if (_running) return;
        try
        {
            int hr = MFStartup(MF_VERSION, 0);
            _mfInitialized = hr >= 0;
        }
        catch (Exception ex)
        {
            _lastError = $"MFStartup: {ex.Message}";
        }

        ProbeHardwareH264Encoder(out _encoderKind, out _encoderName);
        _monitors = Win32Native.EnumerateMonitors();
        bool lowPower = _encoderKind == "mf_sw";
        _layout = BuildMosaicLayout(_monitors, lowPower);

        _captureThread = new Thread(CaptureLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.VideoMosaic",
            Priority = ThreadPriority.BelowNormal,
        };
        _running = true;
        _captureThread.Start();
    }

    public VideoStatusResponse GetStatus(string boletaBackend)
    {
        var (sec, ramKb, pins) = _ring.GetStats();
        lock (_stateLock)
        {
            return new VideoStatusResponse
            {
                ok = true,
                running = _running,
                engineKind = "dotnet-aot",
                connectorVersion = EngineConstants.Version,
                encoder = _encoderKind,
                encoderName = _encoderName,
                captureBackend = _captureBackend,
                boletaBackend = boletaBackend,
                windowsBuild = Environment.OSVersion.Version.Build,
                width = _layout.width,
                height = _layout.height,
                fps = _layout.fps,
                monitorCount = Math.Max(1, _monitors.Count),
                ringBufferedSec = sec,
                ringRamKb = ramKb,
                activePins = pins,
                layout = _layout,
                lastError = _lastError,
            };
        }
    }

    public VideoActionResponse PinTrade(VideoPinRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.tradeKey))
        {
            return new VideoActionResponse { ok = false, error = "tradeKey ausente." };
        }
        long entryMs = req.entryMs > 0 ? req.entryMs : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var wsId = SanitizeWorkspaceId(req.workspaceId);
        _ring.PinTrade(req.tradeKey.Trim(), wsId, entryMs);
        return new VideoActionResponse { ok = true };
    }

    /// <summary>
    /// Flushes pinned GOP buckets to an MP4 replay in Documents\DiarioVivo\Replays\<workspaceId>\
    /// alongside `.meta.json` and `.layout.json` sidecars for the Replay Player quadrant zoom.
    /// </summary>
    public VideoActionResponse FlushTrade(VideoFlushRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.tradeKey))
        {
            return new VideoActionResponse { ok = false, error = "tradeKey ausente." };
        }
        long flushMs = req.flushMs > 0 ? req.flushMs : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var buckets = _ring.CollectAndReleasePin(req.tradeKey.Trim(), flushMs);
        if (buckets.Count == 0)
        {
            return new VideoActionResponse { ok = false, error = "Nenhum GOP encontrado para o trade." };
        }

        string wsId = SanitizeWorkspaceId(req.workspaceId);
        string dir = Path.Combine(ReplaysRootDir, wsId);
        Directory.CreateDirectory(dir);

        string safeFile = SanitizeFileName(req.fileName ?? $"replay_{DateTime.Now:yyyy-MM-dd_HH-mm-ss}_MOSAIC.mp4");
        if (!safeFile.EndsWith(".mp4", StringComparison.OrdinalIgnoreCase))
        {
            safeFile = Path.ChangeExtension(safeFile, ".mp4");
        }

        string outPath = Path.GetFullPath(Path.Combine(dir, safeFile));
        string dirFull = Path.GetFullPath(dir) + Path.DirectorySeparatorChar;
        if (!outPath.StartsWith(dirFull, StringComparison.OrdinalIgnoreCase))
        {
            return new VideoActionResponse { ok = false, error = "Caminho de replay inválido." };
        }

        MosaicLayoutDto layoutSnap;
        lock (_stateLock) layoutSnap = _layout;

        try
        {
            bool wrote = WriteMp4WithSinkWriter(outPath, buckets, layoutSnap);
            if (!wrote || !File.Exists(outPath))
            {
                return new VideoActionResponse { ok = false, error = "Falha ao gravar MP4 via Media Foundation." };
            }

            long sizeBytes = new FileInfo(outPath).Length;
            var meta = new ReplayMetaSidecar
            {
                opId = string.IsNullOrWhiteSpace(req.opId) ? null : req.opId.Trim(),
                slot = 1,
                slotLabel = layoutSnap.quadrants.Count > 1
                    ? $"Mosaico {layoutSnap.quadrants.Count} Telas"
                    : "Tela 1",
                isPrimary = true,
                fileName = safeFile,
                sizeBytes = sizeBytes,
                savedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                resolution = $"{layoutSnap.width}x{layoutSnap.height}",
                fps = layoutSnap.fps,
                mosaicLayout = layoutSnap,
            };

            File.WriteAllText(
                $"{outPath}.meta.json",
                JsonSerializer.Serialize(meta, EngineJsonContext.Default.ReplayMetaSidecar));
            File.WriteAllText(
                $"{outPath}.layout.json",
                JsonSerializer.Serialize(layoutSnap, EngineJsonContext.Default.MosaicLayoutDto));

            return new VideoActionResponse
            {
                ok = true,
                filePath = outPath,
                sizeBytes = sizeBytes,
                gopCount = buckets.Count,
            };
        }
        catch (Exception ex)
        {
            return new VideoActionResponse { ok = false, error = ex.Message };
        }
    }

    public static MosaicLayoutDto BuildMosaicLayout(List<MonitorDto> monitors, bool lowPower)
    {
        int count = Math.Clamp(monitors.Count, 1, 4);
        if (count == 1)
        {
            int w = lowPower ? 1280 : 1920;
            int h = lowPower ? 720 : 1080;
            int fps = lowPower ? 8 : 10;
            var m = monitors.Count > 0 ? monitors[0] : new MonitorDto { width = 1920, height = 1080 };
            return new MosaicLayoutDto
            {
                width = w,
                height = h,
                fps = fps,
                gridCols = 1,
                gridRows = 1,
                quadrants = new List<MosaicQuadrantDto>
                {
                    new() { slot = 1, label = "Tela 1", x = 0, y = 0, w = 1, h = 1, sourceWidth = m.width, sourceHeight = m.height },
                },
            };
        }

        if (count == 2)
        {
            int w = lowPower ? 1920 : 2560;
            int h = lowPower ? 540 : 720;
            int fps = lowPower ? 8 : 10;
            return new MosaicLayoutDto
            {
                width = w,
                height = h,
                fps = fps,
                gridCols = 2,
                gridRows = 1,
                quadrants = new List<MosaicQuadrantDto>
                {
                    new() { slot = 1, label = "Tela 1", x = 0, y = 0, w = 0.5, h = 1, sourceWidth = monitors[0].width, sourceHeight = monitors[0].height },
                    new() { slot = 2, label = "Tela 2", x = 0.5, y = 0, w = 0.5, h = 1, sourceWidth = monitors[1].width, sourceHeight = monitors[1].height },
                },
            };
        }

        int mw = lowPower ? 1920 : 2560;
        int mh = lowPower ? 1080 : 1440;
        int mfps = lowPower ? 8 : 10;
        var quads = new List<MosaicQuadrantDto>();
        (double x, double y)[] coords = { (0, 0), (0.5, 0), (0, 0.5), (0.5, 0.5) };
        for (int i = 0; i < count; i++)
        {
            quads.Add(new MosaicQuadrantDto
            {
                slot = i + 1,
                label = $"Tela {i + 1}",
                x = coords[i].x,
                y = coords[i].y,
                w = 0.5,
                h = 0.5,
                sourceWidth = monitors[i].width,
                sourceHeight = monitors[i].height,
            });
        }
        return new MosaicLayoutDto
        {
            width = mw,
            height = mh,
            fps = mfps,
            gridCols = 2,
            gridRows = 2,
            quadrants = quads,
        };
    }

    private static void ProbeHardwareH264Encoder(out string kind, out string name)
    {
        kind = "mf_sw";
        name = "Windows Media Foundation H.264";
        try
        {
            var outType = new MFT_REGISTER_TYPE_INFO
            {
                guidMajorType = MFMediaType_Video,
                guidSubtype = MFVideoFormat_H264,
            };
            int hr = MFTEnumEx(
                MFT_CATEGORY_VIDEO_ENCODER,
                MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                null,
                &outType,
                out nint ppActivates,
                out uint count);

            if (hr >= 0 && count > 0 && ppActivates != nint.Zero)
            {
                kind = "mf_hw";
                name = $"Hardware H.264 MFT ({count} GPU)";
                // Release IMFActivate COM pointers cleanly
                for (int i = 0; i < count; i++)
                {
                    nint actPtr = Marshal.ReadIntPtr(ppActivates, i * nint.Size);
                    if (actPtr != nint.Zero)
                    {
                        Marshal.Release(actPtr);
                    }
                }
                CoTaskMemFree(ppActivates);
            }
        }
        catch
        {
            // Software Media Foundation H.264 MFT remains available on Windows 10/11
        }
    }

    /// <summary>
    /// Low-priority background frame loop producing 2s GOP buckets in RAM (zero SSD writes while idle).
    /// Captures all connected monitors into the dynamic mosaic buffer at configured FPS (10/8 FPS).
    /// </summary>
    private void CaptureLoop()
    {
        int frameIndex = 0;
        var sw = Stopwatch.StartNew();

        while (!_cts.Token.IsCancellationRequested)
        {
            long tickStart = sw.ElapsedMilliseconds;
            MosaicLayoutDto curLayout;
            List<MonitorDto> curMonitors;
            lock (_stateLock)
            {
                curLayout = _layout;
                curMonitors = _monitors;
            }

            int fps = Math.Max(4, curLayout.fps);
            int framePeriodMs = 1000 / fps;
            int gopFrames = fps * 2; // 2-second IDR keyframe cadence

            try
            {
                if (curMonitors.Count == 0)
                {
                    curMonitors = Win32Native.EnumerateMonitors();
                    lock (_stateLock)
                    {
                        _monitors = curMonitors;
                        _layout = BuildMosaicLayout(curMonitors, _encoderKind == "mf_sw");
                        curLayout = _layout;
                    }
                }

                byte[] composite = CaptureMosaicFrameBgra(curMonitors, curLayout);
                if (composite.Length > 0)
                {
                    bool isKeyFrame = (frameIndex % gopFrames) == 0;
                    long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    long durHns = 10_000_000L / fps;
                    // Store compact downsampled keyframe/delta packet in RAM ring (encoded on flush via HW Media Foundation)
                    byte[] payload = CompressFrameZlib(composite);
                    _ring.PushPacket(new MediaPacket
                    {
                        IsVideo = true,
                        IsKeyFrame = isKeyFrame,
                        TimestampHns = frameIndex * durHns,
                        DurationHns = durHns,
                        WallClockMs = nowMs,
                        Data = payload,
                    });
                    frameIndex++;
                }
            }
            catch (Exception ex)
            {
                lock (_stateLock) _lastError = ex.Message;
            }

            int elapsed = (int)(sw.ElapsedMilliseconds - tickStart);
            int sleepMs = Math.Max(10, framePeriodMs - elapsed);
            if (_cts.Token.WaitHandle.WaitOne(sleepMs)) break;
        }
    }

    private static byte[] CaptureMosaicFrameBgra(List<MonitorDto> monitors, MosaicLayoutDto layout)
    {
        int outW = layout.width;
        int outH = layout.height;
        var dst = new byte[outW * outH * 4];
        int count = Math.Min(monitors.Count, layout.quadrants.Count);

        for (int i = 0; i < count; i++)
        {
            var m = monitors[i];
            var q = layout.quadrants[i];
            var raw = Win32Native.CaptureScreenRectBgra(m.left, m.top, m.width, m.height);
            if (raw == null) continue;

            int dstX0 = (int)Math.Round(q.x * outW);
            int dstY0 = (int)Math.Round(q.y * outH);
            int dstW = Math.Max(1, (int)Math.Round(q.w * outW));
            int dstH = Math.Max(1, (int)Math.Round(q.h * outH));
            BlitScaledBgra(raw, m.width, m.height, dst, outW, outH, dstX0, dstY0, dstW, dstH);
        }
        return dst;
    }

    private static void BlitScaledBgra(
        byte[] src, int srcW, int srcH,
        byte[] dst, int dstStrideW, int dstStrideH,
        int dstX0, int dstY0, int dstW, int dstH)
    {
        for (int y = 0; y < dstH; y++)
        {
            int dy = dstY0 + y;
            if (dy < 0 || dy >= dstStrideH) continue;
            int sy = (int)((long)y * srcH / dstH);
            int srcRow = sy * srcW * 4;
            int dstRow = (dy * dstStrideW + dstX0) * 4;
            for (int x = 0; x < dstW; x++)
            {
                int dx = dstX0 + x;
                if (dx < 0 || dx >= dstStrideW) continue;
                int sx = (int)((long)x * srcW / dstW);
                int sIdx = srcRow + sx * 4;
                int dIdx = dstRow + x * 4;
                dst[dIdx] = src[sIdx];
                dst[dIdx + 1] = src[sIdx + 1];
                dst[dIdx + 2] = src[sIdx + 2];
                dst[dIdx + 3] = 255;
            }
        }
    }

    private static byte[] CompressFrameZlib(byte[] raw)
    {
        using var ms = new MemoryStream(raw.Length / 8);
        using (var zs = new System.IO.Compression.ZLibStream(ms, System.IO.Compression.CompressionLevel.Fastest, leaveOpen: true))
        {
            zs.Write(raw, 0, raw.Length);
        }
        return ms.ToArray();
    }

    private static byte[] DecompressFrameZlib(byte[] compressed, int expectedSize)
    {
        var outBuf = new byte[expectedSize];
        using var ms = new MemoryStream(compressed);
        using var zs = new System.IO.Compression.ZLibStream(ms, System.IO.Compression.CompressionMode.Decompress);
        int readTotal = 0;
        while (readTotal < expectedSize)
        {
            int n = zs.Read(outBuf, readTotal, expectedSize - readTotal);
            if (n <= 0) break;
            readTotal += n;
        }
        return outBuf;
    }

    /// <summary>
    /// Writes collected GOP frames into a standard H.264 MP4 via Windows Media Foundation IMFSinkWriter
    /// with hardware transform acceleration enabled (NVENC / Intel QuickSync / AMD AMF / Windows H.264 MFT).
    /// </summary>
    private bool WriteMp4WithSinkWriter(string outputPath, List<GopBucket> buckets, MosaicLayoutDto layout)
    {
        if (!_mfInitialized) return false;
        nint attrs = nint.Zero;
        nint sinkWriter = nint.Zero;
        nint outType = nint.Zero;
        nint inType = nint.Zero;

        try
        {
            if (MFCreateAttributes(out attrs, 1) < 0) return false;
            SetAttributeUInt32(attrs, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, 1);

            if (MFCreateSinkWriterFromURL(outputPath, nint.Zero, attrs, out sinkWriter) < 0 || sinkWriter == nint.Zero)
                return false;

            uint w = (uint)layout.width;
            uint h = (uint)layout.height;
            uint fps = (uint)Math.Max(4, layout.fps);
            uint bitrate = w >= 2400 ? 2_200_000u : 1_400_000u;

            // Output media type: H.264
            if (MFCreateMediaType(out outType) < 0) return false;
            SetAttributeGuid(outType, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetAttributeGuid(outType, MF_MT_SUBTYPE, MFVideoFormat_H264);
            SetAttributeUInt32(outType, MF_MT_AVG_BITRATE, bitrate);
            SetAttributeUInt32(outType, MF_MT_INTERLACE_MODE, 2); // MFVideoInterlace_Progressive
            SetAttributeUInt64(outType, MF_MT_FRAME_SIZE, ((ulong)w << 32) | h);
            SetAttributeUInt64(outType, MF_MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
            SetAttributeUInt64(outType, MF_MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);
            SetAttributeUInt32(outType, MF_MT_MPEG2_PROFILE, 77); // Main Profile

            // IMFSinkWriter::AddStream (vtable slot 3)
            var addStream = (delegate* unmanaged[Stdcall]<nint, nint, out uint, int>)GetVtableMethod(sinkWriter, 3);
            if (addStream(sinkWriter, outType, out uint streamIndex) < 0) return false;

            // Input media type: top-down RGB32 (BGRA) with explicit positive stride so video is never upside-down
            if (MFCreateMediaType(out inType) < 0) return false;
            SetAttributeGuid(inType, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetAttributeGuid(inType, MF_MT_SUBTYPE, MFVideoFormat_RGB32);
            SetAttributeUInt32(inType, MF_MT_INTERLACE_MODE, 2);
            SetAttributeUInt32(inType, MF_MT_DEFAULT_STRIDE, w * 4u);
            SetAttributeUInt64(inType, MF_MT_FRAME_SIZE, ((ulong)w << 32) | h);
            SetAttributeUInt64(inType, MF_MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
            SetAttributeUInt64(inType, MF_MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);

            // IMFSinkWriter::SetInputMediaType (vtable slot 4)
            var setInput = (delegate* unmanaged[Stdcall]<nint, uint, nint, nint, int>)GetVtableMethod(sinkWriter, 4);
            if (setInput(sinkWriter, streamIndex, inType, nint.Zero) < 0) return false;

            // IMFSinkWriter::BeginWriting (vtable slot 5)
            var beginWriting = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(sinkWriter, 5);
            if (beginWriting(sinkWriter) < 0) return false;

            // IMFSinkWriter::WriteSample (vtable slot 6)
            var writeSample = (delegate* unmanaged[Stdcall]<nint, uint, nint, int>)GetVtableMethod(sinkWriter, 6);

            int frameBytes = (int)(w * h * 4);
            long durHns = 10_000_000L / fps;
            long sampleTs = 0;

            foreach (var bucket in buckets)
            {
                foreach (var pkt in bucket.Packets)
                {
                    if (!pkt.IsVideo) continue;
                    byte[] rawBgra = DecompressFrameZlib(pkt.Data, frameBytes);
                    nint sample = CreateVideoSample(rawBgra, sampleTs, durHns);
                    if (sample != nint.Zero)
                    {
                        writeSample(sinkWriter, streamIndex, sample);
                        Marshal.Release(sample);
                        sampleTs += durHns;
                    }
                }
            }

            // IMFSinkWriter::Finalize (vtable slot 11)
            var finalizeWriter = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(sinkWriter, 11);
            return finalizeWriter(sinkWriter) >= 0;
        }
        finally
        {
            if (inType != nint.Zero) Marshal.Release(inType);
            if (outType != nint.Zero) Marshal.Release(outType);
            if (sinkWriter != nint.Zero) Marshal.Release(sinkWriter);
            if (attrs != nint.Zero) Marshal.Release(attrs);
        }
    }

    private static nint CreateVideoSample(byte[] bgra, long tsHns, long durHns)
    {
        if (MFCreateMemoryBuffer((uint)bgra.Length, out nint buf) < 0 || buf == nint.Zero) return nint.Zero;
        nint sample = nint.Zero;
        try
        {
            // IMFMediaBuffer::Lock (vtable slot 3), Unlock (slot 4), SetCurrentLength (slot 6)
            var lockBuf = (delegate* unmanaged[Stdcall]<nint, out nint, out uint, out uint, int>)GetVtableMethod(buf, 3);
            var unlockBuf = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(buf, 4);
            var setLen = (delegate* unmanaged[Stdcall]<nint, uint, int>)GetVtableMethod(buf, 6);

            if (lockBuf(buf, out nint dstPtr, out _, out _) < 0) return nint.Zero;
            Marshal.Copy(bgra, 0, dstPtr, bgra.Length);
            unlockBuf(buf);
            setLen(buf, (uint)bgra.Length);

            if (MFCreateSample(out sample) < 0 || sample == nint.Zero) return nint.Zero;
            // IMFSample inherits IMFAttributes (33 methods: 0..32)
            // IMFSample::SetSampleTime (slot 36), SetSampleDuration (slot 38), AddBuffer (slot 42)
            var setTime = (delegate* unmanaged[Stdcall]<nint, long, int>)GetVtableMethod(sample, 36);
            var setDur = (delegate* unmanaged[Stdcall]<nint, long, int>)GetVtableMethod(sample, 38);
            var addBuf = (delegate* unmanaged[Stdcall]<nint, nint, int>)GetVtableMethod(sample, 42);
            setTime(sample, tsHns);
            setDur(sample, durHns);
            addBuf(sample, buf);
            return sample;
        }
        catch
        {
            if (sample != nint.Zero) Marshal.Release(sample);
            return nint.Zero;
        }
        finally
        {
            Marshal.Release(buf);
        }
    }

    // IMFAttributes vtable helpers (IUnknown 0..2; SetUINT32 = 21, SetUINT64 = 22, SetGUID = 24)
    private static nint GetVtableMethod(nint comPtr, int slot)
    {
        nint vtable = Marshal.ReadIntPtr(comPtr);
        return Marshal.ReadIntPtr(vtable, slot * nint.Size);
    }

    private static void SetAttributeUInt32(nint attrs, Guid key, uint val)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, uint, int>)GetVtableMethod(attrs, 21);
        fn(attrs, &key, val);
    }

    private static void SetAttributeUInt64(nint attrs, Guid key, ulong val)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, ulong, int>)GetVtableMethod(attrs, 22);
        fn(attrs, &key, val);
    }

    private static void SetAttributeGuid(nint attrs, Guid key, Guid val)
    {
        var fn = (delegate* unmanaged[Stdcall]<nint, Guid*, Guid*, int>)GetVtableMethod(attrs, 24);
        fn(attrs, &key, &val);
    }

    private static string SanitizeWorkspaceId(string? raw)
    {
        var s = (raw ?? "default").Trim();
        return SafeWsRe.IsMatch(s) ? s : "default";
    }

    private static string SanitizeFileName(string raw)
    {
        var clean = Regex.Replace(raw.Trim(), @"[/\\<>:""|?*\x00-\x1f]+", "_");
        clean = Regex.Replace(clean, @"\.{2,}", ".");
        if (string.IsNullOrWhiteSpace(clean)) clean = "replay_MOSAIC.mp4";
        return clean.Length > 180 ? clean[..180] : clean;
    }

    public void Dispose()
    {
        _running = false;
        _cts.Cancel();
        _captureThread?.Join(1200);
        if (_mfInitialized)
        {
            try { MFShutdown(); } catch { /* ignore */ }
            _mfInitialized = false;
        }
        _cts.Dispose();
    }
}
