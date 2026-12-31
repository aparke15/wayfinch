// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;

namespace Wayfinch.Setup
{
    // Registers the installed browser for the current user. Windows and the user
    // choose the default browser. Nothing here writes that choice.
    internal sealed class WindowsShell : IShellIntegration
    {
        internal const string AppId = InstallLayout.Product;
        // Keeps maintenance windows out of the browser's taskbar group.
        internal const string SetupAppId = InstallLayout.Product + ".Setup";
        internal const string ProgId = "WayfinchDevelopmentHTML";
        internal const string Marker = "WayfinchInstall";
        internal const string CreatedKeys = "WayfinchCreatedKeys";

        private const string Name = InstallLayout.DisplayName;
        private const string About = "Browse the web with Wayfinch Development.";
        private const string Switches = "--no-first-run --no-default-browser-check";
        private const string Classes = @"Software\Classes\";
        private const string Clients = @"Software\Clients\StartMenuInternet";
        private const string AppPaths = @"Software\Microsoft\Windows\CurrentVersion\App Paths";
        private const string Uninstalls = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
        internal const string Registered = @"Software\RegisteredApplications";
        internal const string ClassKey = Classes + ProgId;
        internal const string ClientKey = Clients + @"\" + Name;
        internal const string AppPathKey = AppPaths + @"\wayfinch.exe";
        internal const string UninstallKey = Uninstalls + @"\" + InstallLayout.Product;

        // Keys other programs share. Setup removes one only if it created the key
        // and the key is empty. The recorded list is checked against this one.
        private static readonly string[] SharedKeys = {
            Uninstalls, AppPaths, Registered, @"Software\Clients", Clients,
            Classes + ".htm", Classes + @".htm\OpenWithProgids",
            Classes + ".html", Classes + @".html\OpenWithProgids"
        };

        private readonly IShellStore store;
        private readonly Action notify;

        internal WindowsShell() : this(RegistryShellStore.CurrentUser(), WindowsShellNative.NotifyAssociations) { }

        // For tests, which supply their own store.
        internal WindowsShell(IShellStore store, Action notify)
        {
            if (store == null) throw new ArgumentNullException("store");
            this.store = store;
            this.notify = notify;
        }

        public void Apply(InstallLayout layout, Release release, Choices choices)
        {
            if (layout == null) throw new ArgumentNullException("layout");
            if (release == null) throw new ArgumentNullException("release");
            if (choices == null) throw new ArgumentNullException("choices");
            Tree uninstall = UninstallTree(layout, release);
            Tree[] browser = BrowserTrees(layout);
            Entry[] shared = SharedEntries();
            Shortcut[] shortcuts = Shortcuts(layout, choices);

            // Find conflicts before changing anything.
            RequireAvailable(uninstall, layout);
            if (choices.Register)
            {
                foreach (Tree tree in browser) RequireAvailable(tree, layout);
                foreach (Entry entry in shared)
                {
                    ShellValue found = store.Read(entry.Path, entry.Name);
                    if (found != null && !OwnsShared(entry, found)) throw Conflict(entry.Path);
                }
            }
            foreach (Shortcut shortcut in shortcuts)
                if (shortcut.Wanted && Present(shortcut.Path) && !Owns(shortcut))
                    throw new InvalidOperationException(
                        "A different file already uses the shortcut name \"" + Path.GetFileName(shortcut.Path) +
                        "\". Move or rename it, then try again.");

            List<string> claimed = OwnedRoots(layout, uninstall, browser);
            List<string> created = RecordedKeys(layout);
            foreach (string key in SharedKeys)
                if ((choices.Register || key == Uninstalls) && !store.Exists(key) && !created.Contains(key))
                    created.Add(key);

            Transact(layout, claimed, created, delegate(ShellJournal journal)
            {
                // The marker goes first so an interrupted run can be repeated.
                claimed.Add(uninstall.Root);
                journal.Write(uninstall.Root, Marker, Owner(layout));
                WriteCreated(journal, created);
                WriteTree(journal, uninstall);
                if (choices.Register)
                    foreach (Tree tree in browser)
                    {
                        claimed.Add(tree.Root);
                        journal.Write(tree.Root, Marker, Owner(layout));
                        WriteTree(journal, tree);
                    }
                foreach (Shortcut shortcut in shortcuts)
                    if (shortcut.Wanted) WriteShortcut(journal, shortcut);
                    else RemoveShortcut(journal, shortcut);
                if (choices.Register)
                    foreach (Entry entry in shared)
                    {
                        // Windows and other programs also use REG_NONE here.
                        if (store.Read(entry.Path, entry.Name) == null)
                            journal.Write(entry.Path, entry.Name, entry.Value);
                    }
                else
                {
                    RemoveBrowser(journal, layout, browser, shared);
                    PruneShared(journal, created);
                    created.RemoveAll(delegate(string key) { return !store.Exists(key); });
                    WriteCreated(journal, created);
                }
            });
        }

