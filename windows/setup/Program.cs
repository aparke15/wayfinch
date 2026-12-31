// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace Wayfinch.Setup
{
    internal static class Program
    {
        internal const int Success = 0;
        internal const int Failure = 1;
        internal const int Usage = 2;
        internal const int Busy = 3;

        internal const string CopyPrefix = "WayfinchSetup-";
        internal const string CopyName = "WayfinchSetup.exe";
        private const string PackageName = "Wayfinch.wfu";
        private const long MaximumSetupSize = 64L * 1024 * 1024;
        private const string InstanceName = "Local\\Wayfinch.Development.Setup";

        internal enum Mode { Install, Manage, Uninstall, Defaults, Verify }

        internal sealed class Request
        {
            internal readonly Mode Mode;
            internal readonly string Package;

            internal Request(Mode mode, string package)
            {
                Mode = mode;
                Package = package;
            }
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool headless = args.Length > 0 && args[0] == "--verify";
            try
            {
                if (!Native.SetDefaultDllDirectories(Native.SearchSystem32)) throw new Win32Exception();
                Request request;
                try
                {
                    request = Parse(args);
                }
                catch (ArgumentException error)
                {
                    if (headless) Print(error.Message, true);
                    else Show(error.Message, MessageBoxIcon.Warning);
                    return Usage;
                }
                if (request.Mode == Mode.Verify)
                {
                    Release release = VerifyPackage(request.Package);
                    Print("Valid Wayfinch package " + release.Version + " (build " + release.Build + ")", false);
                    return Success;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
                Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e)
                {
                    Show(e.Exception.Message, MessageBoxIcon.Error);
                };
                return Run(request);
            }
            catch (Exception error)
            {
                if (headless) Print(error.Message, true);
                else Show(error.Message, MessageBoxIcon.Error);
                return Failure;
            }
        }

        // Every accepted form either opens a window that asks first or changes nothing.
        internal static Request Parse(string[] args)
        {
            if (args.Length == 0) return new Request(Mode.Install, null);
            if (args.Length == 1)
            {
                switch (args[0])
                {
                    case "--manage": return new Request(Mode.Manage, null);
                    case "--uninstall": return new Request(Mode.Uninstall, null);
                    case "--defaults": return new Request(Mode.Defaults, null);
                }
                if (!args[0].StartsWith("-", StringComparison.Ordinal))
                    return new Request(Mode.Install, PackagePath(args[0]));
            }
            if (args.Length == 2 && args[0] == "--verify")
                return new Request(Mode.Verify, PackagePath(args[1]));
            throw new ArgumentException(
                "Unrecognised options. Use --manage, --uninstall, --defaults, --verify <package.wfu>, or the path of one .wfu package.");
        }

        private static string PackagePath(string value)
        {
            string path;
            try
            {
                if (string.IsNullOrWhiteSpace(value)) throw new ArgumentException();
                path = Path.GetFullPath(value);
            }
            catch (Exception error)
            {
                if (error is ArgumentException || error is NotSupportedException || error is IOException)
                    throw new ArgumentException("The package path is not valid.");
                throw;
            }
            if (path.StartsWith("\\\\?\\", StringComparison.Ordinal) ||
                path.StartsWith("\\\\.\\", StringComparison.Ordinal))
                throw new ArgumentException("Device paths are not accepted.");
            if (!string.Equals(Path.GetExtension(path), ".wfu", StringComparison.OrdinalIgnoreCase))
                throw new ArgumentException("Choose a Wayfinch package ending in .wfu.");
            if (!File.Exists(path)) throw new ArgumentException("The Wayfinch package was not found.");
            return path;
        }

        private static int Run(Request request)
        {
            RefuseElevation();
            ResetEnvironment();
            // Do not keep the install folder, or whatever folder setup was started from, in use.
            Environment.CurrentDirectory = Environment.SystemDirectory;

            InstallLayout layout = UserLayout();
            string local = KnownFolder(Environment.SpecialFolder.LocalApplicationData);
            string self = SelfPath();

            // An open handle without write or delete sharing stops setup being swapped while it runs.
            using (FileStream pinned = OpenShared(self))
            {
                bool installed = SameFile(pinned, layout.SetupExe);
                if (request.Mode == Mode.Defaults)
                {
                    OpenDefaults(layout, self, installed);
                    return Success;
                }

                string temporary = Path.Combine(local, "Temp");
                // Even a second launch must leave the installed EXE free for
                // replacement. Only the temporary copy waits or shows dialogs.
                if (installed)
                {
                    using (Process copy = Handoff(pinned, temporary, Arguments(request)))
                        Native.AllowSetForegroundWindow(copy.Id);
                    return Success;
                }

                using (Mutex instance = new Mutex(false, InstanceName))
                {
                    if (!Acquire(instance, 3000)) return AlreadyOpen();
                    try
                    {
                        RemoveStaleCopies(temporary);

                        string package = request.Package;
                        if (request.Mode == Mode.Install && package == null)
                        {
                            string beside = Path.Combine(Path.GetDirectoryName(self), PackageName);
                            if (File.Exists(beside)) package = beside;
                        }
                        Deployment deployment = new Deployment(layout, new WindowsShell(), self);
                        using (SetupForm form = new SetupForm(layout, deployment, package,
                            request.Mode == Mode.Uninstall))
                            Application.Run(form);
                        return Success;
                    }
                    finally
                    {
                        instance.ReleaseMutex();
                    }
                }
            }
        }

        private static int AlreadyOpen()
        {
            Show("Wayfinch Setup is already open. Finish or close that window first.", MessageBoxIcon.Information);
            return Busy;
        }

        private static bool Acquire(Mutex mutex, int milliseconds)
        {
            try { return mutex.WaitOne(milliseconds); }
            catch (AbandonedMutexException) { return true; }
        }

        private static void OpenDefaults(InstallLayout layout, string self, bool installed)
        {
            if (!installed)
                throw new InvalidOperationException("Default app settings can only be opened from an installed copy of Wayfinch.");
            Deployment deployment = new Deployment(layout, new WindowsShell(), self);
            if (deployment.Installed() == null)
                throw new InvalidOperationException("Wayfinch is not installed.");
            if (!deployment.Options().Register)
                throw new InvalidOperationException("Wayfinch is not registered with Windows. Open Wayfinch Setup to register it first.");
            WindowsShell.OpenDefaultApps();
        }

        // SetupForm calls this only after the user has confirmed.
        internal static void Uninstall(Deployment deployment, InstallLayout layout, Action<int, string> report)
        {
            if (deployment == null) throw new ArgumentNullException("deployment");
            if (layout == null) throw new ArgumentNullException("layout");
            RequireSeparateCopy(layout, SelfPath(), 10000);
            deployment.Uninstall(report);
        }

        // The installed setup cannot remove itself, so removal must run from another file, and
        // the installed one must have exited.
        internal static void RequireSeparateCopy(InstallLayout layout, string running, int milliseconds)
        {
            string root = layout.Root.TrimEnd('\\') + "\\";
            bool inside = Path.GetFullPath(running).StartsWith(root, StringComparison.OrdinalIgnoreCase);
            if (!inside)
                using (FileStream stream = OpenShared(running))
                    inside = SameFile(stream, layout.SetupExe);
            if (inside)
                throw new InvalidOperationException("Close this window and uninstall Wayfinch from Windows Settings.");

            Stopwatch elapsed = Stopwatch.StartNew();
            while (IsRunning(layout.SetupExe))
            {
                if (elapsed.ElapsedMilliseconds >= milliseconds)
                    throw new IOException("Another copy of Wayfinch Setup is still in use. Close it and try again.");
                Thread.Sleep(100);
            }
        }

        // Windows refuses write access to a running image. Nothing is written.
        private static bool IsRunning(string path)
        {
            try
            {
                using (new FileStream(path, FileMode.Open, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) { }
                return false;
            }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
            catch (IOException error)
            {
                if ((error.HResult & 0xffff) == 32) return true;
                throw;
            }
        }

        internal static Release VerifyPackage(string package)
        {
            // Holding the file open keeps the inspected and hashed bytes the same.
            using (FileStream stream = OpenShared(package))
            {
                Release release = Payload.Inspect(package);
                using (ZipArchive archive = new ZipArchive(stream, ZipArchiveMode.Read))
                {
                    foreach (ReleaseFile file in release.Files)
                    {
                        ZipArchiveEntry entry = archive.GetEntry(file.Path);
                        if (entry == null || entry.Length != file.Size || !Matches(entry, file))
                            throw new InvalidDataException("The package contents do not match its signed manifest: " + file.Path);
                    }
                }
                return release;
            }
        }

        private static bool Matches(ZipArchiveEntry entry, ReleaseFile file)
        {
            using (Stream input = entry.Open())
            using (SHA256 hash = SHA256.Create())
            {
                byte[] buffer = new byte[81920];
                long total = 0;
                int count;
                while ((count = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    total += count;
                    if (total > file.Size) return false;
                    hash.TransformBlock(buffer, 0, count, null, 0);
                }
                hash.TransformFinalBlock(buffer, 0, 0);
                return total == file.Size && Hex(hash.Hash) == file.Sha256;
            }
        }

        // Copies the running installed setup to a new private folder, checks it and starts it. The
        // copy gets no special authority: it parses the same options and shows the same prompts.
        internal static Process Handoff(FileStream source, string temporary, string arguments)
        {
            if (source.Length <= 0 || source.Length > MaximumSetupSize)
                throw new InvalidDataException("The installed Wayfinch Setup has an unexpected size.");
            Directory.CreateDirectory(temporary);
            string folder = Path.Combine(temporary, CopyPrefix + Guid.NewGuid().ToString("N"));
            string target = Path.Combine(folder, CopyName);
            if (Directory.Exists(folder) || File.Exists(folder))
                throw new IOException("Could not create a private folder for Wayfinch Setup.");
            Directory.CreateDirectory(folder, PrivateAccess());
            try
            {
                if (IsLink(folder) || Directory.GetFileSystemEntries(folder).Length != 0)
                    throw new IOException("The private folder for Wayfinch Setup is not safe to use.");
                source.Position = 0;
                using (FileStream output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    source.CopyTo(output);
                    output.Flush(true);
                }
                // This handle keeps the checked bytes in place until Windows has mapped them.
                using (FileStream copy = OpenShared(target))
                {
                    if (copy.Length != source.Length || Hash(copy) != Hash(source))
                        throw new InvalidDataException("The temporary copy of Wayfinch Setup could not be verified.");
                    ProcessStartInfo start = new ProcessStartInfo(target, arguments);
                    start.UseShellExecute = false;
                    start.WorkingDirectory = Environment.SystemDirectory;
                    Process process = Process.Start(start);
                    if (process == null) throw new InvalidOperationException("Wayfinch Setup could not be started.");
                    return process;
                }
            }
            catch
            {
                RemoveCopy(folder);
                throw;
            }
        }

        internal static string Arguments(Request request)
        {
            switch (request.Mode)
            {
                case Mode.Uninstall: return "--uninstall";
                case Mode.Manage: return "--manage";
                case Mode.Install:
                    // A validated path contains no quotes and ends in .wfu, so quoting is unambiguous.
                    return request.Package == null ? "--manage" : "\"" + request.Package + "\"";
                default: throw new ArgumentException("This option cannot be handed off.");
            }
        }

        private static DirectorySecurity PrivateAccess()
        {
            DirectorySecurity security = new DirectorySecurity();
            security.SetAccessRuleProtection(true, false);
            SecurityIdentifier user;
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) user = identity.User;
            foreach (SecurityIdentifier sid in new[] { user, new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null) })
                security.AddAccessRule(new FileSystemAccessRule(sid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
            return security;
        }

        // A running copy cannot delete itself, so the next launch clears it.
        internal static void RemoveStaleCopies(string temporary)
        {
            string[] folders;
            try { folders = Directory.GetDirectories(temporary, CopyPrefix + "*"); }
            catch (IOException) { return; }
            catch (UnauthorizedAccessException) { return; }
            foreach (string folder in folders) RemoveCopy(folder);
        }

        // Deletes only a folder with our exact naming that holds nothing but one setup file.
        // Neither step recurses, and a copy still running refuses deletion.
        private static void RemoveCopy(string folder)
        {
            try
            {
                string name = Path.GetFileName(folder);
                Guid id;
                if (!name.StartsWith(CopyPrefix, StringComparison.Ordinal) ||
                    !Guid.TryParseExact(name.Substring(CopyPrefix.Length), "N", out id) || IsLink(folder)) return;
                string[] entries = Directory.GetFileSystemEntries(folder);
                if (entries.Length > 1) return;
                if (entries.Length == 1)
                {
                    if (Path.GetFileName(entries[0]) != CopyName || IsLink(entries[0]) ||
                        Directory.Exists(entries[0])) return;
                    File.Delete(entries[0]);
                }
                Directory.Delete(folder, false);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private static bool IsLink(string path)
        {
            return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0;
        }

        private static InstallLayout UserLayout()
        {
            string local = KnownFolder(Environment.SpecialFolder.LocalApplicationData);
            if (local.StartsWith("\\\\", StringComparison.Ordinal) ||
                new DriveInfo(Path.GetPathRoot(local)).DriveType != DriveType.Fixed)
                throw new InvalidOperationException("Wayfinch needs a local application data folder on this computer.");
            return new InstallLayout(Path.Combine(local, "Programs", InstallLayout.DisplayName),
                KnownFolder(Environment.SpecialFolder.Programs),
                KnownFolder(Environment.SpecialFolder.DesktopDirectory));
        }

        private static string KnownFolder(Environment.SpecialFolder folder)
        {
            return CheckedFolder(Environment.GetFolderPath(folder, Environment.SpecialFolderOption.None), folder.ToString());
        }

        internal static string CheckedFolder(string path, string name)
        {
            // An empty result would otherwise turn into a path relative to the current folder.
            bool rooted = !string.IsNullOrEmpty(path) &&
                ((path.Length > 3 && path[1] == ':' && path[2] == '\\') ||
                 path.StartsWith("\\\\", StringComparison.Ordinal));
            if (!rooted || !Directory.Exists(path))
                throw new InvalidOperationException("Windows did not provide the required folder: " + name + ".");
            return Path.GetFullPath(path);
        }

        // Windows expands known folders from USERPROFILE and similar variables, which the
        // launching process controls. Replace them with the values Windows holds for this user.
        internal static void ResetEnvironment()
        {
            Dictionary<string, string> trusted = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                IntPtr block;
                if (!Native.CreateEnvironmentBlock(out block, identity.Token, false)) throw new Win32Exception();
                try
                {
                    IntPtr next = block;
                    string entry;
                    while ((entry = Marshal.PtrToStringUni(next)).Length != 0)
                    {
                        int split = entry.IndexOf('=', 1);
                        if (entry[0] != '=' && split > 0) trusted[entry.Substring(0, split)] = entry.Substring(split + 1);
                        next = IntPtr.Add(next, (entry.Length + 1) * 2);
                    }
                }
                finally
                {
                    Native.DestroyEnvironmentBlock(block);
                }
            }
            if (!trusted.ContainsKey("USERPROFILE"))
                throw new InvalidOperationException("Windows did not provide this user's profile folder.");
            foreach (string name in new List<string>(EnvironmentNames()))
                if (!trusted.ContainsKey(name)) Environment.SetEnvironmentVariable(name, null);
            foreach (KeyValuePair<string, string> item in trusted)
                Environment.SetEnvironmentVariable(item.Key, item.Value);
        }

        private static IEnumerable<string> EnvironmentNames()
        {
            foreach (object key in Environment.GetEnvironmentVariables().Keys)
            {
                string name = (string)key;
                if (name.Length != 0 && name[0] != '=') yield return name;
            }
        }

        // A UAC-elevated setup may belong to a different account and would leave files the
        // user cannot update. Accounts without a split token are unaffected.
        private static void RefuseElevation()
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent())
            {
                int type, length;
                if (!Native.GetTokenInformation(identity.Token, Native.TokenElevationType, out type, 4, out length))
                    throw new Win32Exception();
                if (type == Native.TokenElevationTypeFull)
                    throw new InvalidOperationException("Run Wayfinch Setup normally, not as administrator.");
            }
        }

        private static string SelfPath()
        {
            return Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
        }

        internal static FileStream OpenShared(string path)
        {
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        }

        // Compares file identity, so short names, links and letter case make no difference.
        internal static bool SameFile(FileStream open, string path)
        {
            try
            {
                using (FileStream other = new FileStream(path, FileMode.Open, FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete))
                {
                    Native.FileInformation a, b;
                    if (!Native.GetFileInformationByHandle(open.SafeFileHandle, out a) ||
                        !Native.GetFileInformationByHandle(other.SafeFileHandle, out b)) throw new Win32Exception();
                    return a.Volume == b.Volume && a.IndexHigh == b.IndexHigh && a.IndexLow == b.IndexLow;
                }
            }
            catch (FileNotFoundException) { return false; }
            catch (DirectoryNotFoundException) { return false; }
        }

        private static string Hash(FileStream stream)
        {
            stream.Position = 0;
            using (SHA256 hash = SHA256.Create()) return Hex(hash.ComputeHash(stream));
        }

        private static string Hex(byte[] bytes)
        {
            StringBuilder text = new StringBuilder(bytes.Length * 2);
            foreach (byte value in bytes) text.Append(value.ToString("x2"));
            return text.ToString();
        }

        private static void Show(string message, MessageBoxIcon icon)
        {
            MessageBox.Show(message, "Wayfinch Setup", MessageBoxButtons.OK, icon);
        }

        private static void Print(string message, bool error)
        {
            // Without redirected output there is nowhere to write; the exit status still answers.
            try { (error ? Console.Error : Console.Out).WriteLine(message); }
            catch (IOException) { }
        }

        private static class Native
        {
            internal const uint SearchSystem32 = 0x800;
            internal const int TokenElevationType = 18;
            internal const int TokenElevationTypeFull = 2;

            [StructLayout(LayoutKind.Sequential)]
            internal struct FileInformation
            {
                internal uint Attributes;
                internal System.Runtime.InteropServices.ComTypes.FILETIME Created;
                internal System.Runtime.InteropServices.ComTypes.FILETIME Accessed;
                internal System.Runtime.InteropServices.ComTypes.FILETIME Written;
                internal uint Volume;
                internal uint SizeHigh;
                internal uint SizeLow;
                internal uint Links;
                internal uint IndexHigh;
                internal uint IndexLow;
            }

            [DllImport("kernel32.dll", SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool SetDefaultDllDirectories(uint flags);

            [DllImport("kernel32.dll", SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool GetFileInformationByHandle(
                Microsoft.Win32.SafeHandles.SafeFileHandle file, out FileInformation information);

            [DllImport("advapi32.dll", SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool GetTokenInformation(
                IntPtr token, int kind, out int value, int size, out int length);

            [DllImport("userenv.dll", SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool CreateEnvironmentBlock(
                out IntPtr block, IntPtr token, [MarshalAs(UnmanagedType.Bool)] bool inherit);

            [DllImport("userenv.dll", SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool DestroyEnvironmentBlock(IntPtr block);

            [DllImport("user32.dll")]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool AllowSetForegroundWindow(int process);
        }
    }
}
