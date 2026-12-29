using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;

namespace DiarioVivo.Engine.Video;

/// <summary>
/// High-Fidelity Zero-Lag Multi-Monitor Native Video Engine:
/// - Tela 1 (Boleta / Principal): Full HD 1920x1080 @ 24 FPS (6.0 Mbps H.264 Main Profile, 1:1 native pixels).
/// - Telas 2, 3, 4 (Auxiliares): HD 1280x720 @ 10 FPS cada (2.5 Mbps H.264 Main Profile, crisp bilinear resize).
/// - Capture: DXGI Desktop Duplication (IDXGIOutputDuplication) — zero DWM lock, zero yellow border, zero mouse lag,
///   with transparent GDI fallback for DisplayLink/RDP monitors.
/// - Pre-Roll: 12-second compact in-RAM pre-roll per monitor while flat (0 bytes SSD writes!).
/// - Live Trade Encoding: streams NV12 frames directly to per-monitor hardware-accelerated Media Foundation
///   IMFSinkWriter H.264 MP4s (NVENC / Intel QuickSync / AMD AMF / Windows Inbox H.264 fallback) in real time
///   so RAM stays flat even on long trades and trade flush completes in <150 ms.
/// </summary>
public sealed unsafe class NativeVideoEngine : IDisposable
{
    // Media Foundation GUIDs (100% Windows inbox APIs, zero external binaries, 0 GPL)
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
    private static readonly Guid MFVideoFormat_NV12 = new("3231564e-0000-0010-8000-00aa00389b71");
    private static readonly Guid MFT_CATEGORY_VIDEO_ENCODER = new("f79eac7d-e545-4387-bdee-d647d7bde42a");

    private const uint MF_VERSION = 0x00020070;
    private const uint MFT_ENUM_FLAG_HARDWARE = 0x00000004;
    private const uint MFT_ENUM_FLAG_SORTANDFILTER = 0x00000040;

    private const int PreRollWindowMs = 12_000;
    private const int PrimaryIdleFps = 8;
    private const int PrimaryTradeFps = 24;
    private const uint PrimaryBitrateBps = 6_000_000u;

    private const int AuxIdleFps = 4;
    private const int AuxTradeFps = 10;
    private const uint AuxBitrateBps = 2_500_000u;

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

    private sealed class PreRollFrame
    {
        public long WallClockMs { get; init; }
        public byte[] CompressedNv12 { get; init; } = Array.Empty<byte>();
    }

    private sealed class QueuedEncodeFrame
    {
        public long WallClockMs { get; init; }
        public byte[]? RawNv12 { get; init; }
        public byte[]? CompressedNv12 { get; init; }
    }

    /// <summary>
    /// Real-time hardware-accelerated Media Foundation IMFSinkWriter for a single monitor track.
    /// Drains pre-roll frames first, then live NV12 frames on a dedicated background writer thread.
    /// </summary>
    private sealed class LiveMp4TrackWriter : IDisposable
    {
        public int Slot { get; }
        public bool IsPrimary { get; }
        public int Width { get; }
        public int Height { get; }
        public int TargetFps { get; }
        public uint BitrateBps { get; }
        public string TempPath { get; }
        public int FramesWritten { get; private set; }
        public string? Error { get; private set; }

        private readonly BlockingCollection<QueuedEncodeFrame> _queue = new(boundedCapacity: 24);
        private readonly Thread _writerThread;
        private readonly int _frameBytes;
        private readonly bool _mfReady;
        private volatile bool _disposed;

        public LiveMp4TrackWriter(
            int slot,
            bool isPrimary,
            int width,
            int height,
            int targetFps,
            uint bitrateBps,
            string tempPath,
            bool mfReady,
            List<PreRollFrame> preRollSnapshot)
        {
            Slot = slot;
            IsPrimary = isPrimary;
            Width = width;
            Height = height;
            TargetFps = targetFps;
            BitrateBps = bitrateBps;
            TempPath = tempPath;
            _frameBytes = width * height * 3 / 2;
            _mfReady = mfReady;

            _writerThread = new Thread(() => WriterLoop(preRollSnapshot))
            {
                IsBackground = true,
                Name = $"DiarioVivo.H264.T{slot}",
                Priority = isPrimary ? ThreadPriority.BelowNormal : ThreadPriority.Lowest,
            };
            _writerThread.Start();
        }

        public void EnqueueLiveFrame(long wallClockMs, byte[] rawNv12)
        {
            if (_disposed || _queue.IsAddingCompleted) return;
            try
            {
                // Non-blocking try: if slow disk/CPU falls behind on an older notebook, drop frame instead of stalling capture or growing RAM
                _queue.TryAdd(new QueuedEncodeFrame
                {
                    WallClockMs = wallClockMs,
                    RawNv12 = rawNv12,
                });
            }
            catch
            {
                // Adding completed concurrently
            }
        }

        public bool CompleteAndWait(int timeoutMs = 10_000)
        {
            try
            {
                if (!_queue.IsAddingCompleted) _queue.CompleteAdding();
            }
            catch
            {
                // ignore
            }
            bool joined = _writerThread.Join(timeoutMs);
            return joined && FramesWritten > 0 && File.Exists(TempPath);
        }

