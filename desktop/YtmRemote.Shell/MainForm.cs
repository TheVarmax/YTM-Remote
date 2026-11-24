using System;
using System.Drawing;
using System.IO;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace YtmRemote
{
    internal sealed class MainForm : Form
    {
        private readonly WebView2 _web = new WebView2 { Dock = DockStyle.Fill, Visible = false };
        private readonly Label _message = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
        private readonly string _token;
        private Task? _init;
        private Uri? _origin;
        private int _navigation;

        public MainForm(Icon icon, string token)
        {
            Text = "YTM Remote";
            Icon = icon;
            Size = new Size(1080, 760);
            MinimumSize = new Size(640, 480);
            StartPosition = FormStartPosition.CenterScreen;
            _token = token;
            Controls.Add(_web);
            Controls.Add(_message);
            ShowMessage("Starting the phone server…");
        }

        public void ShowMessage(string text)
        {
            ++_navigation;
            _origin = null;
            _web.Visible = false;
            _message.Text = text;
            _message.Visible = true;
        }

        public async Task OpenDesktopAsync(string url)
        {
            var navigation = ++_navigation;
            try
            {
                _ = Handle;
                _init ??= InitializeAsync();
                await _init;
                if (IsDisposed || navigation != _navigation) return;
                _origin = new Uri(url);
                _web.CoreWebView2.Navigate(url + "/desktop");
            }
            catch (Exception ex)
            {
                if (IsDisposed || navigation != _navigation) return;
                if (_init?.IsFaulted == true) _init = null;
                Log.Error("WebView2 startup failed", ex);
                ShowMessage("The desktop interface could not open. Check Microsoft Edge WebView2 Runtime and the shell log, then restart YTM Remote.");
            }
        }

        public void ApplyTheme(string? theme)
        {
            if (_web.CoreWebView2 == null) return;
            _web.CoreWebView2.Profile.PreferredColorScheme = theme == "dark"
                ? CoreWebView2PreferredColorScheme.Dark
                : theme == "light" ? CoreWebView2PreferredColorScheme.Light : CoreWebView2PreferredColorScheme.Auto;
        }

        private bool IsLocal(string uri, out Uri target) =>
            Uri.TryCreate(uri, UriKind.Absolute, out target!) && _origin != null &&
            target.Scheme == _origin.Scheme && target.Host == _origin.Host && target.Port == _origin.Port &&
            target.UserInfo.Length == 0;

        private static bool IsDesktopPath(string path) => path == "/desktop" || path == "/desktop.html";

        private async Task InitializeAsync()
        {
            var data = Path.Combine(Log.RuntimeDir, "WebView2");
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: data);
            Log.Info($"WebView2 environment initialized ({environment.BrowserVersionString}).");
            await _web.EnsureCoreWebView2Async(environment);
            Log.Info("WebView2 controller initialized.");
            var core = _web.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.NavigationStarting += (_, e) => e.Cancel = !IsLocal(e.Uri, out var target) || !IsDesktopPath(target.AbsolutePath);
            core.FrameNavigationStarting += (_, e) => e.Cancel = true;
            core.NewWindowRequested += (_, e) => e.Handled = true;
            core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.PermissionRequested += (_, e) => e.State = CoreWebView2PermissionState.Deny;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.Document);
            core.WebResourceRequested += (_, e) =>
            {
                if (IsLocal(e.Request.Uri, out var target) &&
                    (IsDesktopPath(target.AbsolutePath) || target.AbsolutePath.StartsWith("/api/admin/", StringComparison.Ordinal)))
                    e.Request.Headers.SetHeader("X-Control-Token", _token);
            };
            core.NavigationCompleted += (sender, e) =>
            {
                if (_origin == null || !IsLocal(core.Source, out _)) return;
                if (e.IsSuccess && e.HttpStatusCode == 200)
                {
                    _message.Visible = false;
                    _web.Visible = true;
                    Log.Info("Desktop dashboard loaded.");
                }
                else if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                {
                    Log.Error($"Desktop navigation failed ({e.HttpStatusCode}, {e.WebErrorStatus}).");
                    ShowMessage("The desktop interface could not load. Use Restart phone server in the tray to retry.");
                }
            };
        }
    }
}
