using System.Diagnostics;
using DiarioVivo.Engine.Capture;
using DiarioVivo.Engine.Http;
using DiarioVivo.Engine.Models;
using DiarioVivo.Engine.Platform;
using DiarioVivo.Engine.Rtd;
using DiarioVivo.Engine.Video;

namespace DiarioVivo.Engine;

public static class Program
{
    public static int Main()
    {
        try
        {
            // Per-Monitor DPI Awareness V2 + Below-Normal priority + upper-core CPU affinity
            // so Profit Pro UI and mouse input always keep lower P-cores 100% free
            Win32Native.SetProcessDpiAwarenessContext(Win32Native.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            Win32Native.ApplyBackgroundCpuAffinity();
            try
            {
                using var proc = Process.GetCurrentProcess();
                proc.PriorityClass = ProcessPriorityClass.BelowNormal;
            }
            catch
            {
                // Non-fatal if OS restricts priority adjustment
            }

            using var rtd = new ProfitRtdClient();
            using var video = new NativeVideoEngine();
            using var boleta = new BoletaWatcher(rtd, video);
            using var server = new LocalBridgeServer(rtd, boleta, video);

            rtd.Start();
            video.Start();
            boleta.Start();
            server.Start();

            using var exitEvent = new ManualResetEventSlim(false);
            Console.CancelKeyPress += (_, e) =>
            {
                e.Cancel = true;
                exitEvent.Set();
            };
            AppDomain.CurrentDomain.ProcessExit += (_, _) => exitEvent.Set();

            exitEvent.Wait();
            return 0;
        }
        catch (Exception ex)
        {
            WriteFatalLog(ex);
            return 1;
        }
    }

    private static void WriteFatalLog(Exception ex)
    {
        try
        {
            var errDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "DiarioVivo");
            Directory.CreateDirectory(errDir);
            var logPath = Path.Combine(errDir, "connector-error.log");
            var msg = $"\n[{DateTime.Now:yyyy-MM-dd HH:mm:ss}] Fatal error v{EngineConstants.Version} (.NET AOT):\n{ex}\n";
            File.AppendAllText(logPath, msg);
        }
        catch
        {
            // Ignore logging errors
        }
    }
}