        private void WriterLoop(List<PreRollFrame> preRollSnapshot)
        {
            if (!_mfReady)
            {
                Error = "Media Foundation não inicializado.";
                return;
            }

            nint sinkWriter = nint.Zero;
            uint streamIndex = 0;

            try
            {
                if (!OpenSinkWriter(TempPath, (uint)Width, (uint)Height, (uint)TargetFps, BitrateBps, out sinkWriter, out streamIndex))
                {
                    Error = "Falha ao abrir IMFSinkWriter H.264.";
                    return;
                }

                // IMFSinkWriter::WriteSample (vtable slot 6)
                var writeSample = (delegate* unmanaged[Stdcall]<nint, uint, nint, int>)GetVtableMethod(sinkWriter, 6);

                long baseWallMs = -1;
                long prevTsHns = -1;
                long nominalDurHns = 10_000_000L / Math.Max(1, TargetFps);
                long minStepHns = Math.Max(100_000L, nominalDurHns / 2);

                byte[]? lastDecompSrc = null;
                byte[]? lastDecompBuf = null;

                void WriteNv12Sample(byte[] rawNv12, long wallMs, long durHns)
                {
                    if (baseWallMs < 0) baseWallMs = wallMs;
                    long tsHns = Math.Max(0L, (wallMs - baseWallMs) * 10_000L);
                    if (prevTsHns >= 0 && tsHns <= prevTsHns)
                    {
                        tsHns = prevTsHns + minStepHns;
                    }
                    nint sample = CreateVideoSample(rawNv12, tsHns, durHns);
                    if (sample != nint.Zero)
                    {
                        int hr = writeSample(sinkWriter, streamIndex, sample);
                        Marshal.Release(sample);
                        if (hr >= 0)
                        {
                            prevTsHns = tsHns;
                            FramesWritten++;
                        }
                    }
                }

                // 1. Drain 12-second pre-roll frames first in chronological order
                for (int i = 0; i < preRollSnapshot.Count; i++)
                {
                    var pr = preRollSnapshot[i];
                    byte[] rawNv12;
                    if (ReferenceEquals(pr.CompressedNv12, lastDecompSrc) && lastDecompBuf != null)
                    {
                        rawNv12 = lastDecompBuf;
                    }
                    else
                    {
                        rawNv12 = DecompressFrameZlib(pr.CompressedNv12, _frameBytes);
                        lastDecompSrc = pr.CompressedNv12;
                        lastDecompBuf = rawNv12;
                    }

                    long durHns = nominalDurHns;
                    if (i + 1 < preRollSnapshot.Count)
                    {
                        long dtMs = preRollSnapshot[i + 1].WallClockMs - pr.WallClockMs;
                        durHns = Math.Clamp(dtMs, 35L, 500L) * 10_000L;
                    }
                    WriteNv12Sample(rawNv12, pr.WallClockMs, durHns);
                }

                // Release pre-roll decompression references before live loop
                lastDecompSrc = null;
                lastDecompBuf = null;

                // 2. Drain live trade frames in real time until FlushTrade calls CompleteAdding()
                foreach (var item in _queue.GetConsumingEnumerable())
                {
                    if (item.RawNv12 != null && item.RawNv12.Length >= _frameBytes)
                    {
                        WriteNv12Sample(item.RawNv12, item.WallClockMs, nominalDurHns);
                    }
                }

                // IMFSinkWriter::Finalize (vtable slot 11)
                if (FramesWritten > 0)
                {
                    var finalizeWriter = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(sinkWriter, 11);
                    int hrFin = finalizeWriter(sinkWriter);
                    if (hrFin < 0)
                    {
                        Error = $"IMFSinkWriter::Finalize falhou (0x{hrFin:X8}).";
                    }
                }
            }
            catch (Exception ex)
            {
                Error = ex.Message;
            }
            finally
            {
                if (sinkWriter != nint.Zero) Marshal.Release(sinkWriter);
            }
        }

        public void Dispose()
        {
            _disposed = true;
            try
            {
                if (!_queue.IsAddingCompleted) _queue.CompleteAdding();
            }
            catch { /* ignore */ }
            _writerThread.Join(1500);
            _queue.Dispose();
        }
    }

    private sealed class MonitorTrack : IDisposable
    {
        public int Slot { get; }
        public bool IsPrimary { get; }
        public MonitorDto Monitor { get; }
        public int OutWidth { get; }
        public int OutHeight { get; }
        public int IdleFps { get; }
        public int TradeFps { get; }
        public uint BitrateBps { get; }
        public DxgiScreenCapturer Capturer { get; }

        private readonly object _ringLock = new();
        private readonly LinkedList<PreRollFrame> _preRoll = new();
        private long _preRollBytes;

        private readonly object _sinksLock = new();
        private readonly List<LiveMp4TrackWriter> _activeSinks = new();

        private readonly object _captureLock = new();
        private volatile bool _disposed;
        private byte[] _captureScratch;
        private byte[]? _lastImmutableNv12;
        private byte[]? _lastPreRollCompressed;
        private long _lastCaptureTickMs;

        public MonitorTrack(int slot, bool isPrimary, MonitorDto monitor)
        {
            Slot = slot;
            IsPrimary = isPrimary;
            Monitor = monitor;
            (OutWidth, OutHeight) = ComputeTrackResolution(monitor, isPrimary);
            IdleFps = isPrimary ? PrimaryIdleFps : AuxIdleFps;
            TradeFps = isPrimary ? PrimaryTradeFps : AuxTradeFps;
            BitrateBps = isPrimary ? PrimaryBitrateBps : AuxBitrateBps;
            Capturer = new DxgiScreenCapturer(monitor);
            _captureScratch = new byte[OutWidth * OutHeight * 3 / 2];
        }

