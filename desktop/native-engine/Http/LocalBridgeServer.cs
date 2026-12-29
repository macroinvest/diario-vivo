using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using DiarioVivo.Engine.Capture;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;
using DiarioVivo.Engine.Rtd;
using DiarioVivo.Engine.Video;

namespace DiarioVivo.Engine.Http;

/// <summary>
/// Loopback-only HTTP server on http://127.0.0.1:8765 serving RTD, 30/90 Hz Boleta bundles,
/// Profit Audit exports/clipboard, and Native Video GOP Ring endpoints.
/// </summary>
public sealed class LocalBridgeServer : IDisposable
{
    private readonly ProfitRtdClient _rtd;
    private readonly BoletaWatcher _boleta;
    private readonly NativeVideoEngine _video;
    private readonly HttpListener _listener = new();
    private readonly CancellationTokenSource _cts = new();
    private Thread? _acceptThread;

    public LocalBridgeServer(ProfitRtdClient rtd, BoletaWatcher boleta, NativeVideoEngine video)
    {
        _rtd = rtd;
        _boleta = boleta;
        _video = video;
        _listener.Prefixes.Add($"http://127.0.0.1:{EngineConstants.Port}/");
    }

    public void Start()
    {
        _listener.Start();
        _acceptThread = new Thread(AcceptLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.HttpBridge",
        };
        _acceptThread.Start();
    }

    private void AcceptLoop()
    {
        while (!_cts.Token.IsCancellationRequested)
        {
            try
            {
                var ctx = _listener.GetContext();
                ThreadPool.QueueUserWorkItem(_ => HandleRequest(ctx));
            }
            catch (HttpListenerException)
            {
                break;
            }
            catch (ObjectDisposedException)
            {
                break;
            }
            catch
            {
                // Keep listening
            }
        }
    }

