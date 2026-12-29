using System.Globalization;
using System.Runtime.CompilerServices;
using System.Runtime.InteropServices;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;

namespace DiarioVivo.Engine.Rtd;

/// <summary>
/// Lean Profit Pro COM RTD client + Documents\DiarioVivo\ProfitExports CSV watcher + Clipboard audit watcher.
/// Uses NativeAOT-safe raw COM vtables (zero [ComImport], zero Excel needed) to call:
///   IRtdServer::ServerStart -> ConnectData -> RefreshData -> Heartbeat -> ServerTerminate.
/// Subscribes only to essential B3 trading columns (HOR, ULT, NEG, QTD, OCP, OVD, VOC, VOV, AGC, AGV, SAGR, VWAP, AJU, PRIO)
/// across live & replay mini-futures symbols so tick updates arrive with minimal server load and exact MEP/MEN precision.
/// </summary>
public sealed unsafe class ProfitRtdClient : IDisposable
{
    private const uint CLSCTX_LOCAL_SERVER = 0x4;
    private const uint CLSCTX_INPROC_SERVER = 0x1;
    private const uint COINIT_APARTMENTTHREADED = 0x2;

    private const ushort VT_I2 = 2;
    private const ushort VT_I4 = 3;
    private const ushort VT_R4 = 4;
    private const ushort VT_R8 = 5;
    private const ushort VT_CY = 6;
    private const ushort VT_BSTR = 8;
    private const ushort VT_VARIANT = 12;
    private const ushort VT_I8 = 20;

    private static readonly Guid IID_IUnknown = new("00000000-0000-0000-C000-000000000046");
    private static readonly Guid IID_IDispatch = new("00020400-0000-0000-C000-000000000046");
    private static readonly Guid IID_IRtdServer = new("EC0E6191-DB51-11D3-8F3E-00C04F3651B8");
    private static readonly Guid IID_IRTDUpdateEvent = new("A43788C1-D91B-11D3-8F39-00C04F3651B8");

    // Lean Profit Pro B3 symbols (live continuous + replay _G_0) and essential columns only
    private static readonly string[] WatchedSymbols =
    {
        "WDOFUT_F_0",
        "WINFUT_F_0",
        "WDOFUT_G_0",
        "WINFUT_G_0",
        "DOLFUT_F_0",
        "DOLFUT_G_0",
        "INDFUT_F_0",
        "INDFUT_G_0",
    };

    private static readonly string[] WatchedFields =
    {
        "HOR", "ULT", "NEG", "QTD", "OCP", "OVD", "VOC", "VOV",
        "AGC", "AGV", "SAGR", "VWAP", "AJU", "PRIO",
    };

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct Variant24
    {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public short i2Val;
        [FieldOffset(8)] public int i4Val;
        [FieldOffset(8)] public long i8Val;
        [FieldOffset(8)] public float r4Val;
        [FieldOffset(8)] public double r8Val;
        [FieldOffset(8)] public nint ptrVal;
    }

    [DllImport("ole32.dll")]
    private static extern int CoInitializeEx(nint pvReserved, uint dwCoInit);

    [DllImport("ole32.dll")]
    private static extern void CoUninitialize();

    [DllImport("ole32.dll", CharSet = CharSet.Unicode)]
    private static extern int CLSIDFromProgID(string lpszProgID, out Guid pclsid);

    [DllImport("ole32.dll")]
    private static extern int CoCreateInstance(
        ref Guid rclsid,
        nint pUnkOuter,
        uint dwClsContext,
        ref Guid riid,
        out nint ppv);

    [DllImport("oleaut32.dll", CharSet = CharSet.Unicode)]
    private static extern nint SysAllocString(string s);

    [DllImport("oleaut32.dll")]
    private static extern void SysFreeString(nint bstr);

    [DllImport("oleaut32.dll")]
    private static extern int VariantClear(Variant24* pvarg);

    [DllImport("oleaut32.dll")]
    private static extern nint SafeArrayCreateVector(ushort vt, int lLbound, uint cElements);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayDestroy(nint psa);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayAccessData(nint psa, out nint ppvData);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayUnaccessData(nint psa);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetLBound(nint psa, uint nDim, out int plLbound);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetUBound(nint psa, uint nDim, out int plUbound);

