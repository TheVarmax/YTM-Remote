using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace YtmRemote
{
    internal static class FirewallAccess
    {
        private static string BridgePath => Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "server", "ytm-remote-server.exe");
        private static string RuleName
        {
            get
            {
                using var sha = SHA256.Create();
                var hash = sha.ComputeHash(Encoding.UTF8.GetBytes(BridgePath.ToUpperInvariant()));
                return "YTM Remote private LAN (" + BitConverter.ToString(hash, 0, 6).Replace("-", "") + ")";
            }
        }

        public static async Task RequestAsync(int port)
        {
            try
            {
                using var process = Process.Start(new ProcessStartInfo(Application.ExecutablePath, $"--allow-private-lan {port}")
                {
                    UseShellExecute = true,
                    Verb = "runas",
                }) ?? throw new InvalidOperationException("Could not start the firewall helper.");
                await Task.Run(() => process.WaitForExit());
                if (process.ExitCode == 0)
                    MessageBox.Show($"TCP {port} is allowed for this copy of YTM Remote on private networks.",
                        "YTM Remote", MessageBoxButtons.OK, MessageBoxIcon.Information);
                else
                    MessageBox.Show("Windows could not create the firewall rule.", "YTM Remote", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            catch (System.ComponentModel.Win32Exception ex) when (ex.NativeErrorCode == 1223) { }
            catch (Exception ex)
            {
                Log.Error("Could not create the firewall rule", ex);
                MessageBox.Show("Windows could not create the firewall rule.", "YTM Remote", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        public static int Allow(int port)
        {
            if (port < 1024 || port > 65535 || !File.Exists(BridgePath)) return 1;
            try
            {
                dynamic policy = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2", true)!)!;
                dynamic rule = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FWRule", true)!)!;
                rule.Name = RuleName;
                rule.Description = "Allow the YTM Remote bridge to receive phone connections from the private local subnet.";
                rule.ApplicationName = BridgePath;
                rule.Protocol = 6; // TCP
                rule.LocalPorts = port.ToString(System.Globalization.CultureInfo.InvariantCulture);
                rule.RemoteAddresses = "LocalSubnet";
                rule.Profiles = 2; // Private
                rule.Direction = 1; // Inbound
                rule.Action = 1; // Allow
                rule.Enabled = true;
                policy.Rules.Add(rule);
                return 0;
            }
            catch (Exception ex)
            {
                Log.Error("Firewall rule failed", ex);
                return 1;
            }
        }

        public static bool HasRule(int port)
        {
            try
            {
                dynamic policy = Activator.CreateInstance(Type.GetTypeFromProgID("HNetCfg.FwPolicy2", true)!)!;
                dynamic rule = policy.Rules.Item(RuleName);
                return (bool)rule.Enabled && (int)rule.Profiles == 2 && (int)rule.Protocol == 6 &&
                    (int)rule.Direction == 1 && (int)rule.Action == 1 &&
                    string.Equals((string)rule.ApplicationName, BridgePath, StringComparison.OrdinalIgnoreCase) &&
                    string.Equals((string)rule.RemoteAddresses, "LocalSubnet", StringComparison.OrdinalIgnoreCase) &&
                    (string)rule.LocalPorts == port.ToString(System.Globalization.CultureInfo.InvariantCulture);
            }
            catch (Exception) { return false; }
        }
    }
}
