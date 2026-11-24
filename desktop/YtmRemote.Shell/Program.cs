using System;
using System.Linq;
using System.Threading;
using System.Windows.Forms;

namespace YtmRemote
{
    internal static class Program
    {
        /// <summary>Named mutex: one YTM Remote per Windows session. Also used by the installer (AppMutex).</summary>
        public const string MutexName = "YTMRemote.Shell";
        /// <summary>A second launch signals this event so the running instance shows its window.</summary>
        public const string ShowEventName = "YTMRemote.Shell.Show";
        public const string ExitEventName = "YTMRemote.Shell.Exit";

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "--allow-private-lan")
                return int.TryParse(args[1], out int port) ? FirewallAccess.Allow(port) : 1;
            bool shutdown = args.Contains("--shutdown", StringComparer.OrdinalIgnoreCase);
            using var show = new EventWaitHandle(false, EventResetMode.AutoReset, ShowEventName);
            using var exit = new EventWaitHandle(false, EventResetMode.AutoReset, ExitEventName);
            using var mutex = new Mutex(true, MutexName, out var isFirst);
            if (!isFirst)
            {
                (shutdown ? exit : show).Set();
                if (!shutdown) return 0;
                try
                {
                    if (!mutex.WaitOne(TimeSpan.FromSeconds(15))) return 1;
                    mutex.ReleaseMutex();
                }
                catch (AbandonedMutexException) { mutex.ReleaseMutex(); }
                return 0;
            }
            if (shutdown) { mutex.ReleaseMutex(); return 0; }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.ThreadException += (_, e) => Log.Error("UI thread exception", e.Exception);
            AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Error("unhandled exception", e.ExceptionObject as Exception);

            var autostart = args.Any(a => string.Equals(a, "--autostart", StringComparison.OrdinalIgnoreCase));
            try
            {
                using var context = new ShellContext(autostart, args.Contains("--setup-private-lan", StringComparer.OrdinalIgnoreCase));
                Application.Run(context);
                return 0;
            }
            finally { mutex.ReleaseMutex(); }
        }
    }
}
