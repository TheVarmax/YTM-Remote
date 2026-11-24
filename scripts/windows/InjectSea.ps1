param(
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$Blob
)

$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class YtmSea
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr BeginUpdateResource(string file, bool deleteExisting);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool UpdateResource(IntPtr update, IntPtr type, string name, ushort language, byte[] data, uint length);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool EndUpdateResource(IntPtr update, bool discard);

    [DllImport("imagehlp.dll", SetLastError = true)]
    private static extern bool ImageRemoveCertificate(Microsoft.Win32.SafeHandles.SafeFileHandle file, uint index);

    public static void Inject(string executable, string blob)
    {
        var data = File.ReadAllBytes(blob);
        var image = File.ReadAllBytes(executable);
        var fuse = Encoding.ASCII.GetBytes("NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0");
        int index = FindFuse(image, fuse);
        image[index + fuse.Length - 1] = (byte)'1';
        File.WriteAllBytes(executable, image);

        // The modified file must not carry the stock Node.js Authenticode signature.
        // PE32+ security data directory starts at optional header + 112 + 4 * 8.
        int optionalHeader = BitConverter.ToInt32(image, 0x3c) + 24;
        if (BitConverter.ToUInt16(image, optionalHeader) != 0x20b)
            throw new InvalidDataException("Expected a 64-bit Node.js executable.");
        if (BitConverter.ToUInt32(image, optionalHeader + 148) != 0)
        {
            using (var file = File.Open(executable, FileMode.Open, FileAccess.ReadWrite))
                if (!ImageRemoveCertificate(file.SafeFileHandle, 0)) throw new Win32Exception();
        }

        IntPtr update = BeginUpdateResource(executable, false);
        if (update == IntPtr.Zero) throw new Win32Exception();
        // RT_RCDATA, LANG_NEUTRAL, as expected by Node.js's SEA loader on Windows.
        if (!UpdateResource(update, new IntPtr(10), "NODE_SEA_BLOB", 0, data, (uint)data.Length))
        {
            var error = new Win32Exception();
            EndUpdateResource(update, true);
            throw error;
        }
        if (!EndUpdateResource(update, false)) throw new Win32Exception();
    }

    private static int FindFuse(byte[] image, byte[] fuse)
    {
        int found = -1;
        for (int i = 0; i <= image.Length - fuse.Length; i++)
        {
            int j = 0;
            while (j < fuse.Length && image[i + j] == fuse[j]) j++;
            if (j != fuse.Length) continue;
            if (found >= 0) throw new InvalidDataException("Duplicate Node.js SEA fuse.");
            found = i;
        }
        if (found < 0) throw new InvalidDataException("Node.js SEA fuse not found.");
        return found;
    }
}
'@

[YtmSea]::Inject($Executable, $Blob)