    private void HandleRequest(HttpListenerContext ctx)
    {
        var req = ctx.Request;
        var res = ctx.Response;
        try
        {
            AddCorsHeaders(req, res);

            if (req.HttpMethod.Equals("OPTIONS", StringComparison.OrdinalIgnoreCase))
            {
                res.StatusCode = 204;
                res.Close();
                return;
            }

            string path = (req.Url?.AbsolutePath ?? "/").TrimEnd('/');
            if (string.IsNullOrEmpty(path)) path = "/";

            switch (path)
            {
                case "/rtd":
                {
                    string? armParam = req.QueryString["arm"];
                    if (armParam == "1") _rtd.SetArmed(true);
                    else if (armParam == "0") _rtd.SetArmed(false);
                    WriteJson(res, _rtd.GetSnapshot(), EngineJsonContext.Default.RtdResponse);
                    return;
                }

                case "/hf-monitors":
                    WriteJson(res, new HfMonitorsResponse
                    {
                        ok = true,
                        connectorVersion = EngineConstants.Version,
                        monitors = Win32Native.EnumerateMonitors(),
                    }, EngineJsonContext.Default.HfMonitorsResponse);
                    return;

                case "/profit-audit":
                case "/profit-exports":
                    WriteJson(res, _rtd.GetAuditSnapshot(), EngineJsonContext.Default.ProfitAuditResponse);
                    return;

                case "/bundle-status":
                    WriteJson(res, _boleta.GetStatus(), EngineJsonContext.Default.BundleStatusResponse);
                    return;

                case "/bundle-config":
                    if (req.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
                    {
                        var cfg = ReadJson(req, EngineJsonContext.Default.BundleConfigRequest) ?? new BundleConfigRequest();
                        _rtd.SetArmed(cfg.enabled);
                        if (cfg.rois != null && cfg.rois.TryGetValue("qtd", out var qtdRoi) && qtdRoi.width > 0 && qtdRoi.height > 0)
                        {
                            _video.SetPrimaryMonitorByPoint(
                                qtdRoi.left + qtdRoi.width / 2,
                                qtdRoi.top + qtdRoi.height / 2);
                        }
                        if (cfg.monitorOrder != null && cfg.monitorOrder.Length > 0)
                        {
                            _video.SetMonitorOrder(cfg.monitorOrder);
                        }
                        _video.SetArmed(cfg.enabled);
                        WriteJson(res, _boleta.Configure(cfg), EngineJsonContext.Default.BundleConfigResponse);
                        return;
                    }
                    break;

                case "/bundle-probe":
                    if (req.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
                    {
                        var probeReq = ReadJson(req, EngineJsonContext.Default.BundleProbeRequest) ?? new BundleProbeRequest();
                        WriteJson(res, _boleta.ProbeMonitors(probeReq), EngineJsonContext.Default.BundleProbeResponse);
                        return;
                    }
                    break;

                case "/bundle-pop":
                    var (dvbd, remaining) = _boleta.PopSealedBundleBinary();
                    if (dvbd == null)
                    {
                        WriteJson(res, new BundlePopEmptyResponse { ok = true, remaining = remaining, bundle = null }, EngineJsonContext.Default.BundlePopEmptyResponse);
                        return;
                    }
                    res.StatusCode = 200;
                    res.ContentType = "application/octet-stream";
                    res.ContentLength64 = dvbd.Length;
                    res.OutputStream.Write(dvbd, 0, dvbd.Length);
                    res.Close();
                    return;

                case "/video/status":
                    WriteJson(res, _video.GetStatus(_boleta.CurrentBackend), EngineJsonContext.Default.VideoStatusResponse);
                    return;

                case "/video/pin":
                    if (req.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
                    {
                        var pinReq = ReadJson(req, EngineJsonContext.Default.VideoPinRequest) ?? new VideoPinRequest();
                        WriteJson(res, _video.PinTrade(pinReq), EngineJsonContext.Default.VideoActionResponse);
                        return;
                    }
                    break;

                case "/video/flush":
                    if (req.HttpMethod.Equals("POST", StringComparison.OrdinalIgnoreCase))
                    {
                        var flushReq = ReadJson(req, EngineJsonContext.Default.VideoFlushRequest) ?? new VideoFlushRequest();
                        WriteJson(res, _video.FlushTrade(flushReq), EngineJsonContext.Default.VideoActionResponse);
                        return;
                    }
                    break;
            }

            res.StatusCode = 404;
            res.Close();
        }
        catch
        {
            try
            {
                res.StatusCode = 500;
                res.Close();
            }
            catch
            {
                // ignore
            }
        }
    }

    private static void AddCorsHeaders(HttpListenerRequest req, HttpListenerResponse res)
    {
        string? origin = req.Headers["Origin"];
        if (!string.IsNullOrWhiteSpace(origin) && IsAllowedOrigin(origin))
        {
            res.Headers["Access-Control-Allow-Origin"] = origin;
            res.Headers["Vary"] = "Origin";
        }
        res.Headers["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
        res.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        res.Headers["Access-Control-Allow-Private-Network"] = "true";
        res.Headers["Cache-Control"] = "no-store";
    }

    private static bool IsAllowedOrigin(string origin)
    {
        return origin.StartsWith("http://127.0.0.1:", StringComparison.OrdinalIgnoreCase)
            || origin.StartsWith("http://localhost:", StringComparison.OrdinalIgnoreCase)
            || origin.Equals("https://diario-vivo.ai.studio", StringComparison.OrdinalIgnoreCase)
            || origin.EndsWith(".run.app", StringComparison.OrdinalIgnoreCase);
    }

    private static T? ReadJson<T>(HttpListenerRequest req, JsonTypeInfo<T> typeInfo)
    {
        using var reader = new StreamReader(req.InputStream, Encoding.UTF8);
        string body = reader.ReadToEnd();
        if (string.IsNullOrWhiteSpace(body)) return default;
        return JsonSerializer.Deserialize(body, typeInfo);
    }

    private static void WriteJson<T>(HttpListenerResponse res, T payload, JsonTypeInfo<T> typeInfo)
    {
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(payload, typeInfo);
        res.StatusCode = 200;
        res.ContentType = "application/json; charset=utf-8";
        res.ContentLength64 = bytes.Length;
        res.OutputStream.Write(bytes, 0, bytes.Length);
        res.Close();
    }

    public void Dispose()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { /* ignore */ }
        try { _listener.Close(); } catch { /* ignore */ }
        _acceptThread?.Join(800);
        _cts.Dispose();
    }
}
