using System.Runtime.InteropServices;

namespace DiarioVivo.Engine.Video;

/// <summary>
/// Explicitly selects the laptop/PC's Dedicated GPU (NVIDIA RTX/GTX, AMD Radeon discrete, Intel Arc discrete)
/// via DXGI adapter enumeration, creates a multithreaded D3D11 video device on that adapter, and binds an
/// IMFDXGIDeviceManager so Windows Media Foundation IMFSinkWriter routes H.264 encoding directly to the
/// dedicated GPU hardware silicon (NVENC / AMD AMF / QuickSync) instead of CPU or integrated graphics.
/// Falls back cleanly to the primary hardware GPU on single-GPU systems, never crashing on exotic drivers.
/// </summary>
public sealed unsafe class DedicatedGpuContext : IDisposable
{
    private static readonly Guid IID_IDXGIFactory1 = new("770aae78-f26f-4dba-a829-253c83d1b387");
    private static readonly Guid IID_ID3D10Multithread = new("9b7e4e00-342c-4106-a19f-4f2704f689f0");

    private const uint D3D_DRIVER_TYPE_UNKNOWN = 0;
    private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
    private const uint D3D11_CREATE_DEVICE_VIDEO_SUPPORT = 0x800;
    private const uint D3D11_SDK_VERSION = 7;

    private const uint DXGI_ADAPTER_FLAG_SOFTWARE = 2;
    private const int DXGI_ERROR_NOT_FOUND = unchecked((int)0x887A0002);

    private const uint VENDOR_NVIDIA = 0x10DE;
    private const uint VENDOR_AMD = 0x1002;
    private const uint VENDOR_INTEL = 0x8086;
    private const uint VENDOR_MICROSOFT = 0x1414;

    [StructLayout(LayoutKind.Sequential)]
    private struct LUID
    {
        public uint LowPart;
        public int HighPart;
        public long AsInt64 => ((long)HighPart << 32) | LowPart;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DXGI_ADAPTER_DESC1
    {
        public fixed char Description[128];
        public uint VendorId;
        public uint DeviceId;
        public uint SubSysId;
        public uint Revision;
        public nuint DedicatedVideoMemory;
        public nuint DedicatedSystemMemory;
        public nuint SharedSystemMemory;
        public LUID AdapterLuid;
        public uint Flags;
    }

    [DllImport("dxgi.dll")]
    private static extern int CreateDXGIFactory1(Guid* riid, out nint ppFactory);

    [DllImport("d3d11.dll")]
    private static extern int D3D11CreateDevice(
        nint pAdapter,
        uint driverType,
        nint software,
        uint flags,
        uint* pFeatureLevels,
        uint featureLevels,
        uint sdkVersion,
        out nint ppDevice,
        out uint pFeatureLevel,
        out nint ppImmediateContext);

    [DllImport("mfplat.dll")]
    private static extern int MFCreateDXGIDeviceManager(out uint resetToken, out nint ppDeviceManager);

    private nint _d3dDevice = nint.Zero;
    private nint _d3dContext = nint.Zero;
    private nint _dxgiManager = nint.Zero;
    private uint _resetToken;

    public bool IsReady => _d3dDevice != nint.Zero && _dxgiManager != nint.Zero;
    public nint D3dDevice => _d3dDevice;
    public nint D3dContext => _d3dContext;
    public nint DxgiDeviceManager => _dxgiManager;
    public uint ResetToken => _resetToken;
    public string GpuName { get; private set; } = "";
    public uint VendorId { get; private set; }
    public ulong DedicatedVramMb { get; private set; }
    public long AdapterLuid { get; private set; }
    public bool IsDedicatedGpu { get; private set; }
    public string EncoderKind { get; private set; } = "mf_hw";
    public string EncoderDisplayName { get; private set; } = "Windows Media Foundation H.264";