        public bool HasActiveSinks
        {
            get { lock (_sinksLock) return _activeSinks.Count > 0; }
        }

        public void AddSink(LiveMp4TrackWriter sink)
        {
            lock (_sinksLock) _activeSinks.Add(sink);
        }

        public void RemoveSink(LiveMp4TrackWriter sink)
        {
            lock (_sinksLock) _activeSinks.Remove(sink);
        }

        public List<PreRollFrame> SnapshotPreRoll()
        {
            lock (_ringLock)
            {
                return new List<PreRollFrame>(_preRoll);
            }
        }

        public void ClearPreRoll()
        {
            lock (_ringLock)
            {
                _preRoll.Clear();
                _preRollBytes = 0;
                _lastPreRollCompressed = null;
            }
        }

        public (double sec, long ramBytes) GetPreRollStats()
        {
            lock (_ringLock)
            {
                double sec = 0;
                if (_preRoll.First != null && _preRoll.Last != null)
                {
                    sec = Math.Max(0, (_preRoll.Last.Value.WallClockMs - _preRoll.First.Value.WallClockMs) / 1000.0);
                }
                return (sec, _preRollBytes);
            }
        }

        public bool CaptureAndDispatchIfDue(long monoNowMs, out bool usedDxgi)
        {
            usedDxgi = false;
            if (_disposed) return false;
            lock (_captureLock)
            {
                if (_disposed) return false;
                usedDxgi = Capturer.IsUsingDxgi;
                LiveMp4TrackWriter[] sinksSnap;
                lock (_sinksLock)
                {
                    sinksSnap = _activeSinks.Count > 0 ? _activeSinks.ToArray() : Array.Empty<LiveMp4TrackWriter>();
                }

                bool inTrade = sinksSnap.Length > 0;
                int targetFps = inTrade ? TradeFps : IdleFps;
                int periodMs = Math.Max(16, 1000 / targetFps);

                if (_lastCaptureTickMs > 0 && monoNowMs - _lastCaptureTickMs < periodMs - 3)
                {
                    return false;
                }
                _lastCaptureTickMs = monoNowMs;

                var capRes = Capturer.CaptureToNv12(OutWidth, OutHeight, _captureScratch, out usedDxgi);
                if (capRes == DxgiCaptureResult.Failed && _lastImmutableNv12 == null)
                {
                    return false;
                }

                long wallMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

                if (capRes == DxgiCaptureResult.NewFrame)
                {
                    // Allocate immutable NV12 buffer ONLY on dirty frames; static frames share _lastImmutableNv12 (0 allocs!)
                    var copy = new byte[_captureScratch.Length];
                    Buffer.BlockCopy(_captureScratch, 0, copy, 0, _captureScratch.Length);
                    _lastImmutableNv12 = copy;

                    if (!inTrade)
                    {
                        var comp = CompressFrameZlib(copy);
                        _lastPreRollCompressed = comp;
                        PushPreRollLocked(wallMs, comp);
                    }
                    else
                    {
                        // During active trade: ZERO ZLib compression! Stream straight to hardware H.264 IMFSinkWriter!
                        for (int i = 0; i < sinksSnap.Length; i++)
                        {
                            sinksSnap[i].EnqueueLiveFrame(wallMs, copy);
                        }
                    }
                    return true;
                }

                // Screen unchanged since last tick (0 ms BGRA->NV12, 0 bytes allocated!)
                if (inTrade)
                {
                    if (_lastImmutableNv12 != null)
                    {
                        for (int i = 0; i < sinksSnap.Length; i++)
                        {
                            sinksSnap[i].EnqueueLiveFrame(wallMs, _lastImmutableNv12);
                        }
                    }
                }
                else if (_lastPreRollCompressed != null)
                {
                    PushPreRollLocked(wallMs, _lastPreRollCompressed);
                }
                return true;
            }
        }

        private void PushPreRollLocked(long wallMs, byte[] comp)
        {
            lock (_ringLock)
            {
                bool isNewRef = _preRoll.Last == null || !ReferenceEquals(_preRoll.Last.Value.CompressedNv12, comp);
                _preRoll.AddLast(new PreRollFrame { WallClockMs = wallMs, CompressedNv12 = comp });
                if (isNewRef) _preRollBytes += comp.Length;

                long cutoff = wallMs - PreRollWindowMs - 1500;
                while (_preRoll.First != null && _preRoll.Count > 4 && _preRoll.First.Value.WallClockMs < cutoff)
                {
                    var removed = _preRoll.First.Value;
                    _preRoll.RemoveFirst();
                    // Only subtract when no longer equal to the next node's shared reference
                    if (_preRoll.First == null || !ReferenceEquals(_preRoll.First.Value.CompressedNv12, removed.CompressedNv12))
                    {
                        _preRollBytes = Math.Max(0, _preRollBytes - removed.CompressedNv12.Length);
                    }
                }
            }
        }

