using System.Runtime.InteropServices;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;

namespace DiarioVivo.Engine.Video;

public enum DxgiCaptureResult
{
    NewFrame = 0,
    Unchanged = 1,
    Failed = 2,
}

/// <summary>
/// Zero-lag Windows DXGI Desktop Duplication (IDXGIOutputDuplication) screen capturer (v2.0.6):
/// - GPU-accelerated D3D11 VideoProcessor BGRA->NV12 conversion & hardware scaling in VRAM.
/// - Double-buffered async NV12 staging textures (_nv12Staging[2]) so CPU readback NEVER stalls
///   the GPU pipeline (write slot N asynchronously, read already-completed slot N-1).
/// - Shared VRAM desktop texture (_bgraGpuTex) allows BoletaWatcher to read tiny ROI sub-rects
///   (~300 KB via ID3D11DeviceContext::CopySubresourceRegion) with ZERO GDI GetDC(0)/BitBlt calls,
///   eliminating DWM desktop locks and Windows mouse cursor lag completely!
/// </summary>
public sealed unsafe class DxgiScreenCapturer : IDisposable
{
    private static readonly Guid IID_IDXGIFactory1 = new("770aae78-f26f-4dba-a829-253c83d1b387");
    private static readonly Guid IID_IDXGIOutput1 = new("00cddea8-939b-4b83-a340-a685226666cc");
    private static readonly Guid IID_ID3D11Texture2D = new("6f15aaf2-d208-4e89-9ab4-489535d34f9c");
    private static readonly Guid IID_ID3D11VideoDevice = new("10ec4d5b-975a-4689-b9e4-d0aac30fe333");
    private static readonly Guid IID_ID3D11VideoContext = new("61f21c45-3c0e-4a74-9cea-67100d9ad5e4");

    private const uint D3D_DRIVER_TYPE_UNKNOWN = 0;
    private const uint D3D11_CREATE_DEVICE_BGRA_SUPPORT = 0x20;
    private const uint D3D11_CREATE_DEVICE_VIDEO_SUPPORT = 0x800;
    private const uint D3D11_SDK_VERSION = 7;

    private const uint DXGI_FORMAT_B8G8R8A8_UNORM = 87;
    private const uint DXGI_FORMAT_B8G8R8X8_UNORM = 88;
    private const uint DXGI_FORMAT_NV12 = 103;

    private const uint D3D11_USAGE_DEFAULT = 0;
    private const uint D3D11_USAGE_STAGING = 3;
    private const uint D3D11_BIND_RENDER_TARGET = 0x20;
    private const uint D3D11_CPU_ACCESS_READ = 0x20000;
    private const uint D3D11_MAP_READ = 1;

    private const uint D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE = 0;
    private const uint D3D11_VIDEO_USAGE_PLAYBACK_NORMAL = 0;
    private const uint D3D11_VPIV_DIMENSION_TEXTURE2D = 1;
    private const uint D3D11_VPOV_DIMENSION_TEXTURE2D = 1;

