// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace Wayfinch.Setup
{
    // Checks that decide what Deployment may move, replace or delete.
    internal sealed partial class Deployment
    {
        private const int MaximumPath = 259;

        // Released before the root is removed, and only if nothing is left.
        private sealed class Guard : IDisposable
        {
            private readonly Deployment owner;
            private readonly FileStream file;

            internal Guard(Deployment owner)
            {
                this.owner = owner;
                try
                {
                    file = new FileStream(owner.lockPath, FileMode.OpenOrCreate, FileAccess.ReadWrite,
                        FileShare.None, 1, FileOptions.DeleteOnClose);
                }
                catch (IOException error)
                {
                    if ((error.HResult & 0xffff) != 32) throw;
                    throw new IOException("Another Wayfinch setup window is working. Wait for it to finish.", error);
                }
            }

            public void Dispose()
            {
                file.Dispose();
                if (File.Exists(owner.statePath)) return;
                try
                {
                    File.Delete(owner.stateTemp);
                    Directory.Delete(owner.layout.Root);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        private IDisposable Lock()
        {
            Directory.CreateDirectory(layout.Root);
            CheckLinks();
            return new Guard(this);
        }

        private void CheckLinks()
        {
            for (DirectoryInfo path = new DirectoryInfo(layout.Root); path.Parent != null; path = path.Parent)
            {
                FileAttributes? attributes = DeploymentFiles.RefuseLink(path.FullName);
                if (attributes.HasValue && (attributes.Value & FileAttributes.Directory) == 0)
                    throw new IOException("Setup needs a folder at " + path.FullName + ", but a file is there.");
            }
            foreach (string path in new[] { layout.Current, layout.Previous, next, old }) HasDirectory(path);
            foreach (string path in new[] { layout.SetupExe, setupTemp, setupOld, statePath, stateTemp,
                lockPath }) HasFile(path);
        }

        private static bool HasDirectory(string path)
        {
            return Has(path, true);
        }

        private static bool HasFile(string path)
        {
            return Has(path, false);
        }

        private static bool Has(string path, bool directory)
        {
            FileAttributes? attributes = DeploymentFiles.RefuseLink(path);
            if (!attributes.HasValue) return false;
            if (((attributes.Value & FileAttributes.Directory) != 0) != directory) throw Unrecognized(path);
            return true;
        }

        // Previous is the longest folder name a payload file ever has. The
        // browser also writes a temporary name while it installs a module.
        private void CheckPathLengths(Release release)
        {
            int longest = "browser/wayfinch-modules/blocking.dll.".Length + 32 + ".tmp".Length;
            foreach (ReleaseFile file in release.Files) longest = Math.Max(longest, file.Path.Length);
            if (layout.Previous.Length + 1 + longest > MaximumPath)
                throw new PathTooLongException("The install folder path is too long for Wayfinch: " + layout.Root);
        }

        private static void RequireIdle(string directory)
        {
            string browser = Path.Combine(directory, "browser");
            if (!Directory.Exists(browser)) return;
            List<string> images = new List<string>();
            // Test the browser first so the usual case fails promptly.
            string main = Path.Combine(browser, "wayfinch.exe");
            if (File.Exists(main)) images.Add(main);
            images.AddRange(Directory.GetFiles(browser, "*.exe"));
            images.AddRange(Directory.GetFiles(browser, "*.dll"));
            string modules = Path.Combine(browser, "wayfinch-modules");
            if (Directory.Exists(modules)) images.AddRange(Directory.GetFiles(modules, "*.dll"));
            string setup = SetupIn(directory);
            if (File.Exists(setup)) images.Add(setup);
            foreach (string image in images)
                if (DeploymentFiles.InUse(image))
                    throw new IOException("Wayfinch is running. Close all its windows and try again. (" +
                        Path.GetFileName(image) + " is in use.)");
        }

        // Accepts missing or altered signed files, since those names are ours.
        // So are the few files an installed browser writes here. Anything else
        // could be the user's and stops the operation.
        private static void RequireKnown(string directory, Release release)
        {
            HashSet<string> files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> folders = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            files.Add("manifest.json");
            files.Add("manifest.sig");
            folders.Add("browser");
            folders.Add("browser/wayfinch-modules");
            foreach (ReleaseFile file in release.Files)
            {
                files.Add(file.Path);
                for (int slash = file.Path.LastIndexOf('/'); slash > 0; slash = file.Path.LastIndexOf('/', slash - 1))
                    folders.Add(file.Path.Substring(0, slash));
            }
            string prefix = Path.GetFullPath(directory) + Path.DirectorySeparatorChar;
            foreach (FileSystemInfo entry in DeploymentFiles.Walk(directory))
            {
                string relative = entry.FullName.Substring(prefix.Length).Replace('\\', '/');
                bool known = entry is DirectoryInfo ? folders.Contains(relative) : files.Contains(relative);
                if (!known && !(entry is DirectoryInfo))
                {
                    foreach (string module in Modules)
                        if (string.Equals(relative, "browser/wayfinch-modules/" + module + ".dll",
                            StringComparison.OrdinalIgnoreCase)) known = Matches(entry.FullName, Source(release, module));
                    known = known || InstalledRuntimeFile.Accepts(relative, entry as FileInfo);
                }
                if (!known) throw Unrecognized(entry.FullName);
            }
        }

        // Deletes only names from the signed receipt. The receipt goes last so
        // an interrupted deletion can resume.
        private static void DeletePackage(string directory)
        {
            if (!HasDirectory(directory)) return;
            string manifest = Path.Combine(directory, "manifest.json");
            string signature = Path.Combine(directory, "manifest.sig");
            if (HasFile(manifest))
            {
                Release release = Payload.Receipt(directory);
                RequireKnown(directory, release);
                List<FileSystemInfo> entries = DeploymentFiles.Walk(directory);
                entries.Reverse();
                foreach (FileSystemInfo entry in entries)
                {
                    if (entry is DirectoryInfo) DeploymentFiles.DeleteDirectory(entry.FullName);
                    else if (!SamePath(entry.FullName, manifest) && !SamePath(entry.FullName, signature))
                        DeploymentFiles.Delete(entry.FullName);
                }
                DeploymentFiles.Delete(manifest);
            }
            foreach (FileSystemInfo entry in DeploymentFiles.Walk(directory))
                if (!SamePath(entry.FullName, signature)) throw Unrecognized(entry.FullName);
            if (HasFile(signature)) DeploymentFiles.Delete(signature);
            DeploymentFiles.DeleteDirectory(directory);
        }

        private static string[] Enabled(string directory, Release release)
        {
            List<string> result = new List<string>();
            foreach (string module in Modules)
            {
                string path = ModulePath(directory, module);
                if (!HasFile(path)) continue;
                if (!Matches(path, Source(release, module))) throw Unrecognized(path);
                result.Add(module);
            }
            return result.ToArray();
        }

        private static void RequireSources(Release release, string[] enabled, string subject)
        {
            foreach (string module in enabled)
                if (Source(release, module) == null)
                    throw new InvalidOperationException(subject + " does not include " +
                        FeatureName(module) + ", which you have installed. Nothing was changed. Remove it in " +
                        "Manage Wayfinch > Shared feature files first, or choose a compatible update.");
        }

        // Uses only the signed copy in the same release.
        private static void SyncModules(string directory, Release release, string[] enabled)
        {
            foreach (string module in Modules)
            {
                string path = ModulePath(directory, module);
                bool wanted = Array.IndexOf(enabled, module) >= 0;
                if (HasFile(path))
                {
                    if (!wanted) DeploymentFiles.Delete(path);
                }
                else if (wanted)
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    DeploymentFiles.CopyVerified(Path.Combine(directory, "packages", module + ".dll"), path,
                        Source(release, module).Sha256);
                }
            }
        }

        // The folder verified in full before the rollback began writing here.
        private static void RemovePartialModules(string directory)
        {
            Release release = Payload.Receipt(directory);
            foreach (string module in Modules)
            {
                string path = ModulePath(directory, module);
                if (HasFile(path) && !Matches(path, Source(release, module))) DeploymentFiles.Delete(path);
            }
        }

        private static string ModulePath(string directory, string module)
        {
            string folder = Path.Combine(directory, "browser", "wayfinch-modules");
            HasDirectory(folder);
            return Path.Combine(folder, module + ".dll");
        }

        private static ReleaseFile Source(Release release, string module)
        {
            foreach (ReleaseFile file in release.Files)
                if (file.Path == "packages/" + module + ".dll") return file;
            return null;
        }

        private static bool Matches(string path, ReleaseFile expected)
        {
            return expected != null && new FileInfo(path).Length == expected.Size &&
                DeploymentFiles.Hash(path) == expected.Sha256;
        }

        private static string Fingerprint(Release release)
        {
            StringBuilder text = new StringBuilder();
            text.Append(release.Build.ToString(CultureInfo.InvariantCulture)).Append('\n').Append(release.Version);
            foreach (ReleaseFile file in release.Files)
                text.Append('\n').Append(file.Path).Append('\n').Append(file.Size.ToString(CultureInfo.InvariantCulture))
                    .Append('\n').Append(file.Sha256);
            return DeploymentFiles.Hash(Encoding.UTF8.GetBytes(text.ToString()));
        }

        private static bool SamePath(string left, string right)
        {
            return string.Equals(left, right, StringComparison.OrdinalIgnoreCase);
        }

        private static IOException Unrecognized(string path)
        {
            return new IOException("Setup does not recognize " + path +
                " and left it alone. Move it somewhere else and try again.");
        }

        private static void Report(Action<int, string> report, int percent, string text)
        {
            if (report != null) report(percent, text);
        }

        private static Action<int, string> Scale(Action<int, string> report, int from, int to)
        {
            if (report == null) return null;
            return delegate(int percent, string text) { report(from + (to - from) * percent / 100, text); };
        }
    }
}