        public void Remove(InstallLayout layout)
        {
            if (layout == null) throw new ArgumentNullException("layout");
            Tree uninstall = UninstallTree(layout, null);
            Tree[] browser = BrowserTrees(layout);
            List<string> created = RecordedKeys(layout);
            Transact(layout, OwnedRoots(layout, uninstall, browser), created, delegate(ShellJournal journal)
            {
                RemoveBrowser(journal, layout, browser, SharedEntries());
                foreach (Shortcut shortcut in Shortcuts(layout, new Choices())) RemoveShortcut(journal, shortcut);
                // The uninstall entry goes last, so an interrupted uninstall can be started
                // again from Windows. It also holds the list of created keys.
                bool createdParent = created.Remove(Uninstalls);
                PruneShared(journal, created);
                if (Owns(uninstall, layout)) RemoveTree(journal, uninstall);
                if (createdParent) RemoveEmptyKey(journal, Uninstalls);
            });
        }

        // Opens the Windows page where the user can choose defaults. Older Windows
        // versions ignore the app name and show the general page.
        internal static void OpenDefaultApps()
        {
            ShellValue registered;
            using (Microsoft.Win32.RegistryKey user = Microsoft.Win32.RegistryKey.OpenBaseKey(
                       Microsoft.Win32.RegistryHive.CurrentUser, Microsoft.Win32.RegistryView.Registry64))
                registered = new RegistryShellStore(user).Read(Registered, Name);
            ProcessStartInfo start = new ProcessStartInfo(DefaultAppsAddress(registered != null));
            start.UseShellExecute = true;
            using (Process.Start(start)) { }
        }

        internal static string DefaultAppsAddress(bool registered)
        {
            return "ms-settings:defaultapps" +
                (registered ? "?registeredAppUser=" + Uri.EscapeDataString(Name) : "");
        }

        internal static bool IsDefault(InstallLayout layout)
        {
            try
            {
                using (Microsoft.Win32.RegistryKey user = Microsoft.Win32.RegistryKey.OpenBaseKey(
                           Microsoft.Win32.RegistryHive.CurrentUser, Microsoft.Win32.RegistryView.Registry64))
                    return IsDefault(layout, new RegistryShellStore(user), WindowsShellNative.DefaultForScheme);
            }
            catch (Exception) { return false; } // Status text only. Unknown is not a claim.
        }

        internal static bool IsDefault(InstallLayout layout, IShellStore store, Func<string, string> current)
        {
            if (!Owns(store, ClassKey, layout) ||
                !SameText(store.Read(ClassKey + @"\shell\open\command", ""), OpenCommand(layout)))
                return false;
            foreach (string scheme in new string[] { "http", "https" })
                if (!string.Equals(current(scheme), ProgId, StringComparison.OrdinalIgnoreCase)) return false;
            return true;
        }

        // claimed lists the keys that carry this installation's marker before or
        // during the change. created lists the shared keys that setup made.
        private void Transact(InstallLayout layout, List<string> claimed, List<string> created,
                              Action<ShellJournal> change)
        {
            string[] recorded = created.ToArray(); // The change may shorten the list.
            ShellJournal journal = new ShellJournal(store);
            try { change(journal); }
            catch (Exception error)
            {
                List<Exception> failures = journal.Rollback();
                if (failures.Count == 0) throw;
                failures.Insert(0, error);
                KeepOwnership(layout, claimed, recorded, failures);
                throw new ShellRollbackException(
                    "Windows registration failed and some changes could not be undone.",
                    new AggregateException(failures));
            }
            // The change is complete. A failed refresh must not report otherwise.
            try { if (notify != null) notify(); }
            catch (Exception) { }
        }