    private const int DXGI_ERROR_WAIT_TIMEOUT = unchecked((int)0x887A0027);
    private const int DXGI_ERROR_ACCESS_LOST = unchecked((int)0x887A0026);
    private const int DXGI_ERROR_NOT_FOUND = unchecked((int)0x887A0002);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct DXGI_OUTPUT_DESC
    {
        public fixed char DeviceName[32];
        public Win32Native.RECT DesktopCoordinates;
        public int AttachedToDesktop;
        public int Rotation;
        public nint Monitor;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DXGI_OUTDUPL_FRAME_INFO
    {
        public long LastPresentTime;
        public long LastMouseUpdateTime;
        public uint AccumulatedFrames;
        public int RectsCoalesced;
        public int ProtectedContentMaskedOut;
        public int PointerX;
        public int PointerY;
        public int PointerVisible;
        public uint TotalMetadataBufferSize;
        public uint PointerShapeBufferSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DXGI_SAMPLE_DESC
    {
        public uint Count;
        public uint Quality;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct DXGI_RATIONAL
    {
        public uint Numerator;
        public uint Denominator;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_TEXTURE2D_DESC
    {
        public uint Width;
        public uint Height;
        public uint MipLevels;
        public uint ArraySize;
        public uint Format;
        public DXGI_SAMPLE_DESC SampleDesc;
        public uint Usage;
        public uint BindFlags;
        public uint CPUAccessFlags;
        public uint MiscFlags;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_MAPPED_SUBRESOURCE
    {
        public nint pData;
        public uint RowPitch;
        public uint DepthPitch;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_BOX
    {
        public uint left;
        public uint top;
        public uint front;
        public uint right;
        public uint bottom;
        public uint back;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_VIDEO_PROCESSOR_CONTENT_DESC
    {
        public uint InputFrameFormat;
        public DXGI_RATIONAL InputFrameRate;
        public uint InputWidth;
        public uint InputHeight;
        public DXGI_RATIONAL OutputFrameRate;
        public uint OutputWidth;
        public uint OutputHeight;
        public uint Usage;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC
    {
        public uint FourCC;
        public uint ViewDimension;
        public uint MipSlice;
        public uint ArraySlice;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC
    {
        public uint ViewDimension;
        public uint MipSlice;
        public uint FirstArraySlice;
        public uint ArraySize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct D3D11_VIDEO_PROCESSOR_STREAM
    {
        public int Enable;
        public uint OutputIndex;
        public uint InputFrameOrField;
        public uint PastFrames;
        public uint FutureFrames;
        public nint ppPastSurfaces;
        public nint pInputSurface;
        public nint ppFutureSurfaces;
        public nint ppPastSurfacesRight;
        public nint pInputSurfaceRight;
        public nint ppFutureSurfacesRight;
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

    private readonly object _dxgiLock = new();
    private readonly MonitorDto _monitor;
    private readonly ReusableGdiCapture _gdiFallback = new();

    private nint _d3dDevice = nint.Zero;
    private nint _d3dContext = nint.Zero;
    private nint _duplication = nint.Zero;

    // Shared VRAM copy of the latest desktop frame (serves BOTH NV12 video & Zero-GDI Boleta ROI crops)
    private nint _bgraGpuTex = nint.Zero;
    private int _bgraGpuW;
    private int _bgraGpuH;
    private uint _bgraGpuFmt;
    private ulong _desktopFrameSeq;
    private ulong _lastNv12Seq;

    // Tiny BGRA staging texture exclusively for Zero-GDI Boleta ROI sub-rect readback (~200-400 KB)
    private nint _roiStagingTex = nint.Zero;
    private int _roiStagingW;
    private int _roiStagingH;
    private uint _roiStagingFmt;

    // GPU Hardware VideoProcessor BGRA -> NV12 pipeline with Double-Buffered Async Staging
    private nint _videoDevice = nint.Zero;
    private nint _videoContext = nint.Zero;
    private nint _vpEnum = nint.Zero;
    private nint _vp = nint.Zero;
    private nint _nv12GpuTex = nint.Zero;
    private nint _nv12StagingTex0 = nint.Zero;
    private nint _nv12StagingTex1 = nint.Zero;
    private int _nv12WriteIdx;
    private bool _nv12DoubleBufPrimed;
    private nint _vpInputView = nint.Zero;
    private nint _vpOutputView = nint.Zero;
    private int _vpSrcW, _vpSrcH, _vpDstW, _vpDstH;
    private uint _vpSrcFmt;
    private bool _gpuVpDisabled;

    // CPU fallback staging texture (only allocated if GPU VideoProcessor is unsupported)
    private nint _stagingTex = nint.Zero;
    private int _stagingW;
    private int _stagingH;

    private bool _dxgiReady;
    private bool _hasCapturedOnce;
    private long _nextDxgiRetryMs;
    private ulong _lastGdiSig;

    // Cached bilinear lookup tables for CPU fallback path
    private int _lutSrcW, _lutDstW, _lutSrcH, _lutDstH;
    private int[] _lutX0 = Array.Empty<int>();
    private int[] _lutX1 = Array.Empty<int>();
    private int[] _lutWx = Array.Empty<int>();
    private int[] _lutY0 = Array.Empty<int>();
    private int[] _lutY1 = Array.Empty<int>();
    private int[] _lutWy = Array.Empty<int>();

    public MonitorDto Monitor => _monitor;
    public bool IsUsingDxgi => _dxgiReady;
    public bool IsUsingGpuColorConvert => _dxgiReady && !_gpuVpDisabled && _vp != nint.Zero;

    public DxgiScreenCapturer(MonitorDto monitor)
    {
        _monitor = monitor;
        lock (_dxgiLock)
        {
            TryInitializeDxgi();
        }
    }

    /// <summary>
    /// Zero-GDI Boleta ROI crop reader: pulls ONLY the requested sub-rect (e.g. 320x260 px)
    /// directly from the shared DXGI desktop texture in VRAM via CopySubresourceRegion.
    /// Zero GetDC(0), zero BitBlt, zero Windows DWM cursor locks!
    /// Returns true when DXGI served the request (even if changed == false -> 0 GPU/CPU work).
    /// Returns false if DXGI is unavailable or rect is outside this monitor (caller falls back to GDI).
    /// </summary>
    public bool TryCopyScreenRectBgraZeroGdi(
        int screenLeft,
        int screenTop,
        int width,
        int height,
        byte[] dstBgra,
        ref ulong lastSeq,
        out bool changed)
    {
        changed = false;
        if (width <= 0 || height <= 0 || dstBgra.Length < width * height * 4) return false;

        int relX = screenLeft - _monitor.left;
        int relY = screenTop - _monitor.top;
        if (relX < 0 || relY < 0 || relX + width > _monitor.width || relY + height > _monitor.height)
        {
            return false;
        }

        lock (_dxgiLock)
        {
            if (!_dxgiReady && Environment.TickCount64 >= _nextDxgiRetryMs)
            {
                TryInitializeDxgi();
            }
            if (!_dxgiReady || _duplication == nint.Zero)
            {
                return false;
            }

            var pollRes = PollDesktopToBgraGpuLocked(timeoutMs: 0u);
            if (pollRes == DxgiCaptureResult.Failed && _bgraGpuTex == nint.Zero)
            {
                return false;
            }
            if (_bgraGpuTex == nint.Zero || _desktopFrameSeq == 0)
            {
                // Desktop hasn't repainted once since DXGI attached; caller can seed 1 frame via GDI
                return false;
            }

            // Only direct 32-bit BGRA/BGRX desktop surfaces can be read directly as BGRA bytes
            if (_bgraGpuFmt != DXGI_FORMAT_B8G8R8A8_UNORM && _bgraGpuFmt != DXGI_FORMAT_B8G8R8X8_UNORM)
            {
                return false;
            }

            if (relX + width > _bgraGpuW || relY + height > _bgraGpuH)
            {
                return false;
            }

            // Nothing on desktop changed since caller's last read: 0 GPU copy, 0 RAM copy!
            if (lastSeq == _desktopFrameSeq && lastSeq != 0)
            {
                changed = false;
                return true;
            }

            if (!EnsureRoiStagingTextureLocked(width, height, _bgraGpuFmt))
            {
                return false;
            }

            var srcBox = new D3D11_BOX
            {
                left = (uint)relX,
                top = (uint)relY,
                front = 0,
                right = (uint)(relX + width),
                bottom = (uint)(relY + height),
                back = 1,
            };

            // ID3D11DeviceContext::CopySubresourceRegion (vtable slot 46)
            var copySub = (delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, uint, nint, uint, D3D11_BOX*, void>)GetVtableMethod(_d3dContext, 46);
            copySub(_d3dContext, _roiStagingTex, 0, 0, 0, 0, _bgraGpuTex, 0, &srcBox);

            // ID3D11DeviceContext::Map (slot 14) & Unmap (slot 15)
            var map = (delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, D3D11_MAPPED_SUBRESOURCE*, int>)GetVtableMethod(_d3dContext, 14);
            var unmap = (delegate* unmanaged[Stdcall]<nint, nint, uint, void>)GetVtableMethod(_d3dContext, 15);

            D3D11_MAPPED_SUBRESOURCE mapped = default;
            if (map(_d3dContext, _roiStagingTex, 0, D3D11_MAP_READ, 0, &mapped) < 0 || mapped.pData == nint.Zero)
            {
                return false;
            }

            try
            {
                int rowBytes = width * 4;
                int pitch = (int)mapped.RowPitch;
                if (pitch < rowBytes) return false;

                byte* srcBase = (byte*)mapped.pData;
                fixed (byte* dstBase = dstBgra)
                {
                    if (pitch == rowBytes)
                    {
                        Buffer.MemoryCopy(srcBase, dstBase, dstBgra.Length, (long)rowBytes * height);
                    }
                    else
                    {
                        for (int y = 0; y < height; y++)
                        {
                            Buffer.MemoryCopy(srcBase + (long)y * pitch, dstBase + (long)y * rowBytes, rowBytes, rowBytes);
                        }
                    }
                }
                lastSeq = _desktopFrameSeq;
                changed = true;
                return true;
            }
            finally
            {
                unmap(_d3dContext, _roiStagingTex, 0);
            }
        }
    }

    public DxgiCaptureResult CaptureToNv12(int dstW, int dstH, byte[] nv12Out, out bool usedDxgi)
    {
        int expectedLen = dstW * dstH * 3 / 2;
        if (nv12Out.Length < expectedLen || dstW <= 0 || dstH <= 0)
        {
            usedDxgi = false;
            return DxgiCaptureResult.Failed;
        }

        lock (_dxgiLock)
        {
            if (!_dxgiReady && Environment.TickCount64 >= _nextDxgiRetryMs)
            {
                TryInitializeDxgi();
            }

            if (_dxgiReady && _duplication != nint.Zero)
            {
                var res = TryCaptureDxgiToNv12Locked(dstW, dstH, nv12Out);
                if (res == DxgiCaptureResult.NewFrame)
                {
                    _hasCapturedOnce = true;
                    usedDxgi = true;
                    return DxgiCaptureResult.NewFrame;
                }
                if (res == DxgiCaptureResult.Unchanged)
                {
                    if (_hasCapturedOnce)
                    {
                        usedDxgi = true;
                        return DxgiCaptureResult.Unchanged;
                    }
                    // Monitor has been completely static since DXGI attached: seed 1 initial frame via GDI
                    // so the video NEVER starts black, then let DXGI handle every subsequent repaint!
                    if (TryCaptureGdiOnce(dstW, dstH, nv12Out, forceEvenIfSame: true))
                    {
                        _hasCapturedOnce = true;
                        usedDxgi = true;
                        return DxgiCaptureResult.NewFrame;
                    }
                    usedDxgi = true;
                    return DxgiCaptureResult.Unchanged;
                }
            }

            // Transparent GDI fallback ONLY if DXGI Desktop Duplication is unavailable on this monitor
            usedDxgi = false;
            if (TryCaptureGdiOnce(dstW, dstH, nv12Out, forceEvenIfSame: !_hasCapturedOnce))
            {
                _hasCapturedOnce = true;
                return DxgiCaptureResult.NewFrame;
            }
            return _hasCapturedOnce ? DxgiCaptureResult.Unchanged : DxgiCaptureResult.Failed;
        }
    }

    /// <summary>
    /// Polls IDXGIOutputDuplication once and copies any new desktop frame into _bgraGpuTex in VRAM,
    /// releasing the DXGI frame immediately (<0.05 ms) so DWM and mouse cursor are never stalled.
    /// </summary>
    private DxgiCaptureResult PollDesktopToBgraGpuLocked(uint timeoutMs)
    {
        // IDXGIOutputDuplication::AcquireNextFrame (vtable slot 8), ReleaseFrame (slot 14)
        var acquire = (delegate* unmanaged[Stdcall]<nint, uint, DXGI_OUTDUPL_FRAME_INFO*, out nint, int>)GetVtableMethod(_duplication, 8);
        var releaseFrame = (delegate* unmanaged[Stdcall]<nint, int>)GetVtableMethod(_duplication, 14);

        DXGI_OUTDUPL_FRAME_INFO frameInfo = default;
        int hr = acquire(_duplication, timeoutMs, &frameInfo, out nint desktopRes);

        if (hr == DXGI_ERROR_WAIT_TIMEOUT)
        {
            return DxgiCaptureResult.Unchanged;
        }

        if (hr == DXGI_ERROR_ACCESS_LOST || hr < 0 || desktopRes == nint.Zero)
        {
            if (desktopRes != nint.Zero) Marshal.Release(desktopRes);
            ReleaseDxgiLocked();
            _nextDxgiRetryMs = Environment.TickCount64 + 1500;
            return DxgiCaptureResult.Failed;
        }

        nint desktopTex = nint.Zero;
        bool frameReleased = false;
        try
        {
            // Skip cursor-only updates when we already have a captured VRAM frame and desktop pixels did not change!
            if (_bgraGpuTex != nint.Zero && frameInfo.AccumulatedFrames == 0 && frameInfo.LastPresentTime == 0)
            {
                releaseFrame(_duplication);
                frameReleased = true;
                return DxgiCaptureResult.Unchanged;
            }

            // QueryInterface for ID3D11Texture2D
            Guid texIid = IID_ID3D11Texture2D;
            var qi = (delegate* unmanaged[Stdcall]<nint, Guid*, out nint, int>)GetVtableMethod(desktopRes, 0);
            if (qi(desktopRes, &texIid, out desktopTex) < 0 || desktopTex == nint.Zero)
            {
                return DxgiCaptureResult.Failed;
            }

            // ID3D11Texture2D::GetDesc (vtable slot 10)
            var getDesc = (delegate* unmanaged[Stdcall]<nint, D3D11_TEXTURE2D_DESC*, void>)GetVtableMethod(desktopTex, 10);
            D3D11_TEXTURE2D_DESC srcDesc = default;
            getDesc(desktopTex, &srcDesc);
            int srcW = (int)srcDesc.Width;
            int srcH = (int)srcDesc.Height;
            if (srcW <= 0 || srcH <= 0) return DxgiCaptureResult.Failed;

            uint fmt = srcDesc.Format != 0 ? srcDesc.Format : DXGI_FORMAT_B8G8R8A8_UNORM;
            if (!EnsureBgraGpuTexLocked(srcW, srcH, fmt))
            {
                return DxgiCaptureResult.Failed;
            }

            // VRAM-to-VRAM copy (<0.05 ms), then release DXGI frame IMMEDIATELY so DWM is never held!
            var copyResource = (delegate* unmanaged[Stdcall]<nint, nint, nint, void>)GetVtableMethod(_d3dContext, 47);
            copyResource(_d3dContext, _bgraGpuTex, desktopTex);
            releaseFrame(_duplication);
            frameReleased = true;

            _desktopFrameSeq++;
            return DxgiCaptureResult.NewFrame;
        }
        finally
        {
            if (desktopTex != nint.Zero) Marshal.Release(desktopTex);
            Marshal.Release(desktopRes);
            if (!frameReleased && _duplication != nint.Zero)
            {
                try { releaseFrame(_duplication); } catch { /* ignore */ }
            }
        }
    }

    private DxgiCaptureResult TryCaptureDxgiToNv12Locked(int dstW, int dstH, byte[] nv12Out)
    {
        var pollRes = PollDesktopToBgraGpuLocked(timeoutMs: _hasCapturedOnce ? 0u : 25u);
        if (pollRes == DxgiCaptureResult.Failed && _bgraGpuTex == nint.Zero)
        {
            return DxgiCaptureResult.Failed;
        }
        if (_bgraGpuTex == nint.Zero || _desktopFrameSeq == 0)
        {
            return DxgiCaptureResult.Unchanged;
        }
        if (_hasCapturedOnce && _lastNv12Seq == _desktopFrameSeq)
        {
            return DxgiCaptureResult.Unchanged;
        }

        int srcW = _bgraGpuW;
        int srcH = _bgraGpuH;
        uint srcFmt = _bgraGpuFmt;
        var copyResource = (delegate* unmanaged[Stdcall]<nint, nint, nint, void>)GetVtableMethod(_d3dContext, 47);

        // FAST PATH: Hardware GPU VideoProcessor BGRA -> NV12 + Double-Buffered Async Staging (0% CPU pixel loops, 0 GPU wait stalls!)
        if (!_gpuVpDisabled && _videoDevice != nint.Zero && _videoContext != nint.Zero &&
            EnsureGpuNv12PipelineLocked(srcW, srcH, dstW, dstH, srcFmt))
        {
            var stream = new D3D11_VIDEO_PROCESSOR_STREAM
            {
                Enable = 1,
                OutputIndex = 0,
                InputFrameOrField = 0,
                PastFrames = 0,
                FutureFrames = 0,
                pInputSurface = _vpInputView,
            };

            // ID3D11VideoContext::VideoProcessorBlt (vtable slot 53)
            var vpBlt = (delegate* unmanaged[Stdcall]<nint, nint, nint, uint, uint, D3D11_VIDEO_PROCESSOR_STREAM*, int>)GetVtableMethod(_videoContext, 53);
            int hrBlt = vpBlt(_videoContext, _vp, _vpOutputView, 0, 1, &stream);
            if (hrBlt >= 0)
            {
                nint writeTex = _nv12WriteIdx == 0 ? _nv12StagingTex0 : _nv12StagingTex1;
                copyResource(_d3dContext, writeTex, _nv12GpuTex);

                nint readTex;
                if (!_nv12DoubleBufPrimed)
                {
                    // First frame: read slot 0 immediately so we never start with an empty frame
                    readTex = writeTex;
                    _nv12DoubleBufPrimed = true;
                    _nv12WriteIdx = 1 - _nv12WriteIdx;
                }
                else
                {
                    // Steady-state: read the ALREADY-FINISHED previous staging texture (0 ms GPU pipeline stall!)
                    int readIdx = 1 - _nv12WriteIdx;
                    readTex = readIdx == 0 ? _nv12StagingTex0 : _nv12StagingTex1;
                    _nv12WriteIdx = readIdx;
                }

                if (ReadNv12StagingToBuffer(readTex, dstW, dstH, nv12Out))
                {
                    _lastNv12Seq = _desktopFrameSeq;
                    return DxgiCaptureResult.NewFrame;
                }
            }

            // Driver rejected VideoProcessorBlt: cleanly disable GPU VP and use CPU staging on next frame
            ReleaseGpuVpResourcesLocked();
            _gpuVpDisabled = true;
            return DxgiCaptureResult.Failed;
        }

        // FALLBACK PATH: BGRA Staging + CPU BT.709 NV12 converter
        if (!EnsureStagingTextureLocked(srcW, srcH, srcFmt))
        {
            return DxgiCaptureResult.Failed;
        }

        copyResource(_d3dContext, _stagingTex, _bgraGpuTex);

        var map = (delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, D3D11_MAPPED_SUBRESOURCE*, int>)GetVtableMethod(_d3dContext, 14);
        var unmap = (delegate* unmanaged[Stdcall]<nint, nint, uint, void>)GetVtableMethod(_d3dContext, 15);

        D3D11_MAPPED_SUBRESOURCE mapped = default;
        if (map(_d3dContext, _stagingTex, 0, D3D11_MAP_READ, 0, &mapped) < 0 || mapped.pData == nint.Zero)
        {
            return DxgiCaptureResult.Failed;
        }

        try
        {
            ConvertBgraToNv12((byte*)mapped.pData, (int)mapped.RowPitch, srcW, srcH, dstW, dstH, nv12Out);
            _lastNv12Seq = _desktopFrameSeq;
            return DxgiCaptureResult.NewFrame;
        }
        finally
        {
            unmap(_d3dContext, _stagingTex, 0);
        }
    }

    private bool ReadNv12StagingToBuffer(nint stagingTex, int dstW, int dstH, byte[] nv12Out)
    {
        var map = (delegate* unmanaged[Stdcall]<nint, nint, uint, uint, uint, D3D11_MAPPED_SUBRESOURCE*, int>)GetVtableMethod(_d3dContext, 14);
        var unmap = (delegate* unmanaged[Stdcall]<nint, nint, uint, void>)GetVtableMethod(_d3dContext, 15);

        D3D11_MAPPED_SUBRESOURCE mapped = default;
        if (map(_d3dContext, stagingTex, 0, D3D11_MAP_READ, 0, &mapped) < 0 || mapped.pData == nint.Zero)
        {
            return false;
        }

        try
        {
            int pitch = (int)mapped.RowPitch;
            if (pitch < dstW) return false;

            byte* srcBase = (byte*)mapped.pData;
            int yPlaneBytes = dstW * dstH;
            int uvRows = dstH >> 1;

            fixed (byte* dstBase = nv12Out)
            {
                if (pitch == dstW)
                {
                    long totalBytes = (long)dstW * dstH * 3 / 2;
                    Buffer.MemoryCopy(srcBase, dstBase, nv12Out.Length, totalBytes);
                }
                else
                {
                    for (int y = 0; y < dstH; y++)
                    {
                        Buffer.MemoryCopy(srcBase + (long)y * pitch, dstBase + (long)y * dstW, dstW, dstW);
                    }
                    byte* srcUv = srcBase + (long)dstH * pitch;
                    byte* dstUv = dstBase + yPlaneBytes;
                    for (int y = 0; y < uvRows; y++)
                    {
                        Buffer.MemoryCopy(srcUv + (long)y * pitch, dstUv + (long)y * dstW, dstW, dstW);
                    }
                }
            }
            return true;
        }
        finally
        {
            unmap(_d3dContext, stagingTex, 0);
        }
    }

    private bool EnsureBgraGpuTexLocked(int srcW, int srcH, uint fmt)
    {
        if (_bgraGpuTex != nint.Zero && _bgraGpuW == srcW && _bgraGpuH == srcH && _bgraGpuFmt == fmt)
        {
            return true;
        }

        // VideoProcessorInputView references _bgraGpuTex, so release VP resources before recreating it
        ReleaseGpuVpResourcesLocked();
        if (_bgraGpuTex != nint.Zero)
        {
            Marshal.Release(_bgraGpuTex);
            _bgraGpuTex = nint.Zero;
        }

        var createTex = (delegate* unmanaged[Stdcall]<nint, D3D11_TEXTURE2D_DESC*, nint, out nint, int>)GetVtableMethod(_d3dDevice, 5);
        var bgraDesc = new D3D11_TEXTURE2D_DESC
        {
            Width = (uint)srcW,
            Height = (uint)srcH,
            MipLevels = 1,
            ArraySize = 1,
            Format = fmt,
            SampleDesc = new DXGI_SAMPLE_DESC { Count = 1, Quality = 0 },
            Usage = D3D11_USAGE_DEFAULT,
            BindFlags = D3D11_BIND_RENDER_TARGET,
            CPUAccessFlags = 0,
            MiscFlags = 0,
        };
        if (createTex(_d3dDevice, &bgraDesc, nint.Zero, out _bgraGpuTex) < 0 || _bgraGpuTex == nint.Zero)
        {
            _bgraGpuW = 0;
            _bgraGpuH = 0;
            _bgraGpuFmt = 0;
            return false;
        }

        _bgraGpuW = srcW;
        _bgraGpuH = srcH;
        _bgraGpuFmt = fmt;
        return true;
    }

    private bool EnsureRoiStagingTextureLocked(int width, int height, uint fmt)
    {
        if (_roiStagingTex != nint.Zero && _roiStagingW == width && _roiStagingH == height && _roiStagingFmt == fmt)
        {
            return true;
        }
        if (_roiStagingTex != nint.Zero)
        {
            Marshal.Release(_roiStagingTex);
            _roiStagingTex = nint.Zero;
        }

        var desc = new D3D11_TEXTURE2D_DESC
        {
            Width = (uint)width,
            Height = (uint)height,
            MipLevels = 1,
            ArraySize = 1,
            Format = fmt,
            SampleDesc = new DXGI_SAMPLE_DESC { Count = 1, Quality = 0 },
            Usage = D3D11_USAGE_STAGING,
            BindFlags = 0,
            CPUAccessFlags = D3D11_CPU_ACCESS_READ,
            MiscFlags = 0,
        };
        var createTex = (delegate* unmanaged[Stdcall]<nint, D3D11_TEXTURE2D_DESC*, nint, out nint, int>)GetVtableMethod(_d3dDevice, 5);
        if (createTex(_d3dDevice, &desc, nint.Zero, out nint tex) < 0 || tex == nint.Zero)
        {
            return false;
        }
        _roiStagingTex = tex;
        _roiStagingW = width;
        _roiStagingH = height;
        _roiStagingFmt = fmt;
        return true;
    }

    private bool EnsureGpuNv12PipelineLocked(int srcW, int srcH, int dstW, int dstH, uint srcFormat)
    {
        uint fmt = srcFormat != 0 ? srcFormat : DXGI_FORMAT_B8G8R8A8_UNORM;
        if (_vp != nint.Zero &&
            _vpSrcW == srcW && _vpSrcH == srcH &&
            _vpDstW == dstW && _vpDstH == dstH &&
            _vpSrcFmt == fmt)
        {
            return true;
        }

        ReleaseGpuVpResourcesLocked();

        try
        {
            if (_bgraGpuTex == nint.Zero) return false;

            var createTex = (delegate* unmanaged[Stdcall]<nint, D3D11_TEXTURE2D_DESC*, nint, out nint, int>)GetVtableMethod(_d3dDevice, 5);

            // 1. Default GPU NV12 output texture
            var nv12GpuDesc = new D3D11_TEXTURE2D_DESC
            {
                Width = (uint)dstW,
                Height = (uint)dstH,
                MipLevels = 1,
                ArraySize = 1,
                Format = DXGI_FORMAT_NV12,
                SampleDesc = new DXGI_SAMPLE_DESC { Count = 1, Quality = 0 },
                Usage = D3D11_USAGE_DEFAULT,
                BindFlags = D3D11_BIND_RENDER_TARGET,
                CPUAccessFlags = 0,
                MiscFlags = 0,
            };
            if (createTex(_d3dDevice, &nv12GpuDesc, nint.Zero, out _nv12GpuTex) < 0 || _nv12GpuTex == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }

            // 2. Double-buffered staging NV12 readback textures (0 ms async GPU-to-RAM readback!)
            var nv12StageDesc = new D3D11_TEXTURE2D_DESC
            {
                Width = (uint)dstW,
                Height = (uint)dstH,
                MipLevels = 1,
                ArraySize = 1,
                Format = DXGI_FORMAT_NV12,
                SampleDesc = new DXGI_SAMPLE_DESC { Count = 1, Quality = 0 },
                Usage = D3D11_USAGE_STAGING,
                BindFlags = 0,
                CPUAccessFlags = D3D11_CPU_ACCESS_READ,
                MiscFlags = 0,
            };
            if (createTex(_d3dDevice, &nv12StageDesc, nint.Zero, out _nv12StagingTex0) < 0 || _nv12StagingTex0 == nint.Zero ||
                createTex(_d3dDevice, &nv12StageDesc, nint.Zero, out _nv12StagingTex1) < 0 || _nv12StagingTex1 == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }
            _nv12WriteIdx = 0;
            _nv12DoubleBufPrimed = false;

            // 3. ID3D11VideoDevice::CreateVideoProcessorEnumerator (vtable slot 10)
            var contentDesc = new D3D11_VIDEO_PROCESSOR_CONTENT_DESC
            {
                InputFrameFormat = D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                InputFrameRate = new DXGI_RATIONAL { Numerator = 30, Denominator = 1 },
                InputWidth = (uint)srcW,
                InputHeight = (uint)srcH,
                OutputFrameRate = new DXGI_RATIONAL { Numerator = 30, Denominator = 1 },
                OutputWidth = (uint)dstW,
                OutputHeight = (uint)dstH,
                Usage = D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
            };
            var createVpEnum = (delegate* unmanaged[Stdcall]<nint, D3D11_VIDEO_PROCESSOR_CONTENT_DESC*, out nint, int>)GetVtableMethod(_videoDevice, 10);
            if (createVpEnum(_videoDevice, &contentDesc, out _vpEnum) < 0 || _vpEnum == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }

            // 4. ID3D11VideoDevice::CreateVideoProcessor (vtable slot 4)
            var createVp = (delegate* unmanaged[Stdcall]<nint, nint, uint, out nint, int>)GetVtableMethod(_videoDevice, 4);
            if (createVp(_videoDevice, _vpEnum, 0, out _vp) < 0 || _vp == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }

            // 5. ID3D11VideoDevice::CreateVideoProcessorInputView (vtable slot 8)
            var inViewDesc = new D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC
            {
                FourCC = 0,
                ViewDimension = D3D11_VPIV_DIMENSION_TEXTURE2D,
                MipSlice = 0,
                ArraySlice = 0,
            };
            var createInView = (delegate* unmanaged[Stdcall]<nint, nint, nint, D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC*, out nint, int>)GetVtableMethod(_videoDevice, 8);
            if (createInView(_videoDevice, _bgraGpuTex, _vpEnum, &inViewDesc, out _vpInputView) < 0 || _vpInputView == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }

            // 6. ID3D11VideoDevice::CreateVideoProcessorOutputView (vtable slot 9)
            var outViewDesc = new D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC
            {
                ViewDimension = D3D11_VPOV_DIMENSION_TEXTURE2D,
                MipSlice = 0,
            };
            var createOutView = (delegate* unmanaged[Stdcall]<nint, nint, nint, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC*, out nint, int>)GetVtableMethod(_videoDevice, 9);
            if (createOutView(_videoDevice, _nv12GpuTex, _vpEnum, &outViewDesc, out _vpOutputView) < 0 || _vpOutputView == nint.Zero)
            {
                ReleaseGpuVpResourcesLocked();
                _gpuVpDisabled = true;
                return false;
            }

            _vpSrcW = srcW;
            _vpSrcH = srcH;
            _vpDstW = dstW;
            _vpDstH = dstH;
            _vpSrcFmt = fmt;
            return true;
        }
        catch
        {
            ReleaseGpuVpResourcesLocked();
            _gpuVpDisabled = true;
            return false;
        }
    }

    private bool TryCaptureGdiOnce(int dstW, int dstH, byte[] nv12Out, bool forceEvenIfSame)
    {
        if (!_gdiFallback.CaptureScreenRect(_monitor.left, _monitor.top, _monitor.width, _monitor.height))
        {
            return false;
        }
        ulong sig = _gdiFallback.ComputeSparseSignature();
        if (!forceEvenIfSame && sig == _lastGdiSig && _lastGdiSig != 0)
        {
            return false;
        }
        _lastGdiSig = sig;
        ConvertBgraToNv12(
            (byte*)_gdiFallback.BitsPtr,
            _monitor.width * 4,
            _monitor.width,
            _monitor.height,
            dstW,
            dstH,
            nv12Out);
        return true;
    }

    private bool TryInitializeDxgi()
    {
        ReleaseDxgiLocked();
        nint factory = nint.Zero;
        try
        {
            Guid factoryIid = IID_IDXGIFactory1;
            if (CreateDXGIFactory1(&factoryIid, out factory) < 0 || factory == nint.Zero)
            {
                _nextDxgiRetryMs = Environment.TickCount64 + 10_000;
                return false;
            }

            var enumAdapters1 = (delegate* unmanaged[Stdcall]<nint, uint, out nint, int>)GetVtableMethod(factory, 12);

            for (uint aIdx = 0; aIdx < 8; aIdx++)
            {
                int hrAdapter = enumAdapters1(factory, aIdx, out nint adapter);
                if (hrAdapter == DXGI_ERROR_NOT_FOUND || hrAdapter < 0 || adapter == nint.Zero) break;

                try
                {
                    var enumOutputs = (delegate* unmanaged[Stdcall]<nint, uint, out nint, int>)GetVtableMethod(adapter, 7);
                    for (uint oIdx = 0; oIdx < 16; oIdx++)
                    {
                        int hrOut = enumOutputs(adapter, oIdx, out nint output);
                        if (hrOut == DXGI_ERROR_NOT_FOUND || hrOut < 0 || output == nint.Zero) break;

                        try
                        {
                            var getDesc = (delegate* unmanaged[Stdcall]<nint, DXGI_OUTPUT_DESC*, int>)GetVtableMethod(output, 7);
                            DXGI_OUTPUT_DESC desc = default;
                            if (getDesc(output, &desc) < 0 || desc.AttachedToDesktop == 0) continue;

                            bool coordMatch =
                                Math.Abs(desc.DesktopCoordinates.Left - _monitor.left) <= 2 &&
                                Math.Abs(desc.DesktopCoordinates.Top - _monitor.top) <= 2 &&
                                Math.Abs(desc.DesktopCoordinates.Width - _monitor.width) <= 2 &&
                                Math.Abs(desc.DesktopCoordinates.Height - _monitor.height) <= 2;

                            if (!coordMatch) continue;

                            int hrDev = D3D11CreateDevice(
                                adapter,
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

                                hrDev = D3D11CreateDevice(
                                    adapter,
                                    D3D_DRIVER_TYPE_UNKNOWN,
                                    nint.Zero,
                                    D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                                    null,
                                    0,
                                    D3D11_SDK_VERSION,
                                    out dev,
                                    out _,
                                    out ctx);
                            }

                            if (hrDev < 0 || dev == nint.Zero || ctx == nint.Zero)
                            {
                                if (dev != nint.Zero) Marshal.Release(dev);
                                if (ctx != nint.Zero) Marshal.Release(ctx);
                                continue;
                            }

                            Guid out1Iid = IID_IDXGIOutput1;
                            var qi = (delegate* unmanaged[Stdcall]<nint, Guid*, out nint, int>)GetVtableMethod(output, 0);
                            if (qi(output, &out1Iid, out nint output1) < 0 || output1 == nint.Zero)
                            {
                                Marshal.Release(ctx);
                                Marshal.Release(dev);
                                continue;
                            }

                            try
                            {
                                var dupOut = (delegate* unmanaged[Stdcall]<nint, nint, out nint, int>)GetVtableMethod(output1, 22);
                                int hrDup = dupOut(output1, dev, out nint dupl);
                                if (hrDup >= 0 && dupl != nint.Zero)
                                {
                                    _d3dDevice = dev;
                                    _d3dContext = ctx;
                                    _duplication = dupl;
                                    _dxgiReady = true;
                                    _gpuVpDisabled = false;
                                    TryQueryVideoInterfacesLocked();
                                    return true;
                                }
                                if (dupl != nint.Zero) Marshal.Release(dupl);
                            }
                            finally
                            {
                                Marshal.Release(output1);
                            }

                            Marshal.Release(ctx);
                            Marshal.Release(dev);
                        }
                        finally
                        {
                            Marshal.Release(output);
                        }
                    }
                }
                finally
                {
                    Marshal.Release(adapter);
                }
            }
        }
        catch
        {
            // Fall through cleanly to GDI fallback
        }
        finally
        {
            if (factory != nint.Zero) Marshal.Release(factory);
        }

        _nextDxgiRetryMs = Environment.TickCount64 + 10_000;
        return false;
    }

    private void TryQueryVideoInterfacesLocked()
    {
        if (_d3dDevice == nint.Zero || _d3dContext == nint.Zero) return;
        try
        {
            Guid vdIid = IID_ID3D11VideoDevice;
            var qiDev = (delegate* unmanaged[Stdcall]<nint, Guid*, out nint, int>)GetVtableMethod(_d3dDevice, 0);
            if (qiDev(_d3dDevice, &vdIid, out nint vd) < 0 || vd == nint.Zero)
            {
                _gpuVpDisabled = true;
                return;
            }

            Guid vcIid = IID_ID3D11VideoContext;
            var qiCtx = (delegate* unmanaged[Stdcall]<nint, Guid*, out nint, int>)GetVtableMethod(_d3dContext, 0);
            if (qiCtx(_d3dContext, &vcIid, out nint vc) < 0 || vc == nint.Zero)
            {
                Marshal.Release(vd);
                _gpuVpDisabled = true;
                return;
            }

            _videoDevice = vd;
            _videoContext = vc;
        }
        catch
        {
            _gpuVpDisabled = true;
        }
    }

    private bool EnsureStagingTextureLocked(int width, int height, uint format)
    {
        if (_stagingTex != nint.Zero && _stagingW == width && _stagingH == height) return true;
        if (_stagingTex != nint.Zero)
        {
            Marshal.Release(_stagingTex);
            _stagingTex = nint.Zero;
        }

        var desc = new D3D11_TEXTURE2D_DESC
        {
            Width = (uint)width,
            Height = (uint)height,
            MipLevels = 1,
            ArraySize = 1,
            Format = format != 0 ? format : DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc = new DXGI_SAMPLE_DESC { Count = 1, Quality = 0 },
            Usage = D3D11_USAGE_STAGING,
            BindFlags = 0,
            CPUAccessFlags = D3D11_CPU_ACCESS_READ,
            MiscFlags = 0,
        };

        var createTex = (delegate* unmanaged[Stdcall]<nint, D3D11_TEXTURE2D_DESC*, nint, out nint, int>)GetVtableMethod(_d3dDevice, 5);
        if (createTex(_d3dDevice, &desc, nint.Zero, out nint tex) < 0 || tex == nint.Zero)
        {
            return false;
        }
        _stagingTex = tex;
        _stagingW = width;
        _stagingH = height;
        return true;
    }

    private void ConvertBgraToNv12(byte* src, int srcPitch, int srcW, int srcH, int dstW, int dstH, byte[] nv12Out)
    {
        if (srcW == dstW && srcH == dstH)
        {
            ConvertBgraToNv12Native1To1(src, srcPitch, dstW, dstH, nv12Out);
            return;
        }
        EnsureBilinearLuts(srcW, srcH, dstW, dstH);
        ConvertBgraToNv12Bilinear(src, srcPitch, dstW, dstH, nv12Out);
    }

    private static void ConvertBgraToNv12Native1To1(byte* src, int srcPitch, int w, int h, byte[] nv12Out)
    {
        int ySize = w * h;
        fixed (byte* dst = nv12Out)
        {
            byte* yPlane = dst;
            byte* uvPlane = dst + ySize;

            for (int y = 0; y < h; y += 2)
            {
                byte* sRow0 = src + y * srcPitch;
                byte* sRow1 = src + (y + 1) * srcPitch;
                byte* yRow0 = yPlane + y * w;
                byte* yRow1 = yPlane + (y + 1) * w;
                byte* uvRow = uvPlane + (y >> 1) * w;

                for (int x = 0; x < w; x += 2)
                {
                    int ox0 = x * 4;
                    int ox1 = ox0 + 4;

                    int b00 = sRow0[ox0];     int g00 = sRow0[ox0 + 1]; int r00 = sRow0[ox0 + 2];
                    int b01 = sRow0[ox1];     int g01 = sRow0[ox1 + 1]; int r01 = sRow0[ox1 + 2];
                    int b10 = sRow1[ox0];     int g10 = sRow1[ox0 + 1]; int r10 = sRow1[ox0 + 2];
                    int b11 = sRow1[ox1];     int g11 = sRow1[ox1 + 1]; int r11 = sRow1[ox1 + 2];

                    yRow0[x]     = (byte)(((47 * r00 + 157 * g00 + 16 * b00 + 128) >> 8) + 16);
                    yRow0[x + 1] = (byte)(((47 * r01 + 157 * g01 + 16 * b01 + 128) >> 8) + 16);
                    yRow1[x]     = (byte)(((47 * r10 + 157 * g10 + 16 * b10 + 128) >> 8) + 16);
                    yRow1[x + 1] = (byte)(((47 * r11 + 157 * g11 + 16 * b11 + 128) >> 8) + 16);

                    int rAvg = (r00 + r01 + r10 + r11 + 2) >> 2;
                    int gAvg = (g00 + g01 + g10 + g11 + 2) >> 2;
                    int bAvg = (b00 + b01 + b10 + b11 + 2) >> 2;

                    int u = ((-26 * rAvg - 86 * gAvg + 112 * bAvg + 128) >> 8) + 128;
                    int v = ((112 * rAvg - 102 * gAvg - 10 * bAvg + 128) >> 8) + 128;
                    uvRow[x]     = (byte)(u < 16 ? 16 : u > 240 ? 240 : u);
                    uvRow[x + 1] = (byte)(v < 16 ? 16 : v > 240 ? 240 : v);
                }
            }
        }
    }

    private void EnsureBilinearLuts(int srcW, int srcH, int dstW, int dstH)
    {
        if (_lutSrcW == srcW && _lutDstW == dstW && _lutSrcH == srcH && _lutDstH == dstH) return;

        _lutSrcW = srcW;
        _lutDstW = dstW;
        _lutSrcH = srcH;
        _lutDstH = dstH;

        _lutX0 = new int[dstW];
        _lutX1 = new int[dstW];
        _lutWx = new int[dstW];
        for (int x = 0; x < dstW; x++)
        {
            double sx = ((x + 0.5) * srcW / dstW) - 0.5;
            if (sx < 0) sx = 0;
            if (sx > srcW - 1) sx = srcW - 1;
            int x0 = (int)sx;
            int x1 = Math.Min(srcW - 1, x0 + 1);
            _lutX0[x] = x0 * 4;
            _lutX1[x] = x1 * 4;
            _lutWx[x] = (int)Math.Round((sx - x0) * 256.0);
        }

        _lutY0 = new int[dstH];
        _lutY1 = new int[dstH];
        _lutWy = new int[dstH];
        for (int y = 0; y < dstH; y++)
        {
            double sy = ((y + 0.5) * srcH / dstH) - 0.5;
            if (sy < 0) sy = 0;
            if (sy > srcH - 1) sy = srcH - 1;
            int y0 = (int)sy;
            int y1 = Math.Min(srcH - 1, y0 + 1);
            _lutY0[y] = y0;
            _lutY1[y] = y1;
            _lutWy[y] = (int)Math.Round((sy - y0) * 256.0);
        }
    }

    private void ConvertBgraToNv12Bilinear(byte* src, int srcPitch, int dstW, int dstH, byte[] nv12Out)
    {
        int ySize = dstW * dstH;
        fixed (byte* dst = nv12Out)
        fixed (int* pX0 = _lutX0)
        fixed (int* pX1 = _lutX1)
        fixed (int* pWx = _lutWx)
        {
            byte* yPlane = dst;
            byte* uvPlane = dst + ySize;

            for (int y = 0; y < dstH; y++)
            {
                byte* sRow0 = src + _lutY0[y] * srcPitch;
                byte* sRow1 = src + _lutY1[y] * srcPitch;
                int wy = _lutWy[y];
                int invWy = 256 - wy;
                byte* yRow = yPlane + y * dstW;
                bool writeUv = (y & 1) == 0;
                byte* uvRow = writeUv ? uvPlane + (y >> 1) * dstW : null;

                for (int x = 0; x < dstW; x++)
                {
                    int o0 = pX0[x];
                    int o1 = pX1[x];
                    int wx = pWx[x];
                    int invWx = 256 - wx;

                    int w00 = invWx * invWy;
                    int w10 = wx * invWy;
                    int w01 = invWx * wy;
                    int w11 = wx * wy;

                    int b = (sRow0[o0]     * w00 + sRow0[o1]     * w10 + sRow1[o0]     * w01 + sRow1[o1]     * w11 + 32768) >> 16;
                    int g = (sRow0[o0 + 1] * w00 + sRow0[o1 + 1] * w10 + sRow1[o0 + 1] * w01 + sRow1[o1 + 1] * w11 + 32768) >> 16;
                    int r = (sRow0[o0 + 2] * w00 + sRow0[o1 + 2] * w10 + sRow1[o0 + 2] * w01 + sRow1[o1 + 2] * w11 + 32768) >> 16;

                    yRow[x] = (byte)(((47 * r + 157 * g + 16 * b + 128) >> 8) + 16);

                    if (writeUv && (x & 1) == 0)
                    {
                        int u = ((-26 * r - 86 * g + 112 * b + 128) >> 8) + 128;
                        int v = ((112 * r - 102 * g - 10 * b + 128) >> 8) + 128;
                        uvRow[x]     = (byte)(u < 16 ? 16 : u > 240 ? 240 : u);
                        uvRow[x + 1] = (byte)(v < 16 ? 16 : v > 240 ? 240 : v);
                    }
                }
            }
        }
    }

    private static nint GetVtableMethod(nint comPtr, int slot)
    {
        nint vtable = Marshal.ReadIntPtr(comPtr);
        return Marshal.ReadIntPtr(vtable, slot * nint.Size);
    }

    private void ReleaseGpuVpResourcesLocked()
    {
        if (_vpOutputView != nint.Zero) { Marshal.Release(_vpOutputView); _vpOutputView = nint.Zero; }
        if (_vpInputView != nint.Zero) { Marshal.Release(_vpInputView); _vpInputView = nint.Zero; }
        if (_vp != nint.Zero) { Marshal.Release(_vp); _vp = nint.Zero; }
        if (_vpEnum != nint.Zero) { Marshal.Release(_vpEnum); _vpEnum = nint.Zero; }
        if (_nv12StagingTex0 != nint.Zero) { Marshal.Release(_nv12StagingTex0); _nv12StagingTex0 = nint.Zero; }
        if (_nv12StagingTex1 != nint.Zero) { Marshal.Release(_nv12StagingTex1); _nv12StagingTex1 = nint.Zero; }
        if (_nv12GpuTex != nint.Zero) { Marshal.Release(_nv12GpuTex); _nv12GpuTex = nint.Zero; }
        _nv12WriteIdx = 0;
        _nv12DoubleBufPrimed = false;
        _vpSrcW = 0;
        _vpSrcH = 0;
        _vpDstW = 0;
        _vpDstH = 0;
        _vpSrcFmt = 0;
    }

    private void ReleaseDxgiLocked()
    {
        _dxgiReady = false;
        _desktopFrameSeq = 0;
        _lastNv12Seq = 0;
        ReleaseGpuVpResourcesLocked();
        if (_bgraGpuTex != nint.Zero) { Marshal.Release(_bgraGpuTex); _bgraGpuTex = nint.Zero; }
        if (_roiStagingTex != nint.Zero) { Marshal.Release(_roiStagingTex); _roiStagingTex = nint.Zero; }
        if (_videoContext != nint.Zero) { Marshal.Release(_videoContext); _videoContext = nint.Zero; }
        if (_videoDevice != nint.Zero) { Marshal.Release(_videoDevice); _videoDevice = nint.Zero; }
        if (_stagingTex != nint.Zero) { Marshal.Release(_stagingTex); _stagingTex = nint.Zero; }
        if (_duplication != nint.Zero) { Marshal.Release(_duplication); _duplication = nint.Zero; }
        if (_d3dContext != nint.Zero) { Marshal.Release(_d3dContext); _d3dContext = nint.Zero; }
        if (_d3dDevice != nint.Zero) { Marshal.Release(_d3dDevice); _d3dDevice = nint.Zero; }
        _bgraGpuW = 0;
        _bgraGpuH = 0;
        _bgraGpuFmt = 0;
        _roiStagingW = 0;
        _roiStagingH = 0;
        _roiStagingFmt = 0;
        _stagingW = 0;
        _stagingH = 0;
    }

    public void Dispose()
    {
        lock (_dxgiLock)
        {
            ReleaseDxgiLocked();
            _gdiFallback.Dispose();
        }
    }
}
