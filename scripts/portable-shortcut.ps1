param(
  [Parameter(Mandatory = $true)]
  [string]$PortableDir,
  [switch]$Remove
)
# Optional Start Menu shortcut for the portable build.
# Add:    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable"
# Remove: powershell -NoProfile -ExecutionPolicy Bypass -File scripts\portable-shortcut.ps1 -PortableDir "C:\path\to\portable" -Remove
$ErrorActionPreference = 'Stop'
$dir = (Resolve-Path -LiteralPath $PortableDir).Path
$exe = Join-Path $dir 'beast-desktop.exe'
if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) {
  throw "beast-desktop.exe was not found in $dir."
}
$shortcutPath = Join-Path (Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs') 'Beast.lnk'
$shell = New-Object -ComObject WScript.Shell

if ($Remove) {
  if (-not (Test-Path -LiteralPath $shortcutPath)) {
    Write-Output 'No Beast Start Menu shortcut was found.'
    exit 0
  }
  $existing = $shell.CreateShortcut($shortcutPath)
  if ($existing.TargetPath -and ($existing.TargetPath -ine $exe)) {
    throw "The Beast Start Menu shortcut points to $($existing.TargetPath), so it was not removed."
  }
  Remove-Item -LiteralPath $shortcutPath -Force
  Write-Output "Removed $shortcutPath"
  exit 0
}

if (Test-Path -LiteralPath $shortcutPath) {
  $existing = $shell.CreateShortcut($shortcutPath)
  if ($existing.TargetPath -and ($existing.TargetPath -ine $exe)) {
    throw "A Beast Start Menu shortcut already exists for $($existing.TargetPath). Remove it first or keep using that copy."
  }
}
if (-not ('BeastShortcutAppId' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class BeastShortcutAppId {
    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out PROPERTYKEY key);
        void GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
        void SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPERTYKEY { public Guid fmtid; public uint pid; }

    [StructLayout(LayoutKind.Sequential)]
    private struct PROPVARIANT {
        public ushort vt;
        public ushort reserved1;
        public ushort reserved2;
        public ushort reserved3;
        public IntPtr pointer;
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    private static extern void SHGetPropertyStoreFromParsingName(string path, IntPtr bindCtx, int flags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);

    public static void Set(string shortcutPath, string appId) {
        Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
        IPropertyStore store;
        SHGetPropertyStoreFromParsingName(shortcutPath, IntPtr.Zero, 2, ref iid, out store);
        PROPERTYKEY key = new PROPERTYKEY();
        key.fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        key.pid = 5;
        PROPVARIANT value = new PROPVARIANT();
        value.vt = 31;
        value.pointer = Marshal.StringToCoTaskMemUni(appId);
        try {
            store.SetValue(ref key, ref value);
            store.Commit();
        } finally {
            Marshal.FreeCoTaskMem(value.pointer);
            Marshal.ReleaseComObject(store);
        }
    }
}
'@
}
$link = $shell.CreateShortcut($shortcutPath)
$link.TargetPath = $exe
$link.WorkingDirectory = $dir
$link.IconLocation = "$exe,0"
$link.Description = 'Beast portable'
$link.Save()
[BeastShortcutAppId]::Set($shortcutPath, 'com.beast.desktop')
Write-Output "Added $shortcutPath -> $exe"