        public void Dispose()
        {
            _disposed = true;
            lock (_captureLock)
            {
                lock (_sinksLock)
                {
                    foreach (var s in _activeSinks) s.Dispose();
                    _activeSinks.Clear();
                }
                Capturer.Dispose();
            }
        }
    }

    private sealed class ActiveTradeSession
    {
        public string TradeKey { get; init; } = "";
        public string WorkspaceId { get; init; } = "default";
        public long EntryMs { get; init; }
        public List<(MonitorTrack Track, LiveMp4TrackWriter Writer)> Writers { get; } = new();
    }

    private readonly CancellationTokenSource _cts = new();
    private readonly object _stateLock = new();
    private readonly Dictionary<string, ActiveTradeSession> _activeTrades = new(StringComparer.Ordinal);
    private List<MonitorTrack> _tracks = new();
    private Thread? _primaryThread;
    private Thread? _auxThread;
    private bool _mfInitialized;

    private volatile bool _running;
    private volatile bool _captureArmed;
    private volatile bool _rebuildTracksRequested;
    private int? _preferredPrimaryMonitorIndex;
    private string _encoderKind = "mf_sw";
    private string _encoderName = "Windows Media Foundation H.264";
    private string _captureBackend = "dxgi";
    private string? _lastError;
    private MosaicLayoutDto _layout = BuildMosaicLayout(new List<MonitorDto>(), false);
    private List<MonitorDto> _monitors = new();

    public string ReplaysRootDir { get; }
    private string RecordingTempDir { get; }

    public NativeVideoEngine()
    {
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        ReplaysRootDir = Path.Combine(docs, "DiarioVivo", "Replays");
        RecordingTempDir = Path.Combine(ReplaysRootDir, ".recording");
        Directory.CreateDirectory(ReplaysRootDir);
        Directory.CreateDirectory(RecordingTempDir);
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

        CleanupStaleTempFiles();
        ProbeHardwareH264Encoder(out _encoderKind, out _encoderName);

        lock (_stateLock)
        {
            _monitors = Win32Native.EnumerateMonitors();
            RebuildTracksLocked();
        }

        _running = true;

        // Dedicated thread for Tela 1 (Boleta) @ 24 FPS so auxiliary monitors NEVER delay primary frame pacing
        _primaryThread = new Thread(PrimaryCaptureLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.VideoPrimary24",
            Priority = ThreadPriority.BelowNormal,
        };
        _primaryThread.Start();

        // Dedicated lowest-priority thread for Auxiliary monitors (Telas 2, 3, 4) @ 10 FPS
        _auxThread = new Thread(AuxCaptureLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.VideoAux10",
            Priority = ThreadPriority.Lowest,
        };
        _auxThread.Start();
    }

    public void SetArmed(bool armed)
    {
        _captureArmed = armed;
        if (!armed)
        {
            lock (_stateLock)
            {
                if (_activeTrades.Count == 0)
                {
                    foreach (var t in _tracks) t.ClearPreRoll();
                }
            }
        }
    }

    /// <summary>
    /// Ensures the monitor containing the Boleta Qtd ROI is ALWAYS Slot 1 (Full HD 1920x1080 @ 24 FPS).
    /// </summary>
    public void SetPrimaryMonitorByPoint(int screenX, int screenY)
    {
        lock (_stateLock)
        {
            if (_monitors.Count == 0) _monitors = Win32Native.EnumerateMonitors();
            int matchedIdx = -1;
            foreach (var m in _monitors)
            {
                if (screenX >= m.left && screenX < m.left + m.width &&
                    screenY >= m.top && screenY < m.top + m.height)
                {
                    matchedIdx = m.index;
                    break;
                }
            }
            if (matchedIdx < 0 || _preferredPrimaryMonitorIndex == matchedIdx) return;
            _preferredPrimaryMonitorIndex = matchedIdx;

            if (_activeTrades.Count == 0)
            {
                RebuildTracksLocked();
            }
            else
            {
                _rebuildTracksRequested = true;
            }
        }
    }

