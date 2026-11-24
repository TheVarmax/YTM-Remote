using System;
using System.IO;

namespace YtmRemote
{
    /// <summary>Minimal shell log next to the server log (%LOCALAPPDATA%\YTMRemote\logs\shell.log). Never contains secrets.</summary>
    internal static class Log
    {
        private static readonly object Gate = new object();
        public static readonly string RuntimeDir = Environment.GetEnvironmentVariable("YTMR_DATA_DIR") is string data && data.Length != 0
            ? Path.Combine(data, "runtime")
            : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "YTMRemote");
        public static readonly string Dir = Path.Combine(RuntimeDir, "logs");
        private static readonly string FilePath = Path.Combine(Dir, "shell.log");

        public static void Info(string message) => Write("INFO ", message);
        public static void Error(string message, Exception? ex = null) => Write("ERROR", ex == null ? message : $"{message}: {ex.GetType().Name}: {ex.Message}");

        private static void Write(string level, string message)
        {
            try
            {
                lock (Gate)
                {
                    Directory.CreateDirectory(Dir);
                    var info = new FileInfo(FilePath);
                    if (info.Exists && info.Length > 512 * 1024)
                    {
                        File.Copy(FilePath, FilePath + ".1", true);
                        File.Delete(FilePath);
                    }
                    File.AppendAllText(FilePath, $"{DateTime.UtcNow:yyyy-MM-ddTHH:mm:ss.fffZ} {level} {message}{Environment.NewLine}");
                }
            }
            catch
            {
                // Logging must never break the app.
            }
        }
    }
}
