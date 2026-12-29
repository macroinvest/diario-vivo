using System.Text.Json.Serialization;

namespace DiarioVivo.Engine.Models;

public sealed class MonitorDto
{
    public int index { get; set; }
    public string name { get; set; } = "";
    public int left { get; set; }
    public int top { get; set; }
    public int width { get; set; }
    public int height { get; set; }
    public bool isPrimary { get; set; }
}

public sealed class HfMonitorsResponse
{
    public bool ok { get; set; } = true;
    public string connectorVersion { get; set; } = EngineConstants.Version;
    public List<MonitorDto> monitors { get; set; } = new();
}

public sealed class RoiRectDto
{
    public int left { get; set; }
    public int top { get; set; }
    public int width { get; set; }
    public int height { get; set; }
}

public sealed class RelRectDto
{
    public double x { get; set; }
    public double y { get; set; }
    public double w { get; set; }
    public double h { get; set; }
}

public sealed class BundleProbeRequest
{
    public RelRectDto? relRect { get; set; }
}

public sealed class BundleProbeItemDto
{
    public int monitorIndex { get; set; }
    public int width { get; set; }
    public int height { get; set; }
    public string rgbaB64 { get; set; } = "";
}

public sealed class BundleProbeResponse
{
    public bool ok { get; set; } = true;
    public List<BundleProbeItemDto> probes { get; set; } = new();
}

public sealed class BundleConfigRequest
{
    public bool enabled { get; set; }
    public int idleHz { get; set; } = 30;
    public int activeHz { get; set; } = 90;
    public bool reset { get; set; }
    public Dictionary<string, RoiRectDto>? rois { get; set; }
    public int[]? monitorOrder { get; set; }
}

public sealed class BundleConfigResponse
{
    public bool ok { get; set; } = true;
    public bool enabled { get; set; }
    public string connectorVersion { get; set; } = EngineConstants.Version;
}

public sealed class BundleStatusResponse
{
    public bool ok { get; set; } = true;
    public bool enabled { get; set; }
    public string connectorVersion { get; set; } = EngineConstants.Version;
    public string phase { get; set; } = "IDLE";
    public bool inPosition { get; set; }
    public string? side { get; set; }
    public long? startedMs { get; set; }
    public long? lastClosedMs { get; set; }
    public double actualHz { get; set; }
    public int? activeBundleId { get; set; }
    public int sealedCount { get; set; }
    public int lastBuyPx { get; set; }
    public int lastRedPx { get; set; }
    public int lastBrightPx { get; set; }
    public string? lastError { get; set; }
    public string boletaBackend { get; set; } = "dxgi_crop";
}

public sealed class RtdTickDto
{
    public long tsMs { get; set; }
    public double ult { get; set; }
    public double? agrSaldo { get; set; }
}

public sealed class RtdQuoteDto
{
    public double? ult { get; set; }
    public string? hora { get; set; }
    public double? neg { get; set; }
    public double? qtd { get; set; }
    public double? ocp { get; set; }
    public double? ovd { get; set; }
    public double? voc { get; set; }
    public double? vov { get; set; }
    public double? agc { get; set; }
    public double? agv { get; set; }
    public double? agrSaldo { get; set; }
    public double? vwap { get; set; }
    public double? aju { get; set; }
    public double? prio { get; set; }
    public long updatedMs { get; set; }
    public List<RtdTickDto> recentTicks { get; set; } = new();
}

public sealed class RtdResponse
{
    public bool ok { get; set; }
    public string source { get; set; } = "PROFIT_RTD";
    public string connectorVersion { get; set; } = EngineConstants.Version;
    public string engineKind { get; set; } = "dotnet-aot";
    public string exportWatchDir { get; set; } = "";
    public string? error { get; set; }
    public long tsMs { get; set; }
    public Dictionary<string, RtdQuoteDto> quotes { get; set; } = new();
}

public sealed class ProfitExportFileDto
{
    public string name { get; set; } = "";
    public long mtimeMs { get; set; }
    public string content { get; set; } = "";
}

public sealed class ProfitAuditResponse
{
    public bool ok { get; set; } = true;
    public string connectorVersion { get; set; } = EngineConstants.Version;
    public string exportWatchDir { get; set; } = "";
    public ProfitExportFileDto? latestExport { get; set; }
    public int clipboardSeq { get; set; }
    public string? clipboardText { get; set; }
    public long? clipboardCapturedMs { get; set; }
}