    public VideoStatusResponse GetStatus(string boletaBackend)
    {
        lock (_stateLock)
        {
            double maxSec = 0;
            long totalRamBytes = 0;
            bool anyDxgi = false;
            foreach (var t in _tracks)
            {
                var (sec, bytes) = t.GetPreRollStats();
                if (sec > maxSec) maxSec = sec;
                totalRamBytes += bytes;
                if (t.Capturer.IsUsingDxgi) anyDxgi = true;
            }

            var primary = _tracks.Count > 0 ? _tracks[0] : null;
            return new VideoStatusResponse
            {
                ok = true,
                running = _running,
                engineKind = "dotnet-aot",
                connectorVersion = EngineConstants.Version,
                encoder = _encoderKind,
                encoderName = _encoderName,
                captureBackend = anyDxgi ? "dxgi" : _captureBackend,
                boletaBackend = boletaBackend,
                windowsBuild = Environment.OSVersion.Version.Build,
                width = primary?.OutWidth ?? 1920,
                height = primary?.OutHeight ?? 1080,
                fps = primary?.TradeFps ?? PrimaryTradeFps,
                monitorCount = Math.Max(1, _tracks.Count),
                ringBufferedSec = Math.Round(maxSec, 1),
                ringRamKb = totalRamBytes / 1024,
                activePins = _activeTrades.Count,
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

        _captureArmed = true;
        string key = req.tradeKey.Trim();
        string safeKey = SanitizeFileName(key);
        string wsId = SanitizeWorkspaceId(req.workspaceId);
        long entryMs = req.entryMs > 0 ? req.entryMs : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        lock (_stateLock)
        {
            if (_tracks.Count == 0)
            {
                _monitors = Win32Native.EnumerateMonitors();
                RebuildTracksLocked();
            }

            if (_activeTrades.ContainsKey(key))
            {
                return new VideoActionResponse { ok = true };
            }

            Directory.CreateDirectory(RecordingTempDir);
            var session = new ActiveTradeSession
            {
                TradeKey = key,
                WorkspaceId = wsId,
                EntryMs = entryMs,
            };

            foreach (var track in _tracks)
            {
                var preRollSnap = track.SnapshotPreRoll();
                string tmpFile = Path.Combine(RecordingTempDir, $"_tmp_{safeKey}_T{track.Slot}.mp4");
                var writer = new LiveMp4TrackWriter(
                    track.Slot,
                    track.IsPrimary,
                    track.OutWidth,
                    track.OutHeight,
                    track.TradeFps,
                    track.BitrateBps,
                    tmpFile,
                    _mfInitialized,
                    preRollSnap);

                track.AddSink(writer);
                session.Writers.Add((track, writer));
            }

            _activeTrades[key] = session;
            return new VideoActionResponse { ok = true };
        }
    }

    /// <summary>
    /// Finalizes all per-monitor hardware H.264 MP4s for the trade in parallel (<150 ms)
    /// and atomically moves them into Documents\DiarioVivo\Replays\<workspaceId>\ with `.meta.json` sidecars.
    /// Slot 1 = Full HD 1920x1080 @ 24 FPS (Boleta); Slots 2..4 = HD 1280x720 @ 10 FPS.
    /// </summary>
    public VideoActionResponse FlushTrade(VideoFlushRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.tradeKey))
        {
            return new VideoActionResponse { ok = false, error = "tradeKey ausente." };
        }

        string key = req.tradeKey.Trim();
        ActiveTradeSession? session;
        lock (_stateLock)
        {
            if (!_activeTrades.TryGetValue(key, out session))
            {
                return new VideoActionResponse { ok = false, error = "Sessão de vídeo não encontrada para o trade." };
            }
            _activeTrades.Remove(key);
            foreach (var (track, writer) in session.Writers)
            {
                track.RemoveSink(writer);
            }
        }

        string wsId = SanitizeWorkspaceId(req.workspaceId ?? session.WorkspaceId);
        string dir = Path.Combine(ReplaysRootDir, wsId);
        Directory.CreateDirectory(dir);
        string dirFull = Path.GetFullPath(dir) + Path.DirectorySeparatorChar;

        string baseStem = ExtractBaseStem(req.fileName ?? $"replay_{DateTime.Now:yyyy-MM-dd_HH-mm-ss}");

        // Finalize all monitor MP4s in parallel
        var finalizeTasks = session.Writers.Select(pair => Task.Run(() =>
        {
            var (track, writer) = pair;
            try
            {
                bool ok = writer.CompleteAndWait(12_000);
                if (!ok)
                {
                    TryDeleteQuietly(writer.TempPath);
                    return (Ok: false, OutPath: (string?)null, Size: 0L, Frames: 0, Error: writer.Error);
                }

                string suffix = track.IsPrimary
                    ? $"_T{track.Slot}_BOLETA_{track.OutHeight}p{track.TradeFps}.mp4"
                    : $"_T{track.Slot}_{track.OutHeight}p{track.TradeFps}.mp4";
                string safeFile = SanitizeFileName($"{baseStem}{suffix}");
                string outPath = Path.GetFullPath(Path.Combine(dir, safeFile));
                if (!outPath.StartsWith(dirFull, StringComparison.OrdinalIgnoreCase))
                {
                    TryDeleteQuietly(writer.TempPath);
                    return (Ok: false, OutPath: (string?)null, Size: 0L, Frames: 0, Error: "Caminho inválido.");
                }

                File.Move(writer.TempPath, outPath, overwrite: true);
                long sizeBytes = new FileInfo(outPath).Length;

                var meta = new ReplayMetaSidecar
                {
                    opId = string.IsNullOrWhiteSpace(req.opId) ? null : req.opId.Trim(),
                    slot = track.Slot,
                    slotLabel = track.IsPrimary
                        ? $"Tela {track.Slot} · Boleta (Full HD {track.TradeFps}fps)"
                        : $"Tela {track.Slot} (HD {track.TradeFps}fps)",
                    isPrimary = track.IsPrimary,
                    fileName = safeFile,
                    sizeBytes = sizeBytes,
                    savedAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                    resolution = $"{track.OutWidth}x{track.OutHeight}",
                    fps = track.TradeFps,
                    mosaicLayout = null,
                };

                File.WriteAllText(
                    $"{outPath}.meta.json",
                    JsonSerializer.Serialize(meta, EngineJsonContext.Default.ReplayMetaSidecar));

                return (Ok: true, OutPath: (string?)outPath, Size: sizeBytes, Frames: writer.FramesWritten, Error: (string?)null);
            }
            catch (Exception ex)
            {
                TryDeleteQuietly(writer.TempPath);
                return (Ok: false, OutPath: (string?)null, Size: 0L, Frames: 0, Error: ex.Message);
            }
            finally
            {
                writer.Dispose();
            }
        })).ToArray();

        Task.WaitAll(finalizeTasks);

        // Apply any deferred primary monitor reorder now that trade finished
        lock (_stateLock)
        {
            if (_rebuildTracksRequested && _activeTrades.Count == 0)
            {
                _rebuildTracksRequested = false;
                RebuildTracksLocked();
            }
        }

        string? primaryPath = null;
        long totalBytes = 0;
        int savedCount = 0;
        string? firstErr = null;
        foreach (var t in finalizeTasks)
        {
            var r = t.Result;
            if (r.Ok)
            {
                savedCount++;
                totalBytes += r.Size;
                primaryPath ??= r.OutPath;
            }
            else if (firstErr == null && !string.IsNullOrWhiteSpace(r.Error))
            {
                firstErr = r.Error;
            }
        }

        if (savedCount == 0)
        {
            return new VideoActionResponse { ok = false, error = firstErr ?? "Nenhum vídeo finalizado." };
        }

        return new VideoActionResponse
        {
            ok = true,
            filePath = primaryPath,
            sizeBytes = totalBytes,
            gopCount = savedCount,
        };
    }

