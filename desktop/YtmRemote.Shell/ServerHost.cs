using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace YtmRemote
{
    internal sealed class ServerHost : IDisposable
    {
        private readonly string _baseDir = AppDomain.CurrentDomain.BaseDirectory;
        private readonly HttpClient _http = new HttpClient(new HttpClientHandler
        {
            UseProxy = false, AllowAutoRedirect = false, UseCookies = false,
        }) { Timeout = TimeSpan.FromSeconds(4) };
        private CancellationTokenSource? _stop;
        private Task _supervisor = Task.CompletedTask;
        public string ControlToken { get; }
        public string? BaseUrl { get; private set; }
        public event Action<string>? Ready;
        public event Action<string>? Unavailable;

        public ServerHost()
        {
            var bytes = new byte[32];
            using (var rng = RandomNumberGenerator.Create()) rng.GetBytes(bytes);
            ControlToken = Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
        }

        public void Start()
        {
            if (!_supervisor.IsCompleted) return;
            _stop?.Dispose();
            _stop = new CancellationTokenSource();
            _supervisor = SuperviseAsync(_stop.Token);
        }

        public async Task StopAsync()
        {
            _stop?.Cancel();
            await _supervisor;
        }

        public async Task<BridgeStatus?> ReadStatusAsync()
        {
            var url = BaseUrl;
            if (url == null) return null;
            var status = await ReadStatusAsync(url, CancellationToken.None);
            return BaseUrl == url ? status : null;
        }

        private async Task<BridgeStatus> ReadStatusAsync(string url, CancellationToken stop)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, url + "/api/admin/shell");
            request.Headers.Add("X-Control-Token", ControlToken);
            using var response = await _http.SendAsync(request, stop);
            response.EnsureSuccessStatusCode();
            return new JavaScriptSerializer().Deserialize<BridgeStatus>(await response.Content.ReadAsStringAsync());
        }

        private async Task SuperviseAsync(CancellationToken stop)
        {
            var failures = 0;
            while (!stop.IsCancellationRequested)
            {
                var lifetime = Stopwatch.StartNew();
                var reason = "The phone server stopped unexpectedly.";
                try
                {
                    using var process = StartProcess();
                    System.Runtime.InteropServices.SafeHandle? job = null;
                    try
                    {
                        job = BridgeJob.Attach(process);
                        var url = await WaitForReadyAsync(process, stop);
                        BaseUrl = url;
                        lifetime.Restart();
                        Ready?.Invoke(url);
                        while (!process.HasExited) await Task.Delay(250, stop);
                        Log.Info($"Phone server exited with code {process.ExitCode}.");
                        if (process.ExitCode == 75 && !stop.IsCancellationRequested)
                        {
                            Unavailable?.Invoke("Restarting the phone server…");
                            continue;
                        }
                    }
                    finally
                    {
                        BaseUrl = null;
                        try { await Task.Run(() => StopProcess(process)); }
                        finally { job?.Dispose(); }
                    }
                }
                catch (OperationCanceledException) when (stop.IsCancellationRequested) { return; }
                catch (FileNotFoundException ex)
                {
                    Log.Error("Phone server files missing", ex);
                    Unavailable?.Invoke("Phone server files are missing. Reinstall YTM Remote.");
                    return;
                }
                catch (Exception ex)
                {
                    Log.Error("Phone server failed", ex);
                    reason = ex is InvalidOperationException || ex is TimeoutException
                        ? ex.Message : "The phone server could not start. See the logs for details.";
                }
                if (stop.IsCancellationRequested) return;
                if (lifetime.Elapsed >= TimeSpan.FromMinutes(1)) failures = 0;
                if (++failures > 3)
                {
                    Unavailable?.Invoke(reason + " Use Restart phone server to try again.");
                    return;
                }
                int delay = 1 << failures;
                Unavailable?.Invoke($"{reason} Retrying in {delay} seconds.");
                try { await Task.Delay(TimeSpan.FromSeconds(delay), stop); }
                catch (OperationCanceledException) { return; }
            }
        }

        private Process StartProcess()
        {
            var exe = Path.Combine(_baseDir, "server", "ytm-remote-server.exe");
            var web = Path.Combine(_baseDir, "web");
            if (!File.Exists(exe) || !File.Exists(Path.Combine(web, "desktop.html")))
                throw new FileNotFoundException("Missing the bridge executable or web assets.");
            var start = new ProcessStartInfo(exe)
            {
                UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                WorkingDirectory = _baseDir,
            };
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            start.EnvironmentVariables["YTMR_MANAGED"] = "1";
            start.EnvironmentVariables["YTMR_NATIVE_HOST"] = "1";
            start.EnvironmentVariables["YTMR_APP_EXE"] = System.Windows.Forms.Application.ExecutablePath;
            start.EnvironmentVariables["YTMR_CONTROL_TOKEN"] = ControlToken;
            start.EnvironmentVariables["YTMR_WEB_ROOT"] = web;
            var process = Process.Start(start) ?? throw new InvalidOperationException("The phone server did not start.");
            process.ErrorDataReceived += (_, _) => { };
            process.BeginErrorReadLine();
            Log.Info($"Phone server started (pid {process.Id}).");
            return process;
        }

        private async Task<string> WaitForReadyAsync(Process process, CancellationToken stop)
        {
            using var startup = CancellationTokenSource.CreateLinkedTokenSource(stop);
            startup.CancelAfter(TimeSpan.FromSeconds(20));
            var pending = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
            process.OutputDataReceived += (_, args) =>
            {
                var line = args.Data;
                if (line == null)
                {
                    pending.TrySetException(new InvalidOperationException("The phone server exited before becoming ready."));
                    return;
                }
                if (!line.StartsWith("@@ytmr ", StringComparison.Ordinal)) return;
                try
                {
                    var message = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(line.Substring(7));
                    if (!message.TryGetValue("event", out var name)) return;
                    if (Equals(name, "windows")) ReplyToWindowsRequest(process, message);
                    else if (Equals(name, "ready") && message.TryGetValue("port", out var value) && value is int port && port >= 1024 && port <= 65535)
                    {
                        var scheme = message.TryGetValue("secure", out var secure) && Equals(secure, true) ? "https" : "http";
                        pending.TrySetResult($"{scheme}://127.0.0.1:{port}");
                    }
                    else if (Equals(name, "error"))
                    {
                        message.TryGetValue("reason", out var reason);
                        pending.TrySetException(new InvalidOperationException((reason as string) switch
                        {
                            "port_in_use" => "The configured TCP port and its alternatives are in use.",
                            "already_running" => "Another YTM Remote bridge is using the same profile. Close it and retry.",
                            _ => "The phone server could not start listening. See the logs for details.",
                        }));
                    }
                }
                catch (ArgumentException) { Log.Error("Invalid phone server lifecycle event."); }
                catch (InvalidOperationException) { Log.Error("Invalid phone server lifecycle event."); }
            };
            process.BeginOutputReadLine();
            using (startup.Token.Register(() => pending.TrySetCanceled()))
            {
                try
                {
                    var url = await pending.Task;
                    var status = await ReadStatusAsync(url, startup.Token);
                    if (status.pid != process.Id) throw new InvalidOperationException("The phone server failed identity verification.");
                    return url;
                }
                catch (OperationCanceledException) when (!stop.IsCancellationRequested)
                {
                    throw new TimeoutException("Timed out waiting for the phone server.");
                }
            }
        }

        private static void ReplyToWindowsRequest(Process process, Dictionary<string, object> message)
        {
            if (!message.TryGetValue("id", out var id) || !(id is int) ||
                !message.TryGetValue("operation", out var value) || !(value is string operation)) return;
            string? result = null;
            try
            {
                if (operation == "protect" || operation == "unprotect")
                {
                    if (!message.TryGetValue("data", out var data) || !(data is string input) || input.Length > 8192) return;
                    var bytes = Convert.FromBase64String(input);
                    var entropy = Encoding.UTF8.GetBytes("YTMRemote.companion-token.v1");
                    result = Convert.ToBase64String(operation == "protect"
                        ? ProtectedData.Protect(bytes, entropy, DataProtectionScope.CurrentUser)
                        : ProtectedData.Unprotect(bytes, entropy, DataProtectionScope.CurrentUser));
                }
                else result = UpdateStartup(operation);
            }
            catch (FormatException) { }
            catch (CryptographicException) { }
            catch (UnauthorizedAccessException) { }
            catch (System.Security.SecurityException) { }
            catch (IOException) { }
            try
            {
                var writer = process.StandardInput;
                lock (writer)
                {
                    writer.WriteLine("@@ytmr " + new JavaScriptSerializer().Serialize(new { id, result }));
                    writer.Flush();
                }
            }
            catch (IOException) { }
            catch (InvalidOperationException) { }
        }

        private static string? UpdateStartup(string operation)
        {
            const string runKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
            const string name = "YTM Remote";
            var command = $"\"{System.Windows.Forms.Application.ExecutablePath}\" --autostart";
            using var current = Registry.CurrentUser.OpenSubKey(runKey);
            var enabled = string.Equals(current?.GetValue(name) as string, command, StringComparison.OrdinalIgnoreCase);
            if (operation == "startup-read") return enabled ? "enabled" : "disabled";
            if (operation == "startup-disable" && !enabled) return "ok";
            if (operation != "startup-enable" && operation != "startup-disable") return null;
            using var writable = Registry.CurrentUser.CreateSubKey(runKey);
            if (operation == "startup-enable") writable.SetValue(name, command, RegistryValueKind.String);
            else writable.DeleteValue(name, false);
            return "ok";
        }

        private static void StopProcess(Process process)
        {
            if (process.HasExited) return;
            try
            {
                var writer = process.StandardInput;
                lock (writer) writer.Close();
            }
            catch (IOException) { }
            if (!process.WaitForExit(5500))
            {
                try { process.Kill(); }
                catch (InvalidOperationException) { }
                process.WaitForExit();
            }
        }

        public void Dispose()
        {
            _stop?.Dispose();
            _http.Dispose();
        }
    }

    internal sealed class BridgeStatus
    {
        public int pid { get; set; }
        public string? companion { get; set; }
        public string? phoneUrl { get; set; }
        public DesktopPreferences desktop { get; set; } = new DesktopPreferences();
    }

    internal sealed class DesktopPreferences
    {
        public bool startMinimized { get; set; } = true;
        public bool closeToTray { get; set; } = true;
        public bool minimizeToTray { get; set; }
        public string? theme { get; set; }
    }
}
