using System.Runtime.InteropServices;
using DiarioVivo.Engine.Models;

namespace DiarioVivo.Engine.Platform;

public static unsafe class Win32Native
{
    public const uint PW_RENDERFULLCONTENT = 0x00000002;
    public const int SRCCOPY = 0x00CC0020;
    public const int BI_RGB = 0;
    public const int DIB_RGB_COLORS = 0;
    public const uint CF_UNICODETEXT = 13;
    public static readonly nint DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new(-4);

    [StructLayout(LayoutKind.Sequential)]
    public struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
        public int Width => Right - Left;
        public int Height => Bottom - Top;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct MONITORINFOEXW
    {
        public int cbSize;
        public RECT rcMonitor;
        public RECT rcWork;
        public uint dwFlags;
        public fixed char szDevice[32];
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFOHEADER
    {
        public uint biSize;
        public int biWidth;
        public int biHeight;
        public ushort biPlanes;
        public ushort biBitCount;
        public uint biCompression;
        public uint biSizeImage;
        public int biXPelsPerMeter;
        public int biYPelsPerMeter;
        public uint biClrUsed;
        public uint biClrImportant;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct BITMAPINFO
    {
        public BITMAPINFOHEADER bmiHeader;
    }

    [DllImport("user32.dll")]
    public static extern bool SetProcessDpiAwarenessContext(nint value);

    [DllImport("user32.dll")]
    public static extern bool EnumDisplayMonitors(nint hdc, nint lprcClip, delegate* unmanaged[Stdcall]<nint, nint, RECT*, nint, int> lpfnEnum, nint dwData);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern bool GetMonitorInfoW(nint hMonitor, ref MONITORINFOEXW lpmi);

    [DllImport("user32.dll")]
    public static extern nint GetDC(nint hWnd);

    [DllImport("user32.dll")]
    public static extern int ReleaseDC(nint hWnd, nint hDC);

    [DllImport("user32.dll")]
    public static extern nint WindowFromPoint(POINT point);

    [DllImport("user32.dll")]
    public static extern nint GetAncestor(nint hwnd, uint gaFlags);

    [DllImport("user32.dll")]
    public static extern bool GetWindowRect(nint hWnd, out RECT lpRect);

    [DllImport("user32.dll")]
    public static extern bool IsWindow(nint hWnd);

    [DllImport("user32.dll")]
    public static extern bool IsIconic(nint hWnd);

    [DllImport("user32.dll")]
    public static extern bool PrintWindow(nint hwnd, nint hdcBlt, uint nFlags);

    [DllImport("user32.dll")]
    public static extern uint GetClipboardSequenceNumber();

    [DllImport("user32.dll")]
    public static extern bool OpenClipboard(nint hWndNewOwner);

    [DllImport("user32.dll")]
    public static extern bool CloseClipboard();

    [DllImport("user32.dll")]
    public static extern nint GetClipboardData(uint uFormat);

    [DllImport("kernel32.dll")]
    public static extern nint GlobalLock(nint hMem);

    [DllImport("kernel32.dll")]
    public static extern bool GlobalUnlock(nint hMem);

    [DllImport("gdi32.dll")]
    public static extern nint CreateCompatibleDC(nint hdc);

    [DllImport("gdi32.dll")]
    public static extern bool DeleteDC(nint hdc);

    [DllImport("gdi32.dll")]
    public static extern nint SelectObject(nint hdc, nint hgdiobj);

    [DllImport("gdi32.dll")]
    public static extern bool DeleteObject(nint hObject);

    [DllImport("gdi32.dll")]
    public static extern nint CreateDIBSection(nint hdc, ref BITMAPINFO pbmi, uint usage, out nint ppvBits, nint hSection, uint offset);

    [DllImport("gdi32.dll")]
    public static extern bool BitBlt(nint hdcDest, int xDest, int yDest, int w, int h, nint hdcSrc, int xSrc, int ySrc, int rop);

    [DllImport("winmm.dll")]
    public static extern uint timeBeginPeriod(uint uPeriod);

    [DllImport("winmm.dll")]
    public static extern uint timeEndPeriod(uint uPeriod);

    private static List<MonitorDto>? _enumResult;

    [UnmanagedCallersOnly(CallConvs = new[] { typeof(System.Runtime.CompilerServices.CallConvStdcall) })]
    private static int MonitorEnumCallback(nint hMonitor, nint hdcMonitor, RECT* lprcMonitor, nint dwData)
    {
        var mi = new MONITORINFOEXW { cbSize = Marshal.SizeOf<MONITORINFOEXW>() };
        if (GetMonitorInfoW(hMonitor, ref mi) && _enumResult != null)
        {
            var devName = new string(mi.szDevice).TrimEnd('\0');
            _enumResult.Add(new MonitorDto
            {
                index = _enumResult.Count,
                name = string.IsNullOrWhiteSpace(devName) ? $"Monitor {_enumResult.Count + 1}" : devName,
                left = mi.rcMonitor.Left,
                top = mi.rcMonitor.Top,
                width = Math.Max(1, mi.rcMonitor.Width),
                height = Math.Max(1, mi.rcMonitor.Height),
                isPrimary = (mi.dwFlags & 1) != 0,
            });
        }
        return 1;
    }

    public static List<MonitorDto> EnumerateMonitors()
    {
        var list = new List<MonitorDto>();
        lock (typeof(Win32Native))
        {
            _enumResult = list;
            EnumDisplayMonitors(nint.Zero, nint.Zero, &MonitorEnumCallback, nint.Zero);
            _enumResult = null;
        }
        return list;
    }

    public static byte[]? CaptureScreenRectBgra(int left, int top, int width, int height)
    {
        if (width <= 0 || height <= 0) return null;
        nint screenDc = GetDC(nint.Zero);
        if (screenDc == nint.Zero) return null;
        nint memDc = nint.Zero;
        nint dib = nint.Zero;
        nint oldObj = nint.Zero;
        try
        {
            memDc = CreateCompatibleDC(screenDc);
            if (memDc == nint.Zero) return null;
            var bmi = new BITMAPINFO
            {
                bmiHeader = new BITMAPINFOHEADER
                {
                    biSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(),
                    biWidth = width,
                    biHeight = -height, // top-down DIB
                    biPlanes = 1,
                    biBitCount = 32,
                    biCompression = BI_RGB,
                },
            };
            dib = CreateDIBSection(memDc, ref bmi, DIB_RGB_COLORS, out nint bitsPtr, nint.Zero, 0);
            if (dib == nint.Zero || bitsPtr == nint.Zero) return null;
            oldObj = SelectObject(memDc, dib);
            if (!BitBlt(memDc, 0, 0, width, height, screenDc, left, top, SRCCOPY)) return null;
            int byteLen = width * height * 4;
            var buf = new byte[byteLen];
            Marshal.Copy(bitsPtr, buf, 0, byteLen);
            return buf;
        }
        finally
        {
            if (oldObj != nint.Zero && memDc != nint.Zero) SelectObject(memDc, oldObj);
            if (dib != nint.Zero) DeleteObject(dib);
            if (memDc != nint.Zero) DeleteDC(memDc);
            ReleaseDC(nint.Zero, screenDc);
        }
    }

    /// <summary>
    /// Captures a cropped region directly from a specific HWND via PrintWindow(PW_RENDERFULLCONTENT).
    /// Used on Windows 10 ONLY during seconds when screen-crop detects occlusion (at low 2-4 Hz rate
    /// so Profit.exe is never stalled), and as Win11 HWND backup.
    /// </summary>
    public static byte[]? CaptureHwndRectBgra(nint hwnd, int screenLeft, int screenTop, int width, int height)
    {
        if (hwnd == nint.Zero || !IsWindow(hwnd) || IsIconic(hwnd) || width <= 0 || height <= 0) return null;
        if (!GetWindowRect(hwnd, out var winRect)) return null;
        int winW = winRect.Width;
        int winH = winRect.Height;
        if (winW <= 0 || winH <= 0) return null;

        int relX = screenLeft - winRect.Left;
        int relY = screenTop - winRect.Top;
        if (relX < 0 || relY < 0 || relX + width > winW || relY + height > winH) return null;

        nint screenDc = GetDC(nint.Zero);
        if (screenDc == nint.Zero) return null;
        nint memDc = nint.Zero;
        nint dib = nint.Zero;
        nint oldObj = nint.Zero;
        try
        {
            memDc = CreateCompatibleDC(screenDc);
            if (memDc == nint.Zero) return null;
            var bmi = new BITMAPINFO
            {
                bmiHeader = new BITMAPINFOHEADER
                {
                    biSize = (uint)Marshal.SizeOf<BITMAPINFOHEADER>(),
                    biWidth = winW,
                    biHeight = -winH,
                    biPlanes = 1,
                    biBitCount = 32,
                    biCompression = BI_RGB,
                },
            };
            dib = CreateDIBSection(memDc, ref bmi, DIB_RGB_COLORS, out nint bitsPtr, nint.Zero, 0);
            if (dib == nint.Zero || bitsPtr == nint.Zero) return null;
            oldObj = SelectObject(memDc, dib);
            if (!PrintWindow(hwnd, memDc, PW_RENDERFULLCONTENT)) return null;

            var crop = new byte[width * height * 4];
            int srcStride = winW * 4;
            int dstStride = width * 4;
            for (int row = 0; row < height; row++)
            {
                nint srcRow = bitsPtr + (relY + row) * srcStride + relX * 4;
                Marshal.Copy(srcRow, crop, row * dstStride, dstStride);
            }
            return crop;
        }
        finally
        {
            if (oldObj != nint.Zero && memDc != nint.Zero) SelectObject(memDc, oldObj);
            if (dib != nint.Zero) DeleteObject(dib);
            if (memDc != nint.Zero) DeleteDC(memDc);
            ReleaseDC(nint.Zero, screenDc);
        }
    }

    public static string? TryReadClipboardText()
    {
        if (!OpenClipboard(nint.Zero)) return null;
        try
        {
            nint hData = GetClipboardData(CF_UNICODETEXT);
            if (hData == nint.Zero) return null;
            nint ptr = GlobalLock(hData);
            if (ptr == nint.Zero) return null;
            try
            {
                return Marshal.PtrToStringUni(ptr);
            }
            finally
            {
                GlobalUnlock(hData);
            }
        }
        finally
        {
            CloseClipboard();
        }
    }
}