    public static (int width, int height) ComputeTrackResolution(MonitorDto m, bool isPrimary)
    {
        int srcW = Math.Max(320, m.width);
        int srcH = Math.Max(240, m.height);

        int maxW = isPrimary ? 1920 : 1280;
        int maxH = isPrimary ? 1080 : 720;

        if (srcW <= maxW && srcH <= maxH)
        {
            return (srcW & ~1, srcH & ~1);
        }

        double scale = Math.Min((double)maxW / srcW, (double)maxH / srcH);
        int outW = Math.Max(320, ((int)Math.Round(srcW * scale)) & ~1);
        int outH = Math.Max(240, ((int)Math.Round(srcH * scale)) & ~1);
        return (outW, outH);
    }

    public static MosaicLayoutDto BuildMosaicLayout(List<MonitorDto> monitors, bool lowPower)
    {
        var primary = monitors.Count > 0 ? monitors[0] : new MonitorDto { width = 1920, height = 1080 };
        var (pw, ph) = ComputeTrackResolution(primary, isPrimary: true);
        var quads = new List<MosaicQuadrantDto>
        {
            new()
            {
                slot = 1,
                label = "Tela 1 · Boleta (Full HD 24fps)",
                x = 0,
                y = 0,
                w = 1,
                h = 1,
                sourceWidth = primary.width,
                sourceHeight = primary.height,
            },
        };
        return new MosaicLayoutDto
        {
            width = pw,
            height = ph,
            fps = PrimaryTradeFps,
            gridCols = 1,
            gridRows = 1,
            quadrants = quads,
        };
    }

    private void RebuildTracksLocked()
    {
        foreach (var old in _tracks) old.Dispose();
        _tracks.Clear();

        if (_monitors.Count == 0) _monitors = Win32Native.EnumerateMonitors();
        if (_monitors.Count == 0) return;

        // Place the Boleta monitor (or OS primary monitor) FIRST as Slot 1 (Full HD 24 FPS)
        int primaryIdx = _preferredPrimaryMonitorIndex
            ?? _monitors.FirstOrDefault(m => m.isPrimary)?.index
            ?? _monitors[0].index;

        var ordered = new List<MonitorDto>();
        var primaryMon = _monitors.FirstOrDefault(m => m.index == primaryIdx) ?? _monitors[0];
        ordered.Add(primaryMon);
        foreach (var m in _monitors)
        {
            if (m.index == primaryMon.index) continue;
            if (ordered.Count >= 4) break;
            ordered.Add(m);
        }

        for (int i = 0; i < ordered.Count; i++)
        {
            bool isPrimary = i == 0;
            _tracks.Add(new MonitorTrack(i + 1, isPrimary, ordered[i]));
        }

        _layout = BuildMosaicLayout(ordered, _encoderKind == "mf_sw");
        _captureBackend = _tracks.Any(t => t.Capturer.IsUsingDxgi) ? "dxgi" : "gdi";
    }

    private void PrimaryCaptureLoop()
    {
        var sw = Stopwatch.StartNew();
        while (!_cts.Token.IsCancellationRequested)
        {
            MonitorTrack? primary;
            bool hasTrades;
            lock (_stateLock)
            {
                primary = _tracks.Count > 0 ? _tracks[0] : null;
                hasTrades = _activeTrades.Count > 0;
            }

            if (primary == null || (!_captureArmed && !hasTrades))
            {
                if (_cts.Token.WaitHandle.WaitOne(350)) break;
                continue;
            }

            long tickStart = sw.ElapsedMilliseconds;
            try
            {
                primary.CaptureAndDispatchIfDue(tickStart, out bool usedDxgi);
                if (usedDxgi) _captureBackend = "dxgi";
            }
            catch (Exception ex)
            {
                lock (_stateLock) _lastError = ex.Message;
            }

            int targetMs = primary.HasActiveSinks ? (1000 / PrimaryTradeFps) : (1000 / PrimaryIdleFps);
            int elapsed = (int)(sw.ElapsedMilliseconds - tickStart);
            int sleepMs = Math.Max(4, targetMs - elapsed);
            if (_cts.Token.WaitHandle.WaitOne(sleepMs)) break;
        }
    }