    [DllImport("oleaut32.dll")]
    private static extern int SafeArrayGetElement(nint psa, int* rgIndices, Variant24* pv);

    // Unmanaged COM IRTDUpdateEvent singleton stub (NativeAOT-safe, zero reflection)
    private static volatile bool _rtdUpdatePending;
    private static int _heartbeatIntervalMs = 15000;
    private static nint _callbackVtablePtr;
    private static nint _callbackObjPtr;

    private readonly CancellationTokenSource _cts = new();
    private readonly object _lock = new();
    private readonly Dictionary<string, RtdQuoteDto> _quotes = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, List<RtdTickDto>> _tradeTicks = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<int, (string Symbol, string Field)> _topicMap = new();
    private bool _collectingTradeTicks;
    private bool _connected;
    private string? _lastError = "Aguardando conexão com RTDTrading.RTDServer...";

    private uint _lastClipSeq;
    private int _auditClipSeq;
    private string? _auditClipText;
    private long? _auditClipTsMs;

    private Thread? _rtdThread;
    private Thread? _clipThread;

    public string ExportWatchDir { get; }

    public ProfitRtdClient()
    {
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        ExportWatchDir = Path.Combine(docs, "DiarioVivo", "ProfitExports");
        Directory.CreateDirectory(ExportWatchDir);
        EnsureCallbackStubInitialized();
    }

    public void Start()
    {
        _rtdThread = new Thread(RtdStaLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.ProfitRTD",
            Priority = ThreadPriority.BelowNormal,
        };
        _rtdThread.Start();

        _clipThread = new Thread(ClipboardLoop)
        {
            IsBackground = true,
            Name = "DiarioVivo.ClipboardAudit",
            Priority = ThreadPriority.BelowNormal,
        };
        _clipThread.Start();
    }

    public bool IsRtdConnected
    {
        get { lock (_lock) return _connected; }
    }

