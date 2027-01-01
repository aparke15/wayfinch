# SPDX-License-Identifier: MPL-2.0
# Desktop facts and simulated signals for test-recording.mjs. Reads one command
# per line and answers each with one line of JSON. Signals go only to windows
# of the disposable browser started by that test. Nothing here locks Windows,
# sends input or changes a setting.
param(
    [Parameter(Mandatory)][int]$BrowserProcess,
    [Parameter(Mandatory)][string]$Executable
)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class WayfinchRecordingTest {
    [StructLayout(LayoutKind.Sequential)]
    private struct LastInput { public uint Size; public uint Time; }
    private delegate bool Callback(IntPtr handle, IntPtr data);
    [DllImport("user32.dll")]
    private static extern bool GetLastInputInfo(ref LastInput info);
    [DllImport("kernel32.dll")]
    private static extern uint GetTickCount();
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(Callback callback, IntPtr data);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out int pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    private static extern int GetClassName(IntPtr handle, StringBuilder name, int count);
    [DllImport("user32.dll")]
    private static extern bool PostMessage(IntPtr handle, uint message, IntPtr w, IntPtr l);
    [DllImport("ntdll.dll")]
    private static extern int NtSuspendProcess(IntPtr process);
    [DllImport("ntdll.dll")]
    private static extern int NtResumeProcess(IntPtr process);

    public static double IdleSeconds() {
        var info = new LastInput();
        info.Size = (uint)Marshal.SizeOf(info);
        if (!GetLastInputInfo(ref info)) throw new Exception("GetLastInputInfo failed");
        return unchecked(GetTickCount() - info.Time) / 1000.0;
    }
    // The engine listens on a hidden window for WM_WTSSESSION_CHANGE. A posted
    // copy follows the same path as the one Windows sends on a real lock.
    public static int Session(Process process, int change) {
        int count = 0;
        EnumWindows((window, unused) => {
            int owner;
            GetWindowThreadProcessId(window, out owner);
            if (owner != process.Id) return true;
            var name = new StringBuilder(256);
            GetClassName(window, name, name.Capacity);
            if (name.ToString().StartsWith("Chrome_WidgetWin_") &&
                PostMessage(window, 0x02B1, (IntPtr)change, (IntPtr)process.SessionId)) ++count;
            return true;
        }, IntPtr.Zero);
        return count;
    }
    // Always resumes, so a failed test cannot leave a frozen browser behind.
    public static double Freeze(Process process, int milliseconds) {
        var watch = Stopwatch.StartNew();
        if (NtSuspendProcess(process.Handle) != 0) throw new Exception("Could not suspend the browser");
        try { System.Threading.Thread.Sleep(milliseconds); }
        finally { NtResumeProcess(process.Handle); }
        return watch.Elapsed.TotalMilliseconds;
    }
}
'@
$process = Get-Process -Id $BrowserProcess
if ($process.Path -ne (Resolve-Path -LiteralPath $Executable).Path) { throw 'Not the test browser' }
$null = $process.Handle
'{"ready":true}'
while ($null -ne ($line = [Console]::In.ReadLine())) {
    try {
        $value = switch -Regex ($line) {
            '^idle$' { [WayfinchRecordingTest]::IdleSeconds() }
            '^lock$' { [WayfinchRecordingTest]::Session($process, 7) }
            '^unlock$' { [WayfinchRecordingTest]::Session($process, 8) }
            '^freeze (\d+)$' { [WayfinchRecordingTest]::Freeze($process, [int]$Matches[1]) }
            default { throw 'Unknown command' }
        }
        ConvertTo-Json -Compress @{ value = $value }
    } catch {
        ConvertTo-Json -Compress @{ error = $_.Exception.Message }
    }
}
