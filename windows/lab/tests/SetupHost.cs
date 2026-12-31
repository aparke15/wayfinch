// SPDX-License-Identifier: MPL-2.0
// Opens the real SetupForm with synthetic actions on a desktop that is never shown, and runs the lab's
// Setup driver beside it. Nothing here installs, registers or starts Wayfinch.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace Wayfinch.Setup
{
    internal static class SetupHost
    {
        private sealed class Fake : ISetupActions
        {
            internal Release Now, Old;
            internal bool Fail;
            private static Release Make(int build)
            {
                return new Release(build, "0.1.0." + build,
                    new ReleaseFile[] { new ReleaseFile("browser/wayfinch.exe", 1, new string('0', 64)) });
            }
            internal Fake(string scenario) { if (scenario != "Install" && scenario != "Fail") Now = Make(1); Fail = scenario == "Fail"; }
            private void Work(Action<int, string> report)
            {
                for (int i = 0; i <= 100; i += 10) { report(i, "Working"); Thread.Sleep(20); }
                if (Fail) throw new IOException("Synthetic failure");
            }
            public string Location { get { return @"C:\Sample\Wayfinch Development"; } }
            public string ProfileLocation { get { return @"C:\Sample\User Data"; } }
            public bool HasInstallation() { return Now != null || Old != null; }
            public Release Installed() { return Now; }
            public Release Previous() { return Old; }
            public Choices Options() { return new Choices(); }
            public Release Inspect(string path) { return Make(2); }
            public void Install(string path, Choices options, Action<int, string> report) { Work(report); Old = Now; Now = Make(2); }
            public void ChangeOptions(Choices options, Action<int, string> report) { throw new InvalidOperationException(); }
            public void Rollback(Action<int, string> report) { throw new InvalidOperationException(); }
            public string[] InstalledModules() { return new string[0]; }
            public void RemoveModule(string module, Action<int, string> report) { throw new InvalidOperationException(); }
            public void Uninstall(Action<int, string> report) { Work(report); Now = Old = null; }
            public bool IsDefault() { return false; }
            public void OpenDefaultApps() { throw new InvalidOperationException(); }
            public void OpenBrowser() { throw new InvalidOperationException(); }
            public string PickPackage(IWin32Window owner) { return null; }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "--form")
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new SetupForm(new Fake(args[1]), args[1] == "Uninstall" ? null : "sample.wfu",
                    args[1] == "Uninstall", null, 0));
                return 0;
            }
            // scenario, driver script, log
            string name = "WayfinchLabTest" + Process.GetCurrentProcess().Id;
            IntPtr desktop = CreateDesktop(name, null, IntPtr.Zero, 0, 0x01FF, IntPtr.Zero);
            if (desktop == IntPtr.Zero) throw new Win32Exception();
            try
            {
                ProcessInfo form = Start(name, "\"" + Application.ExecutablePath + "\" --form " + args[0]);
                ProcessInfo driver = Start(name, "powershell.exe -NoProfile -ExecutionPolicy Bypass -File \"" + args[1] +
                    "\" -Setup " + form.Id + " -Scenario " + args[0] + " -Log \"" + args[2] + "\"");
                bool finished = WaitForSingleObject(driver.Process, 60000) == 0;
                uint code;
                GetExitCodeProcess(driver.Process, out code);
                if (!finished) { TerminateProcess(driver.Process, 4); code = 4; }
                // A successful driver closes the window itself.
                bool closed = WaitForSingleObject(form.Process, args[0] == "Fail" ? 0u : 10000u) == 0;
                if (!closed) TerminateProcess(form.Process, 5);
                return code != 0 ? (int)code : closed == (args[0] != "Fail") ? 0 : 5;
            }
            finally { CloseDesktop(desktop); }
        }

        private static ProcessInfo Start(string desktop, string command)
        {
            StartupInfo start = new StartupInfo();
            start.Size = Marshal.SizeOf(typeof(StartupInfo));
            start.Desktop = desktop;
            ProcessInfo info;
            if (!CreateProcess(null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null, ref start, out info))
                throw new Win32Exception();
            return info;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StartupInfo
        {
            public int Size; public string Reserved, Desktop, Title;
            public int X, Y, Width, Height, Columns, Rows, Fill, Flags;
            public short Show, ReservedSize; public IntPtr ReservedData, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo { public IntPtr Process, Thread; public int Id, ThreadId; }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateDesktop(string name, string device, IntPtr mode, int flags, uint access, IntPtr security);
        [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcess(string file, StringBuilder command, IntPtr process, IntPtr thread, bool inherit,
            uint flags, IntPtr environment, string folder, ref StartupInfo start, out ProcessInfo info);
        [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll")] private static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    }
}