    public bool TryInitialize()
    {
        DisposeResources();
        nint factory = nint.Zero;
        nint bestAdapter = nint.Zero;
        DXGI_ADAPTER_DESC1 bestDesc = default;
        long bestScore = -1;

        try
        {
            Guid factoryIid = IID_IDXGIFactory1;
            if (CreateDXGIFactory1(&factoryIid, out factory) < 0 || factory == nint.Zero)
            {
                return false;
            }

            // IDXGIFactory1::EnumAdapters1 (vtable slot 12)
            var enumAdapters1 = (delegate* unmanaged[Stdcall]<nint, uint, out nint, int>)GetVtableMethod(factory, 12);

            for (uint i = 0; i < 16; i++)
            {
                int hr = enumAdapters1(factory, i, out nint adapter);
                if (hr == DXGI_ERROR_NOT_FOUND || hr < 0 || adapter == nint.Zero) break;

                // IDXGIAdapter1::GetDesc1 (vtable slot 10)
                var getDesc1 = (delegate* unmanaged[Stdcall]<nint, DXGI_ADAPTER_DESC1*, int>)GetVtableMethod(adapter, 10);
                DXGI_ADAPTER_DESC1 desc = default;
                if (getDesc1(adapter, &desc) < 0)
                {
                    Marshal.Release(adapter);
                    continue;
                }

                // Skip software/WARP adapters (Microsoft Basic Render Driver)
                if ((desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0 || desc.VendorId == VENDOR_MICROSOFT)
                {
                    Marshal.Release(adapter);
                    continue;
                }

                ulong vramMb = ((ulong)desc.DedicatedVideoMemory) / (1024UL * 1024UL);
                long score = ScoreAdapter(desc.VendorId, vramMb);

                if (score > bestScore)
                {
                    if (bestAdapter != nint.Zero) Marshal.Release(bestAdapter);
                    bestAdapter = adapter;
                    bestDesc = desc;
                    bestScore = score;
                }
                else
                {
                    Marshal.Release(adapter);
                }
            }

            if (bestAdapter == nint.Zero)
            {
                return false;
            }

            // Create D3D11 device on the selected GPU with VIDEO_SUPPORT + BGRA_SUPPORT
            int hrDev = D3D11CreateDevice(
                bestAdapter,
                D3D_DRIVER_TYPE_UNKNOWN,
                nint.Zero,
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                null,
                0,
                D3D11_SDK_VERSION,
                out nint dev,
                out _,
                out nint ctx);

            if (hrDev < 0 || dev == nint.Zero || ctx == nint.Zero)
            {
                if (dev != nint.Zero) Marshal.Release(dev);
                if (ctx != nint.Zero) Marshal.Release(ctx);

                // Retry without VIDEO_SUPPORT flag on drivers that expose MFT without explicit video flag
                hrDev = D3D11CreateDevice(
                    bestAdapter,
                    D3D_DRIVER_TYPE_UNKNOWN,
                    nint.Zero,
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                    null,
                    0,
                    D3D11_SDK_VERSION,
                    out dev,
                    out _,
                    out ctx);

                if (hrDev < 0 || dev == nint.Zero || ctx == nint.Zero)
                {
                    if (dev != nint.Zero) Marshal.Release(dev);
                    if (ctx != nint.Zero) Marshal.Release(ctx);
                    return false;
                }
            }

            // Enable D3D11 multithread protection so concurrent encoder streams share the dGPU safely
            EnableMultithreadProtection(dev);
            EnableMultithreadProtection(ctx);

            // Create IMFDXGIDeviceManager and bind it to our Dedicated GPU D3D11 device
            if (MFCreateDXGIDeviceManager(out uint token, out nint mgr) < 0 || mgr == nint.Zero)
            {
                Marshal.Release(ctx);
                Marshal.Release(dev);
                return false;
            }

            // IMFDXGIDeviceManager::ResetDevice (vtable slot 7)
            var resetDevice = (delegate* unmanaged[Stdcall]<nint, nint, uint, int>)GetVtableMethod(mgr, 7);
            if (resetDevice(mgr, dev, token) < 0)
            {
                Marshal.Release(mgr);
                Marshal.Release(ctx);
                Marshal.Release(dev);
                return false;
            }

            _d3dDevice = dev;
            _d3dContext = ctx;
            _dxgiManager = mgr;
            _resetToken = token;

            VendorId = bestDesc.VendorId;
            DedicatedVramMb = ((ulong)bestDesc.DedicatedVideoMemory) / (1024UL * 1024UL);
            AdapterLuid = bestDesc.AdapterLuid.AsInt64;
            GpuName = new string(bestDesc.Description).TrimEnd('\0').Trim();
            IsDedicatedGpu = IsDiscreteAdapter(VendorId, DedicatedVramMb, GpuName);

            EncoderKind = VendorId switch
            {
                VENDOR_NVIDIA => "nvenc",
                VENDOR_AMD => "amf",
                VENDOR_INTEL => "qsv",
                _ => "mf_hw",
            };

            string shortGpu = string.IsNullOrWhiteSpace(GpuName) ? "GPU Hardware" : GpuName;
            string encTag = EncoderKind switch
            {
                "nvenc" => "NVENC",
                "amf" => "AMD AMF",
                "qsv" => "QuickSync",
                _ => "GPU Win",
            };
            EncoderDisplayName = IsDedicatedGpu
                ? $"{shortGpu} (GPU Dedicada · {encTag})"
                : $"{shortGpu} ({encTag})";

            return true;
        }
        catch
        {
            DisposeResources();
            return false;
        }
        finally
        {
            if (bestAdapter != nint.Zero) Marshal.Release(bestAdapter);
            if (factory != nint.Zero) Marshal.Release(factory);
        }
    }

    private static long ScoreAdapter(uint vendorId, ulong vramMb)
    {
        // Strongly prioritize Dedicated GPUs (NVIDIA RTX/GTX, AMD Radeon discrete, Intel Arc discrete)
        // so hybrid Optimus / Switchable laptops ALWAYS offload video encoding to the dedicated GPU!
        bool isDiscrete = vendorId switch
        {
            VENDOR_NVIDIA => true, // NVIDIA GPUs on Windows laptops/desktops are discrete dGPUs with NVENC
            VENDOR_AMD => vramMb >= 1024UL,
            VENDOR_INTEL => vramMb >= 2048UL,
            _ => vramMb >= 1024UL,
        };

        long score = (long)Math.Min(vramMb, 65_536UL);
        if (isDiscrete) score += 1_000_000L;
        if (vendorId == VENDOR_NVIDIA) score += 500_000L; // NVENC dedicated encoder silicon
        else if (vendorId == VENDOR_AMD && isDiscrete) score += 350_000L; // AMD AMF discrete silicon
        else if (vendorId == VENDOR_INTEL && isDiscrete) score += 250_000L; // Intel Arc discrete
        return score;
    }

    private static bool IsDiscreteAdapter(uint vendorId, ulong vramMb, string name)
    {
        if (vendorId == VENDOR_NVIDIA) return true;
        if (vendorId == VENDOR_AMD)
        {
            if (vramMb >= 1024UL) return true;
            if (name.Contains("RX ", StringComparison.OrdinalIgnoreCase) ||
                name.Contains("RTX", StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            return false;
        }
        if (vendorId == VENDOR_INTEL)
        {
            return vramMb >= 2048UL || name.Contains("Arc", StringComparison.OrdinalIgnoreCase);
        }
        return vramMb >= 1024UL;
    }

    private static void EnableMultithreadProtection(nint d3dObject)
    {
        if (d3dObject == nint.Zero) return;
        try
        {
            Guid iid = IID_ID3D10Multithread;
            var qi = (delegate* unmanaged[Stdcall]<nint, Guid*, out nint, int>)GetVtableMethod(d3dObject, 0);
            if (qi(d3dObject, &iid, out nint mt) >= 0 && mt != nint.Zero)
            {
                try
                {
                    // ID3D10Multithread::SetMultithreadProtected (vtable slot 5)
                    var setMt = (delegate* unmanaged[Stdcall]<nint, int, int>)GetVtableMethod(mt, 5);
                    setMt(mt, 1);
                }
                finally
                {
                    Marshal.Release(mt);
                }
            }
        }
        catch
        {
            // Non-fatal
        }
    }

    private static nint GetVtableMethod(nint comPtr, int slot)
    {
        nint vtable = Marshal.ReadIntPtr(comPtr);
        return Marshal.ReadIntPtr(vtable, slot * nint.Size);
    }

    private void DisposeResources()
    {
        if (_dxgiManager != nint.Zero) { Marshal.Release(_dxgiManager); _dxgiManager = nint.Zero; }
        if (_d3dContext != nint.Zero) { Marshal.Release(_d3dContext); _d3dContext = nint.Zero; }
        if (_d3dDevice != nint.Zero) { Marshal.Release(_d3dDevice); _d3dDevice = nint.Zero; }
        _resetToken = 0;
    }

    public void Dispose()
    {
        DisposeResources();
    }
}