    public RtdResponse GetSnapshot()
    {
        lock (_lock)
        {
            var copy = new Dictionary<string, RtdQuoteDto>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in _quotes)
            {
                copy[kv.Key] = new RtdQuoteDto
                {
                    ult = kv.Value.ult,
                    hora = kv.Value.hora,
                    neg = kv.Value.neg,
                    qtd = kv.Value.qtd,
                    ocp = kv.Value.ocp,
                    ovd = kv.Value.ovd,
                    voc = kv.Value.voc,
                    vov = kv.Value.vov,
                    agc = kv.Value.agc,
                    agv = kv.Value.agv,
                    agrSaldo = kv.Value.agrSaldo,
                    vwap = kv.Value.vwap,
                    aju = kv.Value.aju,
                    prio = kv.Value.prio,
                    updatedMs = kv.Value.updatedMs,
                    recentTicks = kv.Value.recentTicks.TakeLast(120).ToList(),
                };
            }

            return new RtdResponse
            {
                ok = _connected && copy.Count > 0,
                source = "PROFIT_RTD",
                connectorVersion = EngineConstants.Version,
                engineKind = "dotnet-aot",
                exportWatchDir = ExportWatchDir,
                error = _connected ? null : _lastError,
                tsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                quotes = copy,
            };
        }
    }

    public Dictionary<string, RtdQuoteDto> BeginTradeTickCollection()
    {
        lock (_lock)
        {
            _collectingTradeTicks = true;
            _tradeTicks.Clear();
            var snap = new Dictionary<string, RtdQuoteDto>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in _quotes)
            {
                snap[kv.Key] = kv.Value;
                _tradeTicks[kv.Key] = kv.Value.recentTicks.TakeLast(30).ToList();
            }
            return snap;
        }
    }

    public Dictionary<string, List<RtdTickDto>> DetachTradeTicks()
    {
        lock (_lock)
        {
            _collectingTradeTicks = false;
            var outMap = new Dictionary<string, List<RtdTickDto>>(StringComparer.OrdinalIgnoreCase);
            foreach (var kv in _tradeTicks)
            {
                if (kv.Value.Count > 0) outMap[kv.Key] = new List<RtdTickDto>(kv.Value);
            }
            _tradeTicks.Clear();
            return outMap;
        }
    }

    public ProfitAuditResponse GetAuditSnapshot()
    {
        ProfitExportFileDto? latestFile = null;
        try
        {
            if (Directory.Exists(ExportWatchDir))
            {
                var best = new DirectoryInfo(ExportWatchDir)
                    .GetFiles()
                    .Where(f => f.Extension.Equals(".csv", StringComparison.OrdinalIgnoreCase) ||
                                f.Extension.Equals(".txt", StringComparison.OrdinalIgnoreCase))
                    .OrderByDescending(f => f.LastWriteTimeUtc)
                    .FirstOrDefault();

                if (best != null && best.Length > 0 && best.Length <= 5 * 1024 * 1024)
                {
                    latestFile = new ProfitExportFileDto
                    {
                        name = best.Name,
                        mtimeMs = new DateTimeOffset(best.LastWriteTimeUtc).ToUnixTimeMilliseconds(),
                        content = File.ReadAllText(best.FullName),
                    };
                }
            }
        }
        catch
        {
            // Ignore transient file locks while Profit is writing CSV
        }

        lock (_lock)
        {
            return new ProfitAuditResponse
            {
                ok = true,
                connectorVersion = EngineConstants.Version,
                exportWatchDir = ExportWatchDir,
                latestExport = latestFile,
                clipboardSeq = _auditClipSeq,
                clipboardText = _auditClipText,
                clipboardCapturedMs = _auditClipTsMs,
            };
        }
    }

    private void ApplyFieldValue(string symbol, string field, string? strVal, double? numVal)
    {
        long nowMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_lock)
        {
            if (!_quotes.TryGetValue(symbol, out var q))
            {
                q = new RtdQuoteDto();
                _quotes[symbol] = q;
            }

            double? parsed = numVal ?? ParseBrDouble(strVal);
            bool tickRelevant = false;

            switch (field)
            {
                case "HOR":
                    if (!string.IsNullOrWhiteSpace(strVal)) q.hora = strVal.Trim();
                    break;
                case "ULT":
                    if (parsed.HasValue && parsed.Value > 0)
                    {
                        q.ult = parsed.Value;
                        tickRelevant = true;
                    }
                    break;
                case "NEG": if (parsed.HasValue) q.neg = parsed.Value; break;
                case "QTD": if (parsed.HasValue) q.qtd = parsed.Value; break;
                case "OCP": if (parsed.HasValue) q.ocp = parsed.Value; break;
                case "OVD": if (parsed.HasValue) q.ovd = parsed.Value; break;
                case "VOC": if (parsed.HasValue) q.voc = parsed.Value; break;
                case "VOV": if (parsed.HasValue) q.vov = parsed.Value; break;
                case "AGC": if (parsed.HasValue) q.agc = parsed.Value; break;
                case "AGV": if (parsed.HasValue) q.agv = parsed.Value; break;
                case "SAGR": if (parsed.HasValue) q.agrSaldo = parsed.Value; break;
                case "VWAP": if (parsed.HasValue) q.vwap = parsed.Value; break;
                case "AJU": if (parsed.HasValue) q.aju = parsed.Value; break;
                case "PRIO": if (parsed.HasValue) q.prio = parsed.Value; break;
            }

            q.updatedMs = nowMs;

            if (tickRelevant && q.ult.HasValue)
            {
                var tk = new RtdTickDto { tsMs = nowMs, ult = q.ult.Value, agrSaldo = q.agrSaldo };
                q.recentTicks.Add(tk);
                if (q.recentTicks.Count > 240) q.recentTicks.RemoveRange(0, q.recentTicks.Count - 240);

                if (_collectingTradeTicks)
                {
                    if (!_tradeTicks.TryGetValue(symbol, out var list))
                    {
                        list = new List<RtdTickDto>();
                        _tradeTicks[symbol] = list;
                    }
                    if (list.Count < 6000) list.Add(tk);
                }
            }
        }
    }

    private void RtdStaLoop()
    {
        CoInitializeEx(nint.Zero, COINIT_APARTMENTTHREADED);
        try
        {
            while (!_cts.Token.IsCancellationRequested)
            {
                int hrClsid = CLSIDFromProgID("RTDTrading.RTDServer", out Guid clsid);
                if (hrClsid < 0)
                {
                    lock (_lock)
                    {
                        _connected = false;
                        _lastError = "Profit Pro RTD não registrado (Modo Profit One ativo se configurado).";
                    }
                    if (_cts.Token.WaitHandle.WaitOne(5000)) break;
                    continue;
                }

                Guid iid = IID_IRtdServer;
                int hrCreate = CoCreateInstance(ref clsid, nint.Zero, CLSCTX_LOCAL_SERVER | CLSCTX_INPROC_SERVER, ref iid, out nint rtdServer);
                if (hrCreate < 0 || rtdServer == nint.Zero)
                {
                    lock (_lock)
                    {
                        _connected = false;
                        _lastError = "Aguardando Profit Pro com Exportar em Tempo Real (RTD) ativo...";
                    }
                    if (_cts.Token.WaitHandle.WaitOne(3000)) break;
                    continue;
                }

                bool started = false;
                try
                {
                    // IRtdServer vtable: 7=ServerStart, 8=ConnectData, 9=RefreshData, 10=DisconnectData, 11=Heartbeat, 12=ServerTerminate
                    var serverStart = (delegate* unmanaged[Stdcall]<nint, nint, out int, int>)GetVtableMethod(rtdServer, 7);
                    var connectData = (delegate* unmanaged[Stdcall]<nint, int, nint*, short*, Variant24*, int>)GetVtableMethod(rtdServer, 8);
                    var refreshData = (delegate* unmanaged[Stdcall]<nint, out int, out nint, int>)GetVtableMethod(rtdServer, 9);
                    var heartbeat = (delegate* unmanaged[Stdcall]<nint, out int, int>)GetVtableMethod(rtdServer, 11);
                    var serverTerminate = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(rtdServer, 12);

                    int hrStart = serverStart(rtdServer, _callbackObjPtr, out int startResult);
                    if (hrStart < 0 || startResult <= 0)
                    {
                        lock (_lock)
                        {
                            _connected = false;
                            _lastError = "Profit Pro RTD não iniciou (ative Exportar em Tempo Real no Profit).";
                        }
                        if (_cts.Token.WaitHandle.WaitOne(3000)) break;
                        continue;
                    }
                    started = true;

                    // Subscribe lean B3 topics
                    _topicMap.Clear();
                    int nextTopicId = 1;
                    foreach (var sym in WatchedSymbols)
                    {
                        foreach (var field in WatchedFields)
                        {
                            int tid = nextTopicId++;
                            _topicMap[tid] = (sym, field);
                            ConnectTopic(rtdServer, connectData, tid, sym, field);
                        }
                    }

                    lock (_lock)
                    {
                        _connected = true;
                        _lastError = null;
                    }

                    long lastHbTick = Environment.TickCount64;
                    while (!_cts.Token.IsCancellationRequested)
                    {
                        bool needRefresh = _rtdUpdatePending;
                        _rtdUpdatePending = false;

                        if (needRefresh || _collectingTradeTicks)
                        {
                            PollRefreshData(rtdServer, refreshData);
                        }

                        long nowTick = Environment.TickCount64;
                        if (nowTick - lastHbTick >= 2000)
                        {
                            lastHbTick = nowTick;
                            int hrHb = heartbeat(rtdServer, out int alive);
                            if (hrHb < 0 || alive <= 0)
                            {
                                lock (_lock)
                                {
                                    _connected = false;
                                    _lastError = "Profit Pro RTD desconectado — reconectando...";
                                }
                                break;
                            }
                        }

                        int waitMs = _collectingTradeTicks ? 35 : 150;
                        if (_cts.Token.WaitHandle.WaitOne(waitMs)) break;
                    }

                    if (started)
                    {
                        try { serverTerminate(rtdServer); } catch { /* ignore */ }
                    }
                }
                finally
                {
                    Marshal.Release(rtdServer);
                }
            }
        }
        finally
        {
            CoUninitialize();
        }
    }

    private void ConnectTopic(
        nint rtdServer,
        delegate* unmanaged[Stdcall]<nint, int, nint*, short*, Variant24*, int> connectData,
        int topicId,
        string symbol,
        string field)
    {
        nint psa = SafeArrayCreateVector(VT_VARIANT, 0, 2);
        if (psa == nint.Zero) return;
        Variant24 outVar = default;
        try
        {
            if (SafeArrayAccessData(psa, out nint dataPtr) >= 0)
            {
                var arr = (Variant24*)dataPtr;
                arr[0].vt = VT_BSTR;
                arr[0].ptrVal = SysAllocString(symbol);
                arr[1].vt = VT_BSTR;
                arr[1].ptrVal = SysAllocString(field);
                SafeArrayUnaccessData(psa);
            }

            short getNew = -1; // VARIANT_TRUE
            nint psaCopy = psa;
            int hr = connectData(rtdServer, topicId, &psaCopy, &getNew, &outVar);
            if (hr >= 0)
            {
                ExtractVariant(in outVar, out string? s, out double? d);
                if (s != null || d.HasValue)
                {
                    ApplyFieldValue(symbol, field, s, d);
                }
            }
        }
        finally
        {
            VariantClear(&outVar);
            SafeArrayDestroy(psa);
        }
    }

    private void PollRefreshData(
        nint rtdServer,
        delegate* unmanaged[Stdcall]<nint, out int, out nint, int> refreshData)
    {
        int hr = refreshData(rtdServer, out int topicCount, out nint psa);
        if (hr < 0 || psa == nint.Zero) return;
        try
        {
            if (topicCount <= 0) return;
            if (SafeArrayGetLBound(psa, 2, out int lb) < 0 || SafeArrayGetUBound(psa, 2, out int ub) < 0) return;

            int* idx = stackalloc int[2];
            for (int col = lb; col <= ub; col++)
            {
                Variant24 idVar = default;
                Variant24 valVar = default;
                try
                {
                    idx[0] = 0;
                    idx[1] = col;
                    if (SafeArrayGetElement(psa, idx, &idVar) < 0) continue;

                    idx[0] = 1;
                    idx[1] = col;
                    if (SafeArrayGetElement(psa, idx, &valVar) < 0) continue;

                    ExtractVariant(in idVar, out _, out double? tidNum);
                    if (!tidNum.HasValue) continue;
                    int tid = (int)Math.Round(tidNum.Value);
                    if (!_topicMap.TryGetValue(tid, out var meta)) continue;

                    ExtractVariant(in valVar, out string? s, out double? d);
                    if (s != null || d.HasValue)
                    {
                        ApplyFieldValue(meta.Symbol, meta.Field, s, d);
                    }
                }
                finally
                {
                    VariantClear(&idVar);
                    VariantClear(&valVar);
                }
            }
        }
        finally
        {
            SafeArrayDestroy(psa);
        }
    }

    private static void ExtractVariant(in Variant24 v, out string? strVal, out double? numVal)
    {
        strVal = null;
        numVal = null;
        switch (v.vt)
        {
            case VT_R8:
                if (double.IsFinite(v.r8Val)) numVal = v.r8Val;
                break;
            case VT_R4:
                if (float.IsFinite(v.r4Val)) numVal = v.r4Val;
                break;
            case VT_I4:
                numVal = v.i4Val;
                break;
            case VT_I2:
                numVal = v.i2Val;
                break;
            case VT_I8:
                numVal = v.i8Val;
                break;
            case VT_CY:
                numVal = v.i8Val / 10000.0;
                break;
            case VT_BSTR:
                if (v.ptrVal != nint.Zero)
                {
                    strVal = Marshal.PtrToStringBSTR(v.ptrVal);
                }
                break;
        }
    }

    private static void EnsureCallbackStubInitialized()
    {
        if (_callbackObjPtr != nint.Zero) return;
        // Build static unmanaged COM vtable for IRTDUpdateEvent (11 slots: IUnknown 0..2, IDispatch 3..6, IRTDUpdateEvent 7..10)
        nint vtbl = Marshal.AllocHGlobal(nint.Size * 11);
        var slots = (nint*)vtbl;
        slots[0] = (nint)(delegate* unmanaged[Stdcall]<nint, Guid*, nint*, int>)&CbQueryInterface;
        slots[1] = (nint)(delegate* unmanaged[Stdcall]<nint, uint>)&CbAddRef;
        slots[2] = (nint)(delegate* unmanaged[Stdcall]<nint, uint>)&CbRelease;
        slots[3] = (nint)(delegate* unmanaged[Stdcall]<nint, uint*, int>)&CbGetTypeInfoCount;
        slots[4] = (nint)(delegate* unmanaged[Stdcall]<nint, uint, uint, nint*, int>)&CbGetTypeInfo;
        slots[5] = (nint)(delegate* unmanaged[Stdcall]<nint, Guid*, nint*, uint, uint, int*, int>)&CbGetIDsOfNames;
        slots[6] = (nint)(delegate* unmanaged[Stdcall]<nint, int, Guid*, uint, ushort, nint, nint, nint, uint*, int>)&CbInvoke;
        slots[7] = (nint)(delegate* unmanaged[Stdcall]<nint, int>)&CbUpdateNotify;
        slots[8] = (nint)(delegate* unmanaged[Stdcall]<nint, int*, int>)&CbGetHeartbeatInterval;
        slots[9] = (nint)(delegate* unmanaged[Stdcall]<nint, int, int>)&CbPutHeartbeatInterval;
        slots[10] = (nint)(delegate* unmanaged[Stdcall]<nint, int>)&CbDisconnect;

        nint obj = Marshal.AllocHGlobal(nint.Size);
        *(nint*)obj = vtbl;
        _callbackVtablePtr = vtbl;
        _callbackObjPtr = obj;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbQueryInterface(nint self, Guid* riid, nint* ppv)
    {
        if (ppv == null) return unchecked((int)0x80004003); // E_POINTER
        if (riid != null && (*riid == IID_IUnknown || *riid == IID_IDispatch || *riid == IID_IRTDUpdateEvent))
        {
            *ppv = self;
            return 0; // S_OK
        }
        *ppv = nint.Zero;
        return unchecked((int)0x80004002); // E_NOINTERFACE
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint CbAddRef(nint self) => 1;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static uint CbRelease(nint self) => 1;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbGetTypeInfoCount(nint self, uint* pctinfo)
    {
        if (pctinfo != null) *pctinfo = 0;
        return 0;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbGetTypeInfo(nint self, uint iTInfo, uint lcid, nint* ppTInfo) => unchecked((int)0x80004001);

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbGetIDsOfNames(nint self, Guid* riid, nint* rgszNames, uint cNames, uint lcid, int* rgDispId) => unchecked((int)0x80004001);

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbInvoke(nint self, int dispIdMember, Guid* riid, uint lcid, ushort wFlags, nint pDispParams, nint pVarResult, nint pExcepInfo, uint* puArgErr) => 0;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbUpdateNotify(nint self)
    {
        _rtdUpdatePending = true;
        return 0;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbGetHeartbeatInterval(nint self, int* pl)
    {
        if (pl != null) *pl = _heartbeatIntervalMs;
        return 0;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbPutHeartbeatInterval(nint self, int value)
    {
        _heartbeatIntervalMs = Math.Clamp(value, 1000, 60000);
        return 0;
    }

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(CallConvStdcall) })]
    private static int CbDisconnect(nint self) => 0;

    private void ClipboardLoop()
    {
        while (!_cts.Token.IsCancellationRequested)
        {
            try
            {
                uint seq = Win32Native.GetClipboardSequenceNumber();
                if (seq != _lastClipSeq)
                {
                    _lastClipSeq = seq;
                    string? txt = Win32Native.TryReadClipboardText();
                    if (!string.IsNullOrWhiteSpace(txt) && LooksLikeProfitOperationsTable(txt))
                    {
                        lock (_lock)
                        {
                            _auditClipSeq++;
                            _auditClipText = txt;
                            _auditClipTsMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                        }
                    }
                }
            }
            catch
            {
                // Clipboard temporarily busy
            }
            if (_cts.Token.WaitHandle.WaitOne(650)) break;
        }
    }

    private static bool LooksLikeProfitOperationsTable(string text)
    {
        if (text.Length < 40 || text.Length > 2_000_000) return false;
        string up = text.ToUpperInvariant();
        return up.Contains("ABERTURA") &&
               (up.Contains("FECHAMENTO") || up.Contains("RES. OPER") || up.Contains("MEP") || up.Contains("MEN"));
    }

    private static nint GetVtableMethod(nint comPtr, int slot)
    {
        nint vtable = Marshal.ReadIntPtr(comPtr);
        return Marshal.ReadIntPtr(vtable, slot * nint.Size);
    }

    public static double? ParseBrDouble(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        string s = raw.Trim().Replace("R$", "").Replace("%", "").Trim();
        if (s.Contains(',') && s.Contains('.')) s = s.Replace(".", "").Replace(',', '.');
        else if (s.Contains(',')) s = s.Replace(',', '.');
        return double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out double v) ? v : null;
    }

    public void Dispose()
    {
        _cts.Cancel();
        _rtdThread?.Join(1000);
        _clipThread?.Join(800);
        _cts.Dispose();
    }
}