        // After an incomplete undo, leftovers without a marker would look foreign:
        // recovery could neither remove nor replace them.
        private void KeepOwnership(InstallLayout layout, List<string> claimed, string[] recorded,
                                   List<Exception> failures)
        {
            foreach (string root in claimed)
                try
                {
                    if (store.Read(root, Marker) == null) store.Write(root, Marker, Owner(layout));
                }
                catch (Exception error) { failures.Add(error); }
            try
            {
                if (!Owns(store, UninstallKey, layout)) return;
                List<string> keys = RecordedKeys(layout);
                int known = keys.Count;
                foreach (string key in recorded)
                    if (!keys.Contains(key) && store.Exists(key)) keys.Add(key);
                if (keys.Count != known)
                    store.Write(UninstallKey, CreatedKeys, ShellValue.List(keys.ToArray()));
            }
            catch (Exception error) { failures.Add(error); }
        }

        // ---- Registry ----

        private sealed class Entry
        {
            internal readonly string Path, Name;
            internal readonly ShellValue Value;
            internal Entry(string path, string name, ShellValue value) { Path = path; Name = name; Value = value; }
        }

        // A key that belongs to Wayfinch alone. Keep retired value names in later
        // versions' trees so that removal still recognizes them.
        private sealed class Tree
        {
            internal readonly string Root;
            internal readonly List<Entry> Entries = new List<Entry>();
            internal Tree(string root) { Root = root; }
            internal Tree Text(string sub, string name, string value)
            {
                return Add(sub, name, ShellValue.Text(value));
            }
            internal Tree Add(string sub, string name, ShellValue value)
            {
                Entries.Add(new Entry(sub.Length == 0 ? Root : Root + @"\" + sub, name, value));
                return this;
            }
        }

        private static string Quote(string path) { return "\"" + path + "\""; }

        private static string RootPath(InstallLayout layout) { return layout.Root.TrimEnd('\\'); }

        private static ShellValue Owner(InstallLayout layout)
        {
            return ShellValue.Text(InstallLayout.Product + "|" + RootPath(layout));
        }

        private static ShellValue OpenCommand(InstallLayout layout)
        {
            return ShellValue.Text(Quote(layout.BrowserExe) + " " + Switches + " -- \"%1\"");
        }

        // Without a release this only lists the names to remove.
        private static Tree UninstallTree(InstallLayout layout, Release release)
        {
            long bytes = 0;
            string version = "";
            if (release != null)
            {
                version = release.Version;
                foreach (ReleaseFile file in release.Files) bytes += file.Size;
            }
            return new Tree(UninstallKey)
                .Text("", "DisplayName", Name)
                .Text("", "DisplayVersion", version)
                .Text("", "Publisher", "Wayfinch")
                .Text("", "DisplayIcon", layout.BrowserExe + ",0")
                .Text("", "InstallLocation", RootPath(layout))
                .Text("", "UninstallString", Quote(layout.SetupExe) + " --uninstall")
                .Text("", "ModifyPath", Quote(layout.SetupExe) + " --manage")
                .Add("", "EstimatedSize", ShellValue.Number((int)Math.Min(int.MaxValue, (bytes + 1023) / 1024)))
                .Add("", "NoRepair", ShellValue.Number(1));
        }

        private static Tree[] BrowserTrees(InstallLayout layout)
        {
            string icon = layout.BrowserExe + ",0";
            // No "URL Protocol" value: that would let web pages open the ProgID as a scheme.
            Tree type = new Tree(ClassKey)
                .Text("", "", Name + " Document")
                .Text("", "AppUserModelID", AppId)
                .Text("DefaultIcon", "", icon)
                .Text("Application", "AppUserModelID", AppId)
                .Text("Application", "ApplicationName", Name)
                .Text("Application", "ApplicationDescription", About)
                .Text("Application", "ApplicationCompany", "Wayfinch")
                .Text("Application", "ApplicationIcon", icon)
                .Add(@"shell\open\command", "", OpenCommand(layout));
            Tree client = new Tree(ClientKey)
                .Text("", "", Name)
                .Text("DefaultIcon", "", icon)
                .Text(@"shell\open\command", "", Quote(layout.BrowserExe) + " " + Switches)
                .Text("Capabilities", "ApplicationName", Name)
                .Text("Capabilities", "ApplicationDescription", About)
                .Text("Capabilities", "ApplicationIcon", icon)
                .Text(@"Capabilities\StartMenu", "StartMenuInternet", Name)
                .Text(@"Capabilities\URLAssociations", "http", ProgId)
                .Text(@"Capabilities\URLAssociations", "https", ProgId)
                .Text(@"Capabilities\FileAssociations", ".htm", ProgId)
                .Text(@"Capabilities\FileAssociations", ".html", ProgId);
            Tree path = new Tree(AppPathKey).Text("", "", layout.BrowserExe);
            return new Tree[] { type, client, path };
        }

        // Single values in keys that other programs also use.
        private static Entry[] SharedEntries()
        {
            return new Entry[] {
                new Entry(Classes + @".htm\OpenWithProgids", ProgId, ShellValue.Text("")),
                new Entry(Classes + @".html\OpenWithProgids", ProgId, ShellValue.Text("")),
                new Entry(Registered, Name, ShellValue.Text(ClientKey + @"\Capabilities"))
            };
        }

        private static bool OwnsShared(Entry entry, ShellValue found)
        {
            if (ShellValue.Same(found, entry.Value)) return true;
            byte[] bytes = found.Data as byte[];
            return entry.Name == ProgId && bytes != null && bytes.Length == 0;
        }

        private bool Owns(Tree tree, InstallLayout layout) { return Owns(store, tree.Root, layout); }

        private static bool Owns(IShellStore store, string root, InstallLayout layout)
        {
            ShellValue marker = store.Read(root, Marker);
            return SameText(marker, Owner(layout));
        }

        private List<string> OwnedRoots(InstallLayout layout, Tree uninstall, Tree[] browser)
        {
            List<string> roots = new List<string>();
            if (Owns(uninstall, layout)) roots.Add(uninstall.Root);
            foreach (Tree tree in browser)
                if (Owns(tree, layout)) roots.Add(tree.Root);
            return roots;
        }

        private static bool SameText(ShellValue found, ShellValue expected)
        {
            return found != null && string.Equals(found.Data as string, (string)expected.Data,
                                                  StringComparison.OrdinalIgnoreCase);
        }

        private void RequireAvailable(Tree tree, InstallLayout layout)
        {
            if (!Owns(tree, layout) && HasValues(tree.Root)) throw Conflict(tree.Root);
        }

        private bool HasValues(string path)
        {
            if (store.Names(path).Length != 0) return true;
            foreach (string key in store.Keys(path))
                if (HasValues(path + @"\" + key)) return true;
            return false;
        }

        private static Exception Conflict(string path)
        {
            return new InvalidOperationException(
                "Another installation or program already uses this registry key: HKEY_CURRENT_USER\\" + path);
        }

        private static void WriteTree(ShellJournal journal, Tree tree)
        {
            foreach (Entry entry in tree.Entries) journal.Write(entry.Path, entry.Name, entry.Value);
        }

        private void RemoveBrowser(ShellJournal journal, InstallLayout layout, Tree[] trees, Entry[] shared)
        {
            // These values name the ProgID and client key. They are ours only with those keys.
            bool ours = Owns(trees[0], layout) && Owns(trees[1], layout);
            for (int i = shared.Length - 1; i >= 0; --i)
            {
                ShellValue found = store.Read(shared[i].Path, shared[i].Name);
                if (ours && found != null && OwnsShared(shared[i], found))
                    journal.Delete(shared[i].Path, shared[i].Name);
            }
            foreach (Tree tree in trees)
                if (Owns(tree, layout)) RemoveTree(journal, tree);
                // An interrupted removal can leave the empty key.
                else if (Owns(store, UninstallKey, layout)) RemoveEmptyKey(journal, tree.Root);
        }

        // Unknown values and keys stay. In that case the marker stays too, so a
        // later install can use the key again.
        private void RemoveTree(ShellJournal journal, Tree tree)
        {
            SortedSet<string> keys = new SortedSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Entry entry in tree.Entries)
            {
                journal.Delete(entry.Path, entry.Name);
                for (string key = entry.Path; key.Length > tree.Root.Length; key = ShellJournal.Parent(key))
                    keys.Add(key);
            }
            if (tree.Root == UninstallKey) journal.Delete(tree.Root, CreatedKeys);
            foreach (string key in keys.Reverse()) RemoveEmptyKey(journal, key); // Children first.
            if (store.Keys(tree.Root).Length != 0 || store.Names(tree.Root).Length != 1) return;
            journal.Delete(tree.Root, Marker);
            RemoveEmptyKey(journal, tree.Root);
        }

        private void RemoveEmptyKey(ShellJournal journal, string key)
        {
            if (store.Exists(key) && store.Names(key).Length == 0 && store.Keys(key).Length == 0)
                journal.DeleteEmptyKey(key);
        }

        private List<string> RecordedKeys(InstallLayout layout)
        {
            List<string> result = new List<string>();
            if (!Owns(store, UninstallKey, layout)) return result;
            ShellValue value = store.Read(UninstallKey, CreatedKeys);
            string[] recorded = value == null ? null : value.Data as string[];
            if (recorded != null)
                foreach (string key in SharedKeys)
                    if (Array.IndexOf(recorded, key) >= 0) result.Add(key);
            return result;
        }

        private static void WriteCreated(ShellJournal journal, List<string> created)
        {
            if (created.Count == 0) journal.Delete(UninstallKey, CreatedKeys);
            else journal.Write(UninstallKey, CreatedKeys, ShellValue.List(created.ToArray()));
        }

        private void PruneShared(ShellJournal journal, List<string> created)
        {
            // SharedKeys lists parents before children.
            for (int i = SharedKeys.Length - 1; i >= 0; --i)
                if (created.Contains(SharedKeys[i])) RemoveEmptyKey(journal, SharedKeys[i]);
        }

        // ---- Shortcuts ----

        private sealed class Shortcut
        {
            internal string Path;
            internal bool Wanted;
            internal ShellLink Link;
        }

        internal static string BrowserShortcut(string directory) { return Path.Combine(directory, Name + ".lnk"); }

        internal static string ManageShortcut(string directory)
        {
            return Path.Combine(directory, "Manage " + Name + ".lnk");
        }

        private static Shortcut[] Shortcuts(InstallLayout layout, Choices choices)
        {
            ShellLink manage = Link(layout, layout.SetupExe, "--manage", "Update or uninstall " + Name + ".", SetupAppId);
            return new Shortcut[] {
                Place(BrowserShortcut(layout.Programs), choices.StartMenu, BrowserLink(layout)),
                Place(ManageShortcut(layout.Programs), choices.StartMenu, manage),
                Place(BrowserShortcut(layout.Desktop), choices.Desktop, BrowserLink(layout))
            };
        }

        private static ShellLink BrowserLink(InstallLayout layout)
        {
            return Link(layout, layout.BrowserExe, Switches, About, AppId);
        }

        private static ShellLink Link(InstallLayout layout, string target, string arguments, string text, string id)
        {
            ShellLink link = new ShellLink();
            link.Target = target;
            link.Arguments = arguments;
            link.Description = text;
            link.Icon = layout.BrowserExe;
            // Windows always expands variables in icon paths. Use its own program icon if
            // that would load the icon from a different file.
            if (Environment.ExpandEnvironmentVariables(link.Icon) != link.Icon)
            {
                link.Icon = Path.Combine(Environment.SystemDirectory, "shell32.dll");
                link.IconIndex = 2;
            }
            link.AppId = id;
            return link;
        }

        private static Shortcut Place(string path, bool wanted, ShellLink link)
        {
            Shortcut shortcut = new Shortcut();
            shortcut.Path = path;
            shortcut.Wanted = wanted;
            shortcut.Link = link;
            return shortcut;
        }

        private static bool Present(string path) { return File.Exists(path) || Directory.Exists(path); }

        private static ShellLink ReadExisting(string path)
        {
            FileInfo file = new FileInfo(path);
            if (!file.Exists || file.Length > 1024 * 1024 ||
                (file.Attributes & FileAttributes.ReparsePoint) != 0) return null;
            try { return WindowsShellNative.ReadLink(path); }
            catch (Exception) { return null; } // Not a readable shortcut, so not ours.
        }

        // Ours if it opens this installation with our app ID.
        private static bool Owns(Shortcut shortcut)
        {
            ShellLink found = ReadExisting(shortcut.Path);
            return found != null && found.AppId == shortcut.Link.AppId && SameTarget(found, shortcut.Link);
        }

        // ReadLink has already expanded the target if Windows would.
        private static bool SameTarget(ShellLink a, ShellLink b)
        {
            return string.Equals(a.Target, b.Target, StringComparison.OrdinalIgnoreCase);
        }

        private static bool SameIcon(ShellLink a, ShellLink b)
        {
            return a.IconIndex == b.IconIndex && string.Equals(
                Environment.ExpandEnvironmentVariables(a.Icon), b.Icon, StringComparison.OrdinalIgnoreCase);
        }

        private static bool SameLink(ShellLink a, ShellLink b)
        {
            return a != null && SameTarget(a, b) && a.Arguments == b.Arguments &&
                a.Description == b.Description && SameIcon(a, b) && a.AppId == b.AppId;
        }

        private static void WriteShortcut(ShellJournal journal, Shortcut shortcut)
        {
            bool replace = Present(shortcut.Path);
            if (replace && !Owns(shortcut))
                throw new InvalidOperationException("A shortcut changed during setup. Try again.");
            if (replace && SameLink(ReadExisting(shortcut.Path), shortcut.Link)) return;
            string directory = Path.GetDirectoryName(shortcut.Path);
            if (!Directory.Exists(directory))
                throw new DirectoryNotFoundException("The shortcut folder is not available: " + directory);

            string temporary = Path.Combine(directory, ".wayfinch-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                WindowsShellNative.WriteLink(temporary, shortcut.Link);
                if (!SameLink(WindowsShellNative.ReadLink(temporary), shortcut.Link))
                    throw new IOException("Windows did not save the shortcut correctly.");
                byte[] written = File.ReadAllBytes(temporary);
                Saved before = replace ? new Saved(shortcut.Path) : null;
                journal.OnUndo(delegate { Restore(shortcut.Path, written, before); });
                Retry(delegate
                {
                    // Move refuses to replace a file that has just appeared.
                    if (!replace) { File.Move(temporary, shortcut.Path); return; }
                    File.SetAttributes(shortcut.Path, before.Attributes & ~FileAttributes.ReadOnly);
                    File.Replace(temporary, shortcut.Path, null);
                });
            }
            finally
            {
                try { File.Delete(temporary); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        private static void RemoveShortcut(ShellJournal journal, Shortcut shortcut)
        {
            if (!Owns(shortcut)) return;
            Saved before = new Saved(shortcut.Path);
            journal.OnUndo(delegate { Restore(shortcut.Path, null, before); });
            Retry(delegate
            {
                File.SetAttributes(shortcut.Path, before.Attributes & ~FileAttributes.ReadOnly);
                File.Delete(shortcut.Path);
            });
        }

        private sealed class Saved
        {
            internal readonly byte[] Bytes;
            internal readonly FileAttributes Attributes;
            private readonly DateTime created, modified;

            internal Saved(string path)
            {
                Bytes = File.ReadAllBytes(path);
                Attributes = File.GetAttributes(path);
                created = File.GetCreationTimeUtc(path);
                modified = File.GetLastWriteTimeUtc(path);
            }

            internal void Finish(string path)
            {
                File.SetAttributes(path, Attributes & ~FileAttributes.ReadOnly);
                File.SetCreationTimeUtc(path, created);
                File.SetLastWriteTimeUtc(path, modified);
                File.SetAttributes(path, Attributes);
            }
        }

        // written is null after a deletion. before is null if there was no file.
        private static void Restore(string path, byte[] written, Saved before)
        {
            byte[] now = File.Exists(path) ? File.ReadAllBytes(path) : null;
            if (!SameBytes(now, before == null ? null : before.Bytes))
            {
                if (!SameBytes(now, written))
                    throw new InvalidOperationException("Another program changed a shortcut during setup.");
                Retry(delegate
                {
                    if (before == null) { File.Delete(path); return; }
                    using (FileStream file = new FileStream(path, now == null ? FileMode.CreateNew : FileMode.Create))
                        file.Write(before.Bytes, 0, before.Bytes.Length);
                });
            }
            if (before != null) before.Finish(path);
        }

        private static bool SameBytes(byte[] a, byte[] b)
        {
            if (a == null || b == null) return a == null && b == null;
            return ShellValue.Same(new ShellValue(Microsoft.Win32.RegistryValueKind.Binary, a),
                                   new ShellValue(Microsoft.Win32.RegistryValueKind.Binary, b));
        }

        // Explorer and scanners can hold a shortcut open for a moment.
        private static void Retry(Action action)
        {
            for (int attempt = 0; ; ++attempt)
            {
                try { action(); return; }
                catch (IOException) { if (attempt == 4) throw; }
                Thread.Sleep(100);
            }
        }
    }
}
