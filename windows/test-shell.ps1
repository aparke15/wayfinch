# SPDX-License-Identifier: MPL-2.0
# Read the identity Windows uses for taskbar grouping and pinning. Query only
# windows belonging to the child process that test-browser.mjs just started.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable,
    [Parameter(Mandatory)][string]$ProfileDirectory
)
$ErrorActionPreference = 'Stop'
$process = Get-Process -Id $BrowserProcess
$null = $process.Handle # Keep the process ID from being reused while we read.
$path = $process.Path
if ($process.HasExited -or $path -ne (Resolve-Path -LiteralPath $Executable).ProviderPath) {
    throw 'The browser process changed'
}
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.Collections.Generic;
public static class WayfinchTestShell {
    public class Window {
        public string title, appUserModelId, relaunchDisplayName;
        public bool matchesRelaunch;
    }
    [StructLayout(LayoutKind.Sequential, Pack=4)]
    private struct Key { public Guid format; public uint id; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Variant { public ushort type, r1, r2, r3; public IntPtr value, extra; }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(ref Key key, out Variant value);
        // SetValue and Commit are left out: this script only reads.
    }
    private delegate bool Callback(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr handle, StringBuilder name, int count);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr handle, StringBuilder title, int count);
    [DllImport("shell32.dll", PreserveSig=false)]
    private static extern void SHGetPropertyStoreForWindow(IntPtr handle, ref Guid iid, out IPropertyStore store);
    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref Variant value);

    // PKEY_AppUserModel_*: 2 = RelaunchCommand, 4 = RelaunchDisplayNameResource, 5 = ID
    private static string Read(IPropertyStore store, uint id) {
        var key = new Key { format = new Guid("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3"), id = id };
        Variant value;
        store.GetValue(ref key, out value);
        try {
            if (value.type == 0) return null; // VT_EMPTY
            if (value.type != 31) throw new InvalidOperationException("Unexpected property type " + value.type);
            return Marshal.PtrToStringUni(value.value); // VT_LPWSTR
        } finally { PropVariantClear(ref value); }
    }
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    private static extern IntPtr CommandLineToArgvW(string line, out int count);
    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    // Avoid returning command lines or profile paths to the test log.
    private static bool Matches(string line, string exe, string profile) {
        if (String.IsNullOrEmpty(line)) return false;
        var expected = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
            "--user-data-dir=" + System.IO.Path.GetDirectoryName(profile),
            "--profile-directory=" + System.IO.Path.GetFileName(profile),
            "--no-first-run", "--no-default-browser-check"
        };
        int count;
        var args = CommandLineToArgvW(line, out count);
        if (args == IntPtr.Zero) return false;
        try {
            if (count != expected.Count + 1) return false;
            for (int i = 0; i < count; ++i) {
                var value = Marshal.PtrToStringUni(Marshal.ReadIntPtr(args, i * IntPtr.Size));
                if (i == 0 ? !exe.Equals(value, StringComparison.OrdinalIgnoreCase)
                           : !expected.Remove(value)) return false;
            }
            return expected.Count == 0;
        } finally { LocalFree(args); }
    }
    public static Window[] Get(int pid, string exe, string profile) {
        var handles = new List<IntPtr>();
        EnumWindows((handle, unused) => {
            int owner;
            GetWindowThreadProcessId(handle, out owner);
            var name = new StringBuilder(256);
            if (owner == pid && GetClassName(handle, name, name.Capacity) > 0 &&
                name.ToString() == "Chrome_WidgetWin_1") handles.Add(handle);
            return true;
        }, IntPtr.Zero);
        var windows = new List<Window>();
        foreach (var handle in handles) {
            var title = new StringBuilder(1024);
            GetWindowText(handle, title, title.Capacity);
            var iid = typeof(IPropertyStore).GUID;
            IPropertyStore store;
            SHGetPropertyStoreForWindow(handle, ref iid, out store);
            try {
                windows.Add(new Window {
                    title = title.ToString(),
                    appUserModelId = Read(store, 5),
                    relaunchDisplayName = Read(store, 4),
                    matchesRelaunch = Matches(Read(store, 2), exe, profile)
                });
            } finally { Marshal.ReleaseComObject(store); }
        }
        return windows.ToArray();
    }
}
'@
$version = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($path)
$json = [ordered]@{
    imageName = [System.IO.Path]::GetFileName($path)
    fileDescription = $version.FileDescription
    productName = $version.ProductName
    windows = @([WayfinchTestShell]::Get($BrowserProcess, $path, (Resolve-Path -LiteralPath $ProfileDirectory).ProviderPath))
} | ConvertTo-Json -Compress -Depth 3
# Windows PowerShell pipes text in the OEM code page. Escapes survive it.
[regex]::Replace($json, '[^\x00-\x7F]', { param($match) '\u{0:x4}' -f [int]$match.Value[0] })
