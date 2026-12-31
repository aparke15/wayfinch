// SPDX-License-Identifier: MPL-2.0
using System;
using System.IO;

namespace Wayfinch.Setup
{
    internal sealed class InstallLayout
    {
        internal const string Product = "Wayfinch.Development";
        internal const string DisplayName = "Wayfinch Development";
        internal readonly string Root;
        internal readonly string Programs;
        internal readonly string Desktop;

        internal InstallLayout(string root, string programs, string desktop)
        {
            Root = Path.GetFullPath(root);
            Programs = Path.GetFullPath(programs);
            Desktop = Path.GetFullPath(desktop);
        }

        internal string Current { get { return Path.Combine(Root, "Current"); } }
        internal string Previous { get { return Path.Combine(Root, "Previous"); } }
        internal string BrowserDir { get { return Path.Combine(Current, "browser"); } }
        internal string BrowserExe { get { return Path.Combine(BrowserDir, "wayfinch.exe"); } }
        internal string SetupExe { get { return Path.Combine(Root, "WayfinchSetup.exe"); } }
    }

    internal sealed class Release
    {
        internal readonly int Build;
        internal readonly string Version;
        internal readonly ReleaseFile[] Files;

        internal Release(int build, string version, ReleaseFile[] files)
        {
            Build = build;
            Version = version;
            Files = files;
        }
    }

    internal sealed class ReleaseFile
    {
        internal readonly string Path;
        internal readonly long Size;
        internal readonly string Sha256;

        internal ReleaseFile(string path, long size, string sha256)
        {
            Path = path;
            Size = size;
            Sha256 = sha256;
        }
    }

    internal sealed class Choices
    {
        internal bool StartMenu { get; set; }
        internal bool Desktop { get; set; }
        internal bool Register { get; set; }

        internal Choices()
        {
            StartMenu = true;
            Register = true;
        }
    }

    internal interface IShellIntegration
    {
        void Apply(InstallLayout layout, Release release, Choices choices);
        void Remove(InstallLayout layout);
    }

    // A partial undo still needs the deployment journal to restore registration.
    internal sealed class ShellRollbackException : InvalidOperationException
    {
        internal ShellRollbackException(string message, Exception inner) : base(message, inner) { }
    }

    // The signed receipt of Current or Previous is missing or invalid. Setup then
    // cannot tell which files are its own. A file that is only busy is not this.
    internal sealed class ReceiptException : IOException
    {
        internal ReceiptException(string message, Exception inner) : base(message, inner) { }
    }

    // Only the installed browser can produce these. The package allowlist never
    // admits them, and a new version never inherits them from the old one.
    internal static class InstalledRuntimeFile
    {
        private const string Blocking = "browser/wayfinch-modules/blocking.dll.";
        private const string Recall = "browser/wayfinch-modules/recall.dll.";

        internal static bool Accepts(string relative, FileInfo file)
        {
            if (file == null || (file.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                return false;
            if (relative == "browser/debug.log") return file.Length <= 16 * 1024 * 1024;
            int start;
            if (relative.StartsWith(Blocking, StringComparison.Ordinal)) start = Blocking.Length;
            else if (relative.StartsWith(Recall, StringComparison.Ordinal)) start = Recall.Length;
            else return false;
            if (relative.Length != start + 32 + 4 || !relative.EndsWith(".tmp", StringComparison.Ordinal))
                return false;
            for (int i = start; i < start + 32; i++)
            {
                char c = relative[i];
                if (!(c >= '0' && c <= '9') && !(c >= 'a' && c <= 'f')) return false;
            }
            return file.Length <= 64 * 1024 * 1024;
        }
    }
}