    private void AuxCaptureLoop()
    {
        var sw = Stopwatch.StartNew();
        while (!_cts.Token.IsCancellationRequested)
        {
            MonitorTrack[] auxTracks;
            bool hasTrades;
            lock (_stateLock)
            {
                auxTracks = _tracks.Count > 1 ? _tracks.Skip(1).ToArray() : Array.Empty<MonitorTrack>();
                hasTrades = _activeTrades.Count > 0;
            }

            if (auxTracks.Length == 0 || (!_captureArmed && !hasTrades))
            {
                if (_cts.Token.WaitHandle.WaitOne(350)) break;
                continue;
            }

            long tickStart = sw.ElapsedMilliseconds;
            bool anyActive = false;
            for (int i = 0; i < auxTracks.Length; i++)
            {
                if (_cts.Token.IsCancellationRequested) break;
                var track = auxTracks[i];
                if (track.HasActiveSinks) anyActive = true;
                try
                {
                    track.CaptureAndDispatchIfDue(sw.ElapsedMilliseconds, out _);
                }
                catch (Exception ex)
                {
                    lock (_stateLock) _lastError = ex.Message;
                }

                // Gentle 6ms stagger between auxiliary monitors keeps GPU/bus load silky smooth
                if (i + 1 < auxTracks.Length)
                {
                    if (_cts.Token.WaitHandle.WaitOne(6)) break;
                }
            }

            int targetMs = anyActive ? (1000 / AuxTradeFps) : (1000 / AuxIdleFps);
            int elapsed = (int)(sw.ElapsedMilliseconds - tickStart);
            int sleepMs = Math.Max(10, targetMs - elapsed);
            if (_cts.Token.WaitHandle.WaitOne(sleepMs)) break;
        }
    }

    private static bool OpenSinkWriter(
        string outputPath,
        uint w,
        uint h,
        uint fps,
        uint bitrateBps,
        out nint sinkWriter,
        out uint streamIndex)
    {
        // Try hardware H.264 MFT first (Intel QuickSync / NVENC / AMD AMF), then fallback to Windows Inbox Software H.264
        if (TryOpenSinkWriterMode(outputPath, w, h, fps, bitrateBps, enableHardware: true, out sinkWriter, out streamIndex))
        {
            return true;
        }
        return TryOpenSinkWriterMode(outputPath, w, h, fps, bitrateBps, enableHardware: false, out sinkWriter, out streamIndex);
    }