public sealed class MosaicQuadrantDto
{
    public int slot { get; set; }
    public string label { get; set; } = "";
    public double x { get; set; }
    public double y { get; set; }
    public double w { get; set; }
    public double h { get; set; }
    public int sourceWidth { get; set; }
    public int sourceHeight { get; set; }
}

public sealed class MosaicLayoutDto
{
    public int width { get; set; }
    public int height { get; set; }
    public int fps { get; set; }
    public int gridCols { get; set; }
    public int gridRows { get; set; }
    public List<MosaicQuadrantDto> quadrants { get; set; } = new();
}

public sealed class VideoStatusResponse
{
    public bool ok { get; set; } = true;
    public bool running { get; set; }
    public string engineKind { get; set; } = "dotnet-aot";
    public string connectorVersion { get; set; } = EngineConstants.Version;
    public string encoder { get; set; } = "mf_hw";
    public string encoderName { get; set; } = "Windows Media Foundation H.264";
    public string captureBackend { get; set; } = "dxgi";
    public string boletaBackend { get; set; } = "dxgi_crop";
    public int windowsBuild { get; set; }
    public int width { get; set; }
    public int height { get; set; }
    public int fps { get; set; }
    public int monitorCount { get; set; }
    public double ringBufferedSec { get; set; }
    public long ringRamKb { get; set; }
    public int activePins { get; set; }
    public string? gpuName { get; set; }
    public bool dedicatedGpu { get; set; }
    public int activeEncoderCount { get; set; }
    public bool gpuColorConvert { get; set; }
    public MosaicLayoutDto? layout { get; set; }
    public string? lastError { get; set; }
}

public sealed class VideoPinRequest
{
    public string tradeKey { get; set; } = "";
    public string workspaceId { get; set; } = "default";
    public long entryMs { get; set; }
}

public sealed class VideoFlushRequest
{
    public string tradeKey { get; set; } = "";
    public string workspaceId { get; set; } = "default";
    public string? opId { get; set; }
    public string? fileName { get; set; }
    public long flushMs { get; set; }
}

public sealed class VideoActionResponse
{
    public bool ok { get; set; }
    public string? filePath { get; set; }
    public long sizeBytes { get; set; }
    public int gopCount { get; set; }
    public string? error { get; set; }
}

public sealed class ReplayMetaSidecar
{
    public string? opId { get; set; }
    public int slot { get; set; } = 1;
    public string slotLabel { get; set; } = "Mosaico";
    public bool isPrimary { get; set; } = true;
    public string fileName { get; set; } = "";
    public long sizeBytes { get; set; }
    public long savedAt { get; set; }
    public string resolution { get; set; } = "";
    public int fps { get; set; } = 10;
    public MosaicLayoutDto? mosaicLayout { get; set; }
}

public sealed class BundlePopEmptyResponse
{
    public bool ok { get; set; } = true;
    public int remaining { get; set; }
    public string? bundle { get; set; }
}

public static class EngineConstants
{
    public const string Version = "2.0.6";
    public const int Port = 8765;
    public const int Win11MinBuild = 22000;
}

[JsonSourceGenerationOptions(WriteIndented = false, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(HfMonitorsResponse))]
[JsonSerializable(typeof(BundleProbeRequest))]
[JsonSerializable(typeof(BundleProbeResponse))]
[JsonSerializable(typeof(BundleConfigRequest))]
[JsonSerializable(typeof(BundleConfigResponse))]
[JsonSerializable(typeof(BundleStatusResponse))]
[JsonSerializable(typeof(RtdResponse))]
[JsonSerializable(typeof(ProfitAuditResponse))]
[JsonSerializable(typeof(VideoStatusResponse))]
[JsonSerializable(typeof(VideoPinRequest))]
[JsonSerializable(typeof(VideoFlushRequest))]
[JsonSerializable(typeof(VideoActionResponse))]
[JsonSerializable(typeof(MosaicLayoutDto))]
[JsonSerializable(typeof(ReplayMetaSidecar))]
[JsonSerializable(typeof(BundlePopEmptyResponse))]
[JsonSerializable(typeof(int[]))]
[JsonSerializable(typeof(Dictionary<string, List<RtdTickDto>>), TypeInfoPropertyName = "RtdTicksMap")]
[JsonSerializable(typeof(Dictionary<string, RtdQuoteDto>), TypeInfoPropertyName = "RtdEntrySnapshotMap")]
public partial class EngineJsonContext : JsonSerializerContext
{
}
