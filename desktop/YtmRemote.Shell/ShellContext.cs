using System;
using System.Drawing;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Timer = System.Windows.Forms.Timer;

namespace YtmRemote
{
    internal sealed class ShellContext : ApplicationContext
    {
        private readonly MainForm _window;
        private readonly Icon _icon;
        private readonly NotifyIcon _tray;
        private readonly ContextMenuStrip _menu = new ContextMenuStrip();
        private readonly ToolStripMenuItem _status = new ToolStripMenuItem("Starting the phone server…") { Enabled = false };
        private readonly ToolStripMenuItem _copy = new ToolStripMenuItem("Copy phone address") { Enabled = false };
        private readonly ToolStripMenuItem _firewall = new ToolStripMenuItem("Allow phone access through Windows Firewall…") { Enabled = false };
        private readonly ToolStripMenuItem _restart = new ToolStripMenuItem("Restart phone server");
        private readonly Timer _poll = new Timer { Interval = 500 };
        private readonly ServerHost _server = new ServerHost();
        private readonly EventWaitHandle _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ShowEventName);
        private readonly EventWaitHandle _exitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ExitEventName);
        private DesktopPreferences _preferences = new DesktopPreferences();
        private string? _phoneUrl;
        private bool _initialWindow;
        private bool _exiting;
        private bool _polling;
        private bool _restarting;
        private int _pollCount;

        public ShellContext(bool autostart, bool configureLan)
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.ico")!)
            using (var icon = new Icon(stream)) _icon = (Icon)icon.Clone();
            _window = new MainForm(_icon, _server.ControlToken);
            _window.FormClosing += OnClosing;
            _window.Resize += (_, _) =>
            {
                if (_window.WindowState == FormWindowState.Minimized && _preferences.minimizeToTray) _window.Hide();
            };
            _menu.Items.Add("Open YTM Remote", null, (_, _) => ShowWindow());
            _menu.Items.Add(_status);
            _menu.Items.Add(new ToolStripSeparator());
            _menu.Items.Add(_copy);
            _copy.Click += (_, _) =>
            {
                if (_phoneUrl == null) return;
                try { Clipboard.SetText(_phoneUrl); }
                catch (System.Runtime.InteropServices.ExternalException ex) { Log.Error("Could not copy the phone address", ex); }
            };
            _menu.Items.Add(_firewall);
            _firewall.Click += async (_, _) =>
            {
                if (Uri.TryCreate(_server.BaseUrl, UriKind.Absolute, out var address))
                    await FirewallAccess.RequestAsync(address.Port);
            };
            _menu.Items.Add(_restart);
            _restart.Click += async (_, _) => await RestartAsync();
            _menu.Items.Add("Exit YTM Remote", null, (_, _) => _ = ExitAsync());
            _tray = new NotifyIcon { Icon = _icon, Text = "YTM Remote", ContextMenuStrip = _menu, Visible = true };
            _tray.DoubleClick += (_, _) => ShowWindow();
            _initialWindow = autostart;
            if (!autostart) ShowWindow();

            _server.Ready += async url =>
            {
                if (_exiting) return;
                UpdateStatus("Phone server is running");
                _ = _window.OpenDesktopAsync(url);
                _ = RefreshStatusAsync();
                if (configureLan && Uri.TryCreate(url, UriKind.Absolute, out var address))
                {
                    configureLan = false;
                    if (!FirewallAccess.HasRule(address.Port)) await FirewallAccess.RequestAsync(address.Port);
                }
            };
            _server.Unavailable += ShowServerProblem;
            _poll.Tick += async (_, _) =>
            {
                if (_exitEvent.WaitOne(0)) { await ExitAsync(); return; }
                if (_showEvent.WaitOne(0)) { _initialWindow = false; ShowWindow(); }
                if (++_pollCount % 2 == 0) await RefreshStatusAsync();
            };
            _poll.Start();
            // Start on the message loop so continuations run on the UI thread, including at login.
            var launch = new Timer { Interval = 1 };
            launch.Tick += (_, _) => { launch.Dispose(); if (!_exiting) _server.Start(); };
            launch.Start();
        }

        private void UpdateStatus(string text)
        {
            _status.Text = text;
            _tray.Text = "YTM Remote · " + text;
        }

        private void ShowServerProblem(string message)
        {
            if (_exiting) return;
            _phoneUrl = null;
            _copy.Enabled = false;
            _firewall.Enabled = false;
            _window.ShowMessage(message + Environment.NewLine + "See the YTM Remote tray menu.");
            UpdateStatus("Phone server unavailable");
            if (_initialWindow)
            {
                _initialWindow = false;
                ShowWindow();
            }
        }

        private async Task RefreshStatusAsync()
        {
            if (_polling || _exiting) return;
            _polling = true;
            try
            {
                var status = await _server.ReadStatusAsync();
                if (status == null || _exiting) return;
                _preferences = status.desktop;
                _phoneUrl = status.phoneUrl;
                _copy.Enabled = _phoneUrl != null;
                _firewall.Enabled = _phoneUrl != null;
                _window.ApplyTheme(_preferences.theme);
                UpdateStatus(status.companion switch
                {
                    "connected" => "Connected to YTMDesktop",
                    "auth_required" => "YTMDesktop authorization required",
                    "offline" => "YTMDesktop is offline",
                    "authorizing" => "Waiting for YTMDesktop approval",
                    _ => "Waiting for YTMDesktop",
                });
                if (_initialWindow)
                {
                    _initialWindow = false;
                    if (!_preferences.startMinimized) ShowWindow();
                }
            }
            catch (System.Net.Http.HttpRequestException) { }
            catch (TaskCanceledException) { }
            finally { _polling = false; }
        }

        private async Task RestartAsync()
        {
            if (_exiting || _restarting) return;
            _restarting = true;
            _restart.Enabled = false;
            ShowServerProblem("Restarting the phone server…");
            try
            {
                await _server.StopAsync();
                if (!_exiting) _server.Start();
            }
            finally
            {
                if (!_exiting) _restart.Enabled = true;
                _restarting = false;
            }
        }

        private void ShowWindow()
        {
            if (_exiting) return;
            if (!_window.Visible) _window.Show();
            if (_window.WindowState == FormWindowState.Minimized) _window.WindowState = FormWindowState.Normal;
            _window.Activate();
        }

        private void OnClosing(object? sender, FormClosingEventArgs e)
        {
            if (_exiting) return;
            if (e.CloseReason == CloseReason.UserClosing && _preferences.closeToTray)
            {
                e.Cancel = true;
                _window.Hide();
                return;
            }
            if (e.CloseReason == CloseReason.WindowsShutDown) return;
            e.Cancel = true;
            _ = ExitAsync();
        }

        private async Task ExitAsync()
        {
            if (_exiting) return;
            _exiting = true;
            _poll.Stop();
            _tray.Visible = false;
            _window.Hide();
            try { await _server.StopAsync(); }
            finally { ExitThread(); }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _poll.Dispose();
                _tray.Dispose();
                _menu.Dispose();
                _window.Dispose();
                _icon.Dispose();
                _server.Dispose();
                _exitEvent.Dispose();
                _showEvent.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