    private static bool TryOpenSinkWriterMode(
        string outputPath,
        uint w,
        uint h,
        uint fps,
        uint bitrateBps,
        bool enableHardware,
        out nint sinkWriter,
        out uint streamIndex)
    {
        sinkWriter = nint.Zero;
        streamIndex = 0;
        nint attrs = nint.Zero;
        nint outType = nint.Zero;
        nint inType = nint.Zero;
        bool ok = false;

        try
        {
            if (MFCreateAttributes(out attrs, 1) < 0) return false;
            SetAttributeUInt32(attrs, MF_READWRITE_ENABLE_HARDWARE_TRANSFORMS, enableHardware ? 1u : 0u);

            if (MFCreateSinkWriterFromURL(outputPath, nint.Zero, attrs, out sinkWriter) < 0 || sinkWriter == nint.Zero)
            {
                return false;
            }

            // Output media type: H.264 Main Profile (universally supported by QuickSync, NVENC, AMF, and Win Inbox MFT)
            if (MFCreateMediaType(out outType) < 0) return false;
            SetAttributeGuid(outType, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetAttributeGuid(outType, MF_MT_SUBTYPE, MFVideoFormat_H264);
            SetAttributeUInt32(outType, MF_MT_AVG_BITRATE, bitrateBps);
            SetAttributeUInt32(outType, MF_MT_INTERLACE_MODE, 2); // Progressive
            SetAttributeUInt64(outType, MF_MT_FRAME_SIZE, ((ulong)w << 32) | h);
            SetAttributeUInt64(outType, MF_MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
            SetAttributeUInt64(outType, MF_MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);
            SetAttributeUInt32(outType, MF_MT_MPEG2_PROFILE, 77); // Main Profile

            // IMFSinkWriter::AddStream (vtable slot 3)
            var addStream = (delegate* unmanaged[Stdcall]<nint, nint, out uint, int>)GetVtableMethod(sinkWriter, 3);
            if (addStream(sinkWriter, outType, out streamIndex) < 0) return false;

            // Input media type: NV12 (native hardware H.264 format, always top-down, zero extra color conversion MFT)
            if (MFCreateMediaType(out inType) < 0) return false;
            SetAttributeGuid(inType, MF_MT_MAJOR_TYPE, MFMediaType_Video);
            SetAttributeGuid(inType, MF_MT_SUBTYPE, MFVideoFormat_NV12);
            SetAttributeUInt32(inType, MF_MT_INTERLACE_MODE, 2);
            SetAttributeUInt32(inType, MF_MT_DEFAULT_STRIDE, w);
            SetAttributeUInt64(inType, MF_MT_FRAME_SIZE, ((ulong)w << 32) | h);
            SetAttributeUInt64(inType, MF_MT_FRAME_RATE, ((ulong)fps << 32) | 1u);
            SetAttributeUInt64(inType, MF_MT_PIXEL_ASPECT_RATIO, (1UL << 32) | 1u);

            // IMFSinkWriter::SetInputMediaType (vtable slot 4)
            var setInput = (delegate* unmanaged[Stdcall]<nint, uint, nint, nint, int>)GetVtableMethod(sinkWriter, 4);
            if (setInput(sinkWriter, streamIndex, inType, nint.Zero) < 0) return false;

            // IMFSinkWriter::BeginWriting (vtable slot 5)
            var beginWriting = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(sinkWriter, 5);
            if (beginWriting(sinkWriter) < 0) return false;

            ok = true;
            return true;
        }
        catch
        {
            return false;
        }
        finally
        {
            if (!ok && sinkWriter != nint.Zero)
            {
                Marshal.Release(sinkWriter);
                sinkWriter = nint.Zero;
            }
            if (inType != nint.Zero) Marshal.Release(inType);
            if (outType != nint.Zero) Marshal.Release(outType);
            if (attrs != nint.Zero) Marshal.Release(attrs);
        }
    }

    private static nint CreateVideoSample(byte[] frameData, long tsHns, long durHns)
    {
        if (MFCreateMemoryBuffer((uint)frameData.Length, out nint buf) < 0 || buf == nint.Zero) return nint.Zero;
        nint sample = nint.Zero;
        try
        {
            // IMFMediaBuffer::Lock (vtable slot 3), Unlock (slot 4), SetCurrentLength (slot 6)
            var lockBuf = (delegate* unmanaged[Stdcall]<nint, out nint, out uint, out uint, int>)GetVtableMethod(buf, 3);
            var unlockBuf = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(buf, 4);
            var setLen = (delegate* unmanaged[Stdcall]<nint, uint, int>)GetVtableMethod(buf, 6);

            if (lockBuf(buf, out nint dstPtr, out _, out _) < 0) return nint.Zero;
            Marshal.Copy(frameData, 0, dstPtr, frameData.Length);
            unlockBuf(buf);
            setLen(buf, (uint)frameData.Length);

            if (MFCreateSample(out sample) < 0 || sample == nint.Zero) return nint.Zero;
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

    private static byte[] CompressFrameZlib(byte[] raw)
    {
        using var ms = new MemoryStream(raw.Length / 10);
        using (var zs = new ZLibStream(ms, CompressionLevel.Fastest, leaveOpen: true))
        {
            zs.Write(raw, 0, raw.Length);
        }
        return ms.ToArray();
    }

    private static byte[] DecompressFrameZlib(byte[] compressed, int expectedSize)
    {
        var outBuf = new byte[expectedSize];
        using var ms = new MemoryStream(compressed);
        using var zs = new ZLibStream(ms, CompressionMode.Decompress);
        int readTotal = 0;
        while (readTotal < expectedSize)
        {
            int n = zs.Read(outBuf, readTotal, expectedSize - readTotal);
            if (n <= 0) break;
            readTotal += n;
        }
        return outBuf;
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
                for (int i = 0; i < count; i++)
                {
                    nint actPtr = Marshal.ReadIntPtr(ppActivates, i * nint.Size);
                    if (actPtr != nint.Zero) Marshal.Release(actPtr);
                }
                CoTaskMemFree(ppActivates);
            }
        }
        catch
        {
            // Software Media Foundation H.264 MFT remains available on Windows 10/11
        }
    }

    private void CleanupStaleTempFiles()
    {
        try
        {
            if (!Directory.Exists(RecordingTempDir)) return;
            foreach (var f in Directory.GetFiles(RecordingTempDir, "_tmp_*.mp4"))
            {
                TryDeleteQuietly(f);
            }
        }
        catch { /* ignore */ }
    }

    private static void TryDeleteQuietly(string path)
    {
        try { if (File.Exists(path)) File.Delete(path); } catch { /* ignore */ }
    }

    private static string ExtractBaseStem(string rawFileName)
    {
        var clean = SanitizeFileName(rawFileName);
        clean = Regex.Replace(clean, @"\.(mp4|webm|mkv)$", "", RegexOptions.IgnoreCase);
        clean = Regex.Replace(clean, @"_MOSAIC$", "", RegexOptions.IgnoreCase);
        clean = Regex.Replace(clean, @"_T[1-4]$", "", RegexOptions.IgnoreCase);
        if (string.IsNullOrWhiteSpace(clean)) clean = $"replay_{DateTime.Now:yyyy-MM-dd_HH-mm-ss}";
        return clean.Length > 130 ? clean[..130] : clean;
    }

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
        if (string.IsNullOrWhiteSpace(clean)) clean = "replay.mp4";
        return clean.Length > 180 ? clean[..180] : clean;
    }

    public void Dispose()
    {
        _running = false;
        _captureArmed = false;
        _cts.Cancel();
        _primaryThread?.Join(1200);
        _auxThread?.Join(1200);

        lock (_stateLock)
        {
            foreach (var session in _activeTrades.Values)
            {
                foreach (var (_, w) in session.Writers)
                {
                    w.Dispose();
                    TryDeleteQuietly(w.TempPath);
                }
            }
            _activeTrades.Clear();

            foreach (var t in _tracks) t.Dispose();
            _tracks.Clear();
        }

        if (_mfInitialized)
        {
            try { MFShutdown(); } catch { /* ignore */ }
            _mfInitialized = false;
        }
        _cts.Dispose();
    }
}
