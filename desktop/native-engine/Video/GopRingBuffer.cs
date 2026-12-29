using DiarioVivo.Engine.Models;

namespace DiarioVivo.Engine.Video;

/// <summary>
/// A single compressed packet (H.264 NAL access unit or AAC frame) stored in the in-RAM GOP ring.
/// </summary>
public sealed class MediaPacket
{
    public bool IsVideo { get; init; }
    public bool IsKeyFrame { get; init; }
    public long TimestampHns { get; init; }
    public long DurationHns { get; init; }
    public long WallClockMs { get; init; }
    public byte[] Data { get; init; } = Array.Empty<byte>();
}

/// <summary>
/// A self-contained GOP (starts with an H.264 IDR keyframe, ~2 seconds @ 10 FPS) plus aligned audio packets.
/// </summary>
public sealed class GopBucket
{
    public long GopId { get; init; }
    public long StartMs { get; init; }
    public long EndMs { get; set; }
    public List<MediaPacket> Packets { get; } = new();
    public long TotalBytes { get; set; }
}

public sealed class ActiveTradePin
{
    public string TradeKey { get; init; } = "";
    public string WorkspaceId { get; init; } = "default";
    public long StartGopId { get; init; }
    public long EntryMs { get; init; }
}

/// <summary>
/// Thread-safe, reference-counted in-RAM H.264 + AAC GOP Ring Buffer.
/// - While flat (no active pins): keeps only the last ~30 seconds (~3 MB RAM), 0 bytes SSD writes!
/// - While in position (1 or multiple overlapping scalps): suspends eviction from the earliest active
///   pin's startGopId until every trade referencing those GOPs has flushed its passthrough .mp4.
/// </summary>
public sealed class GopRingBuffer
{
    private readonly object _lock = new();
    private readonly LinkedList<GopBucket> _buckets = new();
    private readonly Dictionary<string, ActiveTradePin> _pins = new(StringComparer.Ordinal);
    private readonly long _idlePreRollMs;
    private readonly long _maxRamBytes;
    private long _nextGopId = 1;
    private long _totalBytes;
    private GopBucket? _currentBucket;

    public GopRingBuffer(long idlePreRollMs = 30_000, long maxRamBytes = 512L * 1024 * 1024)
    {
        _idlePreRollMs = Math.Max(10_000, idlePreRollMs);
        _maxRamBytes = Math.Max(32L * 1024 * 1024, maxRamBytes);
    }

    public void PushPacket(MediaPacket packet)
    {
        if (packet.Data.Length == 0) return;

        lock (_lock)
        {
            if (_currentBucket == null || (packet.IsVideo && packet.IsKeyFrame))
            {
                _currentBucket = new GopBucket
                {
                    GopId = _nextGopId++,
                    StartMs = packet.WallClockMs,
                    EndMs = packet.WallClockMs,
                };
                _buckets.AddLast(_currentBucket);
            }

            _currentBucket.Packets.Add(packet);
            _currentBucket.EndMs = Math.Max(_currentBucket.EndMs, packet.WallClockMs);
            _currentBucket.TotalBytes += packet.Data.Length;
            _totalBytes += packet.Data.Length;

            PruneLocked(packet.WallClockMs);
        }
    }

    public ActiveTradePin PinTrade(string tradeKey, string workspaceId, long entryMs)
    {
        lock (_lock)
        {
            long preRollCutoff = entryMs - _idlePreRollMs;
            long startGopId = _currentBucket?.GopId ?? 1;
            foreach (var b in _buckets)
            {
                if (b.EndMs >= preRollCutoff)
                {
                    startGopId = b.GopId;
                    break;
                }
            }

            var pin = new ActiveTradePin
            {
                TradeKey = tradeKey,
                WorkspaceId = workspaceId,
                StartGopId = startGopId,
                EntryMs = entryMs,
            };
            _pins[tradeKey] = pin;
            return pin;
        }
    }

    public List<GopBucket> CollectAndReleasePin(string tradeKey, long flushMs)
    {
        lock (_lock)
        {
            if (!_pins.TryGetValue(tradeKey, out var pin))
            {
                return new List<GopBucket>();
            }
            _pins.Remove(tradeKey);

            var result = new List<GopBucket>();
            foreach (var b in _buckets)
            {
                if (b.GopId >= pin.StartGopId && b.StartMs <= flushMs + 2000)
                {
                    result.Add(b);
                }
            }

            PruneLocked(flushMs);
            return result;
        }
    }

    public bool HasActivePins
    {
        get { lock (_lock) return _pins.Count > 0; }
    }

    public void ClearIdle()
    {
        lock (_lock)
        {
            if (_pins.Count > 0) return;
            _buckets.Clear();
            _currentBucket = null;
            _totalBytes = 0;
        }
    }

    public (double bufferedSec, long ramKb, int activePins) GetStats()
    {
        lock (_lock)
        {
            double sec = 0;
            if (_buckets.First != null && _buckets.Last != null)
            {
                sec = Math.Max(0, (_buckets.Last.Value.EndMs - _buckets.First.Value.StartMs) / 1000.0);
            }
            return (Math.Round(sec, 1), _totalBytes / 1024, _pins.Count);
        }
    }

    private void PruneLocked(long nowMs)
    {
        long idleCutoff = nowMs - _idlePreRollMs - 4000;
        long minPinnedGop = long.MaxValue;
        foreach (var p in _pins.Values)
        {
            if (p.StartGopId < minPinnedGop) minPinnedGop = p.StartGopId;
        }

        while (_buckets.First != null && _buckets.Count > 2)
        {
            var oldest = _buckets.First.Value;
            bool protectedByPin = oldest.GopId >= minPinnedGop;
            bool withinIdleWindow = oldest.EndMs >= idleCutoff;
            bool overHardRamCap = _totalBytes > _maxRamBytes;

            if (!overHardRamCap && (protectedByPin || withinIdleWindow))
            {
                break;
            }

            _totalBytes -= oldest.TotalBytes;
            _buckets.RemoveFirst();
        }
    }
}
