// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;

namespace Wayfinch.Setup.Tests
{
    // Uses an in-memory registry, a private hive file and shortcuts in the scratch
    // folder given on the command line. It never opens HKEY_CURRENT_USER, the real
    // desktop or the Start menu, and never opens Settings.
    internal static class WindowsShellTests
    {
        private const string Unrelated = @"Software\Classes\.html\OpenWithProgids";
        private static string scratch;
        private static string filter;
        private static int notified, ran;

        private static int Main(string[] args)
        {
            if (args.Length < 1 || args.Length > 2 || !Directory.Exists(args[0]))
            {
                Console.Error.WriteLine("Usage: WindowsShellTests.exe <existing scratch folder> [test name prefix]");
                return 2;
            }
            scratch = Path.Combine(Path.GetFullPath(args[0]), "run-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            filter = args.Length == 2 ? args[1] : "";
            int failed = 0;
            try
            {
                failed += Run("registration values", Registration);
                failed += Run("round trip and repeat", RoundTrip);
                failed += Run("options", Options);
                failed += Run("shared keys", Shared);
                failed += Run("registry conflicts", RegistryConflicts);
                failed += Run("shortcut conflicts", ShortcutConflicts);
                failed += Run("shortcut repair", ShortcutRepair);
                failed += Run("literal percent folders", PercentFolders);
                failed += Run("expandable shortcuts", ExpandableShortcuts);
                failed += Run("removal keeps unknown data", UnknownData);
                failed += Run("foreign removal", ForeignRemoval);
                failed += Run("rollback of a fresh install", delegate { Rollback(0); });
                failed += Run("rollback of an update", delegate { Rollback(1); });
                failed += Run("rollback of options", delegate { Rollback(2); });
                failed += Run("rollback of removal", delegate { Rollback(3); });
                failed += Run("recovery after a failed rollback", FailedRollback);
                failed += Run("changing options keeps ownership", Toggling);
                failed += Run("interrupted install", delegate { Interruption(0); });
                failed += Run("interrupted removal", delegate { Interruption(1); });
                failed += Run("concurrent change survives rollback", Concurrent);
                failed += Run("default status", Default);
                failed += Run("settings address", Address);
                failed += Run("private hive", PrivateHive);
            }
            finally { Directory.Delete(scratch, true); }
            if (ran == 0) { Console.Error.WriteLine("No test matches."); return 2; }
            Console.WriteLine(failed == 0 ? ran + " Windows shell tests passed." : failed + " failed.");
            return failed == 0 ? 0 : 1;
        }

        private static int Run(string name, Action test)
        {
            if (!name.StartsWith(filter, StringComparison.Ordinal)) return 0;
            ++ran;
            try { test(); Console.WriteLine("ok   " + name); return 0; }
            catch (Exception error) { Console.WriteLine("FAIL " + name + ": " + error); return 1; }
        }

        private static void Registration()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            Shell(store).Apply(layout, Version(1), All());
            string command = "\"" + layout.BrowserExe + "\" --no-first-run --no-default-browser-check -- \"%1\"";
            Equal(command, Text(store, WindowsShell.ClassKey + @"\shell\open\command", ""));
            Equal("Wayfinch.Development", Text(store, WindowsShell.ClassKey, "AppUserModelID"));
            Check(store.Read(WindowsShell.ClassKey, "URL Protocol") == null, "The ProgID must not be a scheme");
            string capabilities = Text(store, WindowsShell.Registered, "Wayfinch Development");
            Equal(WindowsShell.ClientKey + @"\Capabilities", capabilities);
            foreach (string scheme in new string[] { "http", "https" })
                Equal(WindowsShell.ProgId, Text(store, capabilities + @"\URLAssociations", scheme));
            foreach (string type in new string[] { ".htm", ".html" })
            {
                Equal(WindowsShell.ProgId, Text(store, capabilities + @"\FileAssociations", type));
                Equal("", Text(store, @"Software\Classes\" + type + @"\OpenWithProgids", WindowsShell.ProgId));
                Check(store.Read(@"Software\Classes\" + type, "") == null, "The file type must keep its default");
            }
            Equal(layout.BrowserExe, Text(store, WindowsShell.AppPathKey, ""));
            Equal("\"" + layout.SetupExe + "\" --uninstall", Text(store, WindowsShell.UninstallKey, "UninstallString"));
            Equal("\"" + layout.SetupExe + "\" --manage", Text(store, WindowsShell.UninstallKey, "ModifyPath"));
            Equal("Wayfinch Development", Text(store, WindowsShell.UninstallKey, "DisplayName"));
            Equal("0.1.0.1", Text(store, WindowsShell.UninstallKey, "DisplayVersion"));
            Equal(3, store.Read(WindowsShell.UninstallKey, "EstimatedSize").Data);
            Check(!State(store, layout).Contains("UserChoice"), "UserChoice must not be written");

            foreach (string directory in new string[] { layout.Programs, layout.Desktop })
            {
                ShellLink link = WindowsShellNative.ReadLink(WindowsShell.BrowserShortcut(directory));
                Equal(layout.BrowserExe, link.Target);
                Equal("Wayfinch.Development", link.AppId);
                Equal("--no-first-run --no-default-browser-check", link.Arguments);
            }
            ShellLink manage = WindowsShellNative.ReadLink(WindowsShell.ManageShortcut(layout.Programs));
            Equal(layout.SetupExe, manage.Target);
            Equal("--manage", manage.Arguments);
            Equal("Wayfinch.Development.Setup", manage.AppId);
        }

        private static void RoundTrip()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            WindowsShell shell = Shell(store);
            string empty = State(store, layout);
            notified = 0;
            shell.Apply(layout, Version(1), All());
            string first = State(store, layout);
            int writes = store.Changes;
            shell.Apply(layout, Version(1), All());
            Equal(first, State(store, layout));
            Equal(writes, store.Changes);
            shell.Apply(layout, Version(2), All());
            Equal("0.1.0.2", Text(store, WindowsShell.UninstallKey, "DisplayVersion"));
            shell.Apply(layout, Version(1), All()); // An explicit rollback.
            Equal(first, State(store, layout));
            shell.Remove(layout);
            Equal(empty, State(store, layout));
            shell.Remove(layout);
            Equal(empty, State(store, layout));
            Equal(6, notified);
        }

        private static void Options()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            WindowsShell shell = Shell(store);
            Choices none = new Choices();
            none.StartMenu = none.Register = false;
            shell.Apply(layout, Version(1), none);
            string minimal = State(store, layout);
            Check(store.Exists(WindowsShell.UninstallKey), "The uninstall entry is always needed");
            Check(!store.Exists(WindowsShell.ClassKey) && !store.Exists(WindowsShell.Registered), "Not requested");
            Equal(0, Directory.GetFiles(layout.Programs).Length + Directory.GetFiles(layout.Desktop).Length);
            shell.Apply(layout, Version(1), new Choices());
            Equal(2, Directory.GetFiles(layout.Programs).Length);
            Equal(0, Directory.GetFiles(layout.Desktop).Length);
            shell.Apply(layout, Version(1), All());
            Equal(1, Directory.GetFiles(layout.Desktop).Length);
            shell.Apply(layout, Version(1), none);
            Equal(minimal, State(store, layout));
        }

        private static void Shared()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            store.Write(Unrelated, "OtherHTML", ShellValue.Text(""));
            store.Create(@"Software\Classes\.htm"); // Empty, but not created by setup.
            store.Write(WindowsShell.Registered, "Other", ShellValue.Text(@"Software\Other\Capabilities"));
            string before = State(store, layout);
            Shell(store).Apply(layout, Version(1), All());
            Shell(store).Remove(layout);
            Equal(before, State(store, layout));

            // A key setup created stays if another program has started to use it.
            store = new FakeStore();
            Shell(store).Apply(layout, Version(1), All());
            store.Write(Unrelated, "LaterHTML", ShellValue.Text(""));
            // A damaged list cannot make setup remove keys outside its own list.
            store.Create(@"Software\Precious");
            List<string> recorded = new List<string>((string[])store.Read(
                WindowsShell.UninstallKey, WindowsShell.CreatedKeys).Data);
            recorded.Add(@"Software\Precious");
            store.Write(WindowsShell.UninstallKey, WindowsShell.CreatedKeys, ShellValue.List(recorded.ToArray()));
            Shell(store).Remove(layout);
            Check(store.Read(Unrelated, "LaterHTML") != null, "Another program's value was removed");
            Check(store.Exists(@"Software\Precious"), "An unlisted key was removed");
            Check(!store.Exists(WindowsShell.Registered), "A created empty key was left");
        }

        private static void RegistryConflicts()
        {
            string[][] cases = {
                new string[] { WindowsShell.UninstallKey, "DisplayName" },
                new string[] { WindowsShell.ClassKey, "" },
                new string[] { WindowsShell.ClassKey + @"\shell\open\command", "DelegateExecute" },
                new string[] { WindowsShell.ClientKey, "" },
                new string[] { WindowsShell.AppPathKey, "" },
                new string[] { WindowsShell.Registered, "Wayfinch Development" },
                new string[] { Unrelated, WindowsShell.ProgId }
            };
            foreach (string[] item in cases)
            {
                FakeStore store = new FakeStore();
                InstallLayout layout = Layout();
                store.Write(item[0], item[1], ShellValue.Text("foreign"));
                Refused(store, layout, All());
            }
            // An installation in another folder.
            FakeStore taken = new FakeStore();
            InstallLayout first = Layout(), second = Layout();
            Shell(taken).Apply(first, Version(1), new Choices());
            Refused(taken, second, new Choices());
        }

        private static void ShortcutConflicts()
        {
            for (int kind = 0; kind < 4; ++kind)
            {
                FakeStore store = new FakeStore();
                InstallLayout layout = Layout();
                string path = WindowsShell.BrowserShortcut(layout.Desktop);
                ShellLink link = new ShellLink();
                link.Target = kind == 0 ? Path.Combine(layout.Root, "other.exe") : layout.BrowserExe;
                link.AppId = kind == 1 ? "Other.App" : "Wayfinch.Development";
                if (kind == 2) File.WriteAllText(path, "not a shortcut");
                else if (kind == 3) Directory.CreateDirectory(path);
                else WindowsShellNative.WriteLink(path, link);
                string before = State(store, layout);
                Refused(store, layout, All());
                // It does not matter when no desktop shortcut was requested.
                Shell(store).Apply(layout, Version(1), new Choices());
                Shell(store).Remove(layout);
                Equal(before, State(store, layout));
            }
        }

        private static void ShortcutRepair()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            string path = WindowsShell.BrowserShortcut(layout.Programs);
            Shell(store).Apply(layout, Version(1), All());
            ShellLink link = WindowsShellNative.ReadLink(path);
            link.Arguments = "--old";
            WindowsShellNative.WriteLink(path, link);
            File.SetAttributes(path, FileAttributes.ReadOnly);
            Shell(store).Apply(layout, Version(2), All());
            Equal("--no-first-run --no-default-browser-check", WindowsShellNative.ReadLink(path).Arguments);
            // Removal works after the browser files are gone and with read-only links.
            Directory.Delete(layout.Root, true);
            File.SetAttributes(path, FileAttributes.ReadOnly);
            Shell(store).Remove(layout);
            Equal(0, Directory.GetFiles(layout.Programs).Length + Directory.GetFiles(layout.Desktop).Length);
            // A missing folder has nothing to remove, but cannot take a new shortcut.
            Directory.Delete(layout.Desktop);
            Shell(store).Remove(layout);
            Refused(store, layout, All());
        }

        // The install folder is always literal, even if its name contains a defined variable.
        private static void PercentFolders()
        {
            Environment.SetEnvironmentVariable("WAYFINCH_TEST", "decoy");
            foreach (string name in new string[] {
                "Plain x", "50% off", "%NOPE% x", "%WAYFINCH_TEST% x", "%wayfinch_test%", "%TEMP% x" })
            {
                FakeStore store = new FakeStore();
                InstallLayout layout = Layout(name);
                WindowsShell shell = Shell(store);
                bool expands = Environment.ExpandEnvironmentVariables(name) != name;
                if (name.IndexOf("WAYFINCH_TEST", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    // A real file at the expanded path must not attract the shortcut.
                    string decoy = Environment.ExpandEnvironmentVariables(layout.BrowserExe);
                    Directory.CreateDirectory(Path.GetDirectoryName(decoy));
                    File.WriteAllText(decoy, "decoy");
                }
                string empty = State(store, layout);
                shell.Apply(layout, Version(1), All());
                ShellLink manage = WindowsShellNative.ReadLink(WindowsShell.ManageShortcut(layout.Programs));
                Equal(layout.SetupExe, manage.Target);
                foreach (string directory in new string[] { layout.Programs, layout.Desktop })
                {
                    ShellLink link = WindowsShellNative.ReadLink(WindowsShell.BrowserShortcut(directory));
                    Equal(layout.BrowserExe, link.Target);
                    Equal(link.Icon, Environment.ExpandEnvironmentVariables(link.Icon));
                    Equal(!expands, link.Icon == layout.BrowserExe);
                    Check(File.Exists(link.Icon), "The icon file is missing");
                }
                string installed = State(store, layout);
                shell.Apply(layout, Version(1), All());
                Equal(installed, State(store, layout)); // Recognized, so not written again.
                for (int bits = 0; bits < 4; ++bits)
                {
                    Choices choices = new Choices();
                    choices.StartMenu = (bits & 1) != 0;
                    choices.Desktop = (bits & 2) != 0;
                    shell.Apply(layout, Version(1), choices);
                    Equal(choices.StartMenu ? 2 : 0, Directory.GetFiles(layout.Programs).Length);
                    Equal(choices.Desktop ? 1 : 0, Directory.GetFiles(layout.Desktop).Length);
                    shell.Apply(layout, Version(1), All());
                }
                shell.Remove(layout);
                Equal(empty, State(store, layout));
            }
        }

        // An expandable link belongs to the file it opens, not to the one its text spells.
        private static void ExpandableShortcuts()
        {
            Environment.SetEnvironmentVariable("WAYFINCH_TEST", "decoy");
            FakeStore store = new FakeStore();
            InstallLayout literal = Layout("%WAYFINCH_TEST% x");
            InstallLayout decoy = new InstallLayout(Environment.ExpandEnvironmentVariables(literal.Root),
                                                    literal.Programs, literal.Desktop);
            Directory.CreateDirectory(decoy.BrowserDir);
            File.WriteAllText(decoy.BrowserExe, "test");
            File.WriteAllText(decoy.SetupExe, "test");
            string path = WindowsShell.BrowserShortcut(literal.Desktop);
            // Take the app ID from a real link, then let Windows store the expandable target.
            ShellLink link = new ShellLink();
            link.Target = decoy.BrowserExe;
            link.AppId = WindowsShell.AppId;
            WindowsShellNative.WriteLink(path, link);
            SetExpandableTarget(path, literal.BrowserExe);
            Equal(decoy.BrowserExe, WindowsShellNative.ReadLink(path).Target);
            Equal(WindowsShell.AppId, WindowsShellNative.ReadLink(path).AppId);
            string before = State(store, literal);
            Refused(store, literal, All());
            Shell(store).Remove(literal);
            Equal(before, State(store, literal));
            Shell(store).Apply(decoy, Version(1), All());
            Shell(store).Remove(decoy);
            Check(!File.Exists(path), "A link to this installation was not recognized");
        }

        private static void SetExpandableTarget(string path, string target)
        {
            Type type = Type.GetTypeFromProgID("WScript.Shell", true);
            object shell = Activator.CreateInstance(type);
            object link = type.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell,
                                            new object[] { path });
            link.GetType().InvokeMember("TargetPath", BindingFlags.SetProperty, null, link, new object[] { target });
            link.GetType().InvokeMember("Save", BindingFlags.InvokeMethod, null, link, null);
            Marshal.FinalReleaseComObject(link);
            Marshal.FinalReleaseComObject(shell);
        }

        private static void UnknownData()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            Shell(store).Apply(layout, Version(1), All());
            store.Write(WindowsShell.ClassKey + @"\shell\open", "Mine", ShellValue.Text("keep"));
            Shell(store).Remove(layout);
            Equal("keep", Text(store, WindowsShell.ClassKey + @"\shell\open", "Mine"));
            Check(store.Read(WindowsShell.ClassKey + @"\shell\open\command", "") == null, "The command was left");
            Check(!store.Exists(WindowsShell.UninstallKey), "The uninstall entry was left");
            Shell(store).Apply(layout, Version(1), All());
            store.Delete(WindowsShell.ClassKey + @"\shell\open", "Mine");
            Shell(store).Remove(layout);
            Check(!store.Exists(WindowsShell.ClassKey), "The key was left after its unknown value was gone");
        }

        private static void ForeignRemoval()
        {
            FakeStore store = new FakeStore();
            InstallLayout first = Layout(), second = Layout();
            Shell(store).Apply(first, Version(1), All());
            string before = State(store, first);
            Shell(store).Remove(second);
            Equal(before, State(store, first));
        }

        // 0 is a fresh install, 1 an update, 2 turning everything off and 3 removal.
        private static void Rollback(int scenario)
        {
            Choices none = new Choices();
            none.StartMenu = none.Register = false;
            int steps = 0;
            for (int late = 0; late < 2; ++late)
                for (int fail = 1; ; ++fail)
                {
                    FakeStore store = new FakeStore();
                    InstallLayout layout = Layout();
                    WindowsShell shell = Shell(store);
                    if (scenario != 0) shell.Apply(layout, Version(1), scenario == 1 ? none : All());
                    string before = State(store, layout);
                    store.FailAt(fail, late == 1);
                    try
                    {
                        if (scenario == 0) shell.Apply(layout, Version(1), All());
                        else if (scenario == 1) shell.Apply(layout, Version(2), All());
                        else if (scenario == 2) shell.Apply(layout, Version(2), none);
                        else shell.Remove(layout);
                    }
                    catch (SimulatedFailure)
                    {
                        Equal(before, State(store, layout));
                        ++steps;
                        Clean(layout);
                        continue;
                    }
                    Check(fail > 5, "The scenario made too few changes");
                    Clean(layout);
                    break;
                }
            Console.WriteLine("     " + steps + " failure points");
        }

        // Fails one change and then one undo step, for every pair of steps. Repeating
        // the old registration, as Deployment does, must then restore everything.
        private static void FailedRollback()
        {
            InstallLayout layout = Layout();
            Choices none = new Choices(), listed = new Choices();
            none.StartMenu = none.Register = listed.StartMenu = false; // Only the registry can fail here.
            for (int scenario = 0; scenario < 4; ++scenario)
            {
                int incomplete = 0;
                Choices old = scenario == 1 ? none : listed;
                for (int late = 0; late < 4; ++late)
                {
                    bool done = false;
                    for (int fail = 1; !done; ++fail)
                        for (int undo = 1; ; ++undo)
                        {
                            FakeStore store = new FakeStore();
                            WindowsShell shell = Shell(store);
                            store.Write(Unrelated, "OtherHTML", ShellValue.Text(""));
                            if (scenario != 0) shell.Apply(layout, Version(1), old);
                            string before = State(store, layout);
                            store.FailAt(fail, (late & 1) != 0);
                            store.FailUndoAt(undo, (late & 2) != 0);
                            notified = 0;
                            try
                            {
                                if (scenario == 3) shell.Remove(layout);
                                else shell.Apply(layout, Version(2), scenario == 2 ? none : listed);
                                done = true;
                                break;
                            }
                            catch (SimulatedFailure)
                            {
                                // The undo had fewer steps than this, so it was complete.
                                Equal(before, State(store, layout));
                                break;
                            }
                            catch (ShellRollbackException error)
                            {
                                AggregateException details = error.InnerException as AggregateException;
                                Check(details != null && details.InnerExceptions.Count == 2 &&
                                      details.InnerExceptions[0] is SimulatedFailure &&
                                      details.InnerExceptions[1] is SimulatedFailure, "A failure was lost");
                                Equal(0, notified);
                                ++incomplete;
                            }
                            string where = "Scenario " + scenario + ", mode " + late + ", change " + fail +
                                ", undo " + undo + ": ";
                            try
                            {
                                if (scenario == 0) shell.Remove(layout);
                                else shell.Apply(layout, Version(1), old);
                                Equal(before, State(store, layout));
                            }
                            catch (Exception error) { throw new Exception(where + error.Message, error); }
                        }
                }
                Check(incomplete > 20, "The scenario had too few incomplete rollbacks");
                Console.WriteLine("     " + incomplete + " incomplete rollbacks recovered");
            }
        }

        private static void Toggling()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            WindowsShell shell = Shell(store);
            store.Write(Unrelated, "OtherHTML", ShellValue.Text(""));
            string before = State(store, layout);
            shell.Apply(layout, Version(1), All());
            string installed = State(store, layout);
            // Every combination, each reached from and returning to the full set.
            for (int bits = 0; bits < 8; ++bits)
            {
                Choices choices = new Choices();
                choices.StartMenu = (bits & 1) != 0;
                choices.Desktop = (bits & 2) != 0;
                choices.Register = (bits & 4) != 0;
                shell.Apply(layout, Version(1), choices);
                Equal(choices.StartMenu ? 2 : 0, Directory.GetFiles(layout.Programs).Length);
                Equal(choices.Desktop ? 1 : 0, Directory.GetFiles(layout.Desktop).Length);
                foreach (string key in new string[] {
                    WindowsShell.ClassKey, WindowsShell.ClientKey, WindowsShell.AppPathKey, WindowsShell.Registered })
                    Equal(choices.Register, store.Exists(key));
                Check(store.Exists(WindowsShell.UninstallKey), "The uninstall entry is always needed");
                Check(store.Read(Unrelated, "OtherHTML") != null, "Another program's value was removed");
                shell.Apply(layout, Version(1), All());
                Equal(WithoutShortcutBytes(installed), WithoutShortcutBytes(State(store, layout)));
            }

            // While an item is off, another program or the user can take its place.
            Choices none = new Choices();
            none.StartMenu = none.Register = false;
            shell.Apply(layout, Version(1), none);
            string path = WindowsShell.BrowserShortcut(layout.Desktop);
            File.WriteAllText(path, "someone else");
            store.Write(WindowsShell.Registered, "Other", ShellValue.Text(@"Software\Other\Capabilities"));
            string taken = State(store, layout);
            shell.Apply(layout, Version(1), none);
            Equal(taken, State(store, layout));
            Refused(store, layout, All());
            shell.Apply(layout, Version(1), new Choices());
            shell.Apply(layout, Version(1), none);
            Equal(taken, State(store, layout));
            shell.Remove(layout);
            Equal("someone else", File.ReadAllText(path));
            File.Delete(path);
            Check(store.Read(WindowsShell.Registered, "Other") != null, "Another program's value was removed");
            store.Delete(WindowsShell.Registered, "Other");
            store.DeleteEmptyKey(WindowsShell.Registered); // In use by the other program, so setup left it.
            Equal(before, State(store, layout));
        }

        // A shortcut that is written again can hold a new file ID or time.
        private static string WithoutShortcutBytes(string state)
        {
            return System.Text.RegularExpressions.Regex.Replace(state, @"(?m)(\.lnk=).*$", "$1");
        }

        // A crash gets no rollback. Repeating the operation must finish the work.
        private static void Interruption(int scenario)
        {
            for (int stop = 1; ; ++stop)
            {
                FakeStore store = new FakeStore();
                InstallLayout layout = Layout();
                WindowsShell shell = Shell(store);
                string empty = State(store, layout);
                if (scenario == 1) shell.Apply(layout, Version(1), All());
                store.CrashAt(stop);
                bool crashed = false;
                try
                {
                    if (scenario == 0) shell.Apply(layout, Version(1), All());
                    else shell.Remove(layout);
                }
                catch (Exception) { crashed = true; }
                store.Restart();
                if (scenario == 0) shell.Apply(layout, Version(1), All());
                shell.Remove(layout);
                // Without the record, setup cannot know that it created these empty keys.
                store.DeleteEmptyKey(WindowsShell.UninstallKey);
                store.DeleteEmptyKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall");
                Equal(empty, State(store, layout));
                Clean(layout);
                if (!crashed) break;
            }
        }

        private static void Concurrent()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            store.FailAt(12, false);
            store.BeforeFailure = delegate
            {
                store.Write(WindowsShell.UninstallKey, "Publisher", ShellValue.Text("someone else"));
            };
            try { Shell(store).Apply(layout, Version(1), All()); }
            catch (ShellRollbackException error)
            {
                AggregateException details = error.InnerException as AggregateException;
                Check(details != null && details.InnerExceptions[0] is SimulatedFailure, "The cause was lost");
                Equal("someone else", Text(store, WindowsShell.UninstallKey, "Publisher"));
                Check(Text(store, WindowsShell.UninstallKey, WindowsShell.Marker) != null, "Recovery needs the marker");
                return;
            }
            throw new Exception("An incomplete rollback was not reported");
        }

        private static void Default()
        {
            FakeStore store = new FakeStore();
            InstallLayout layout = Layout();
            Func<string, string> ours = delegate { return WindowsShell.ProgId; };
            Check(!WindowsShell.IsDefault(layout, store, ours), "Not registered");
            Shell(store).Apply(layout, Version(1), All());
            Check(WindowsShell.IsDefault(layout, store, ours), "Both schemes are ours");
            Check(!WindowsShell.IsDefault(Layout(), store, ours), "A different installation");
            Check(!WindowsShell.IsDefault(layout, store, delegate { return null; }), "No default");
            Check(!WindowsShell.IsDefault(layout, store, delegate(string scheme)
                  { return scheme == "http" ? WindowsShell.ProgId : "OtherHTML"; }), "Only one scheme is ours");
            // Exercises the Windows query with a scheme that nothing registers.
            Check(WindowsShellNative.DefaultForScheme("wayfinch-shell-test-unregistered") == null, "Unknown scheme");
        }

        private static void Address()
        {
            Equal("ms-settings:defaultapps?registeredAppUser=Wayfinch%20Development", WindowsShell.DefaultAppsAddress(true));
            Equal("ms-settings:defaultapps", WindowsShell.DefaultAppsAddress(false));
        }

        // The real registry code, against a hive file that is not mounted in HKCU or HKLM.
        private static void PrivateHive()
        {
            IntPtr handle;
            int error = RegLoadAppKey(Path.Combine(scratch, "test.hive"), out handle, 0xF003F, 1, 0);
            if (error != 0) throw new Exception("RegLoadAppKey failed: " + error);
            using (RegistryKey root = RegistryKey.FromHandle(new SafeRegistryHandle(handle, true)))
            {
                RegistryShellStore store = new RegistryShellStore(root);
                InstallLayout layout = Layout();
                store.Write(Unrelated, "Other", new ShellValue(RegistryValueKind.None, new byte[0]));
                store.Write(Unrelated, WindowsShell.ProgId, new ShellValue(RegistryValueKind.None, new byte[0]));
                store.Write(@"Software\Kinds", "expand", new ShellValue(RegistryValueKind.ExpandString, "%TEMP%"));
                Equal("%TEMP%", Text(store, @"Software\Kinds", "expand"));
                Check(ShellValue.Same(store.Read(Unrelated, "Other"),
                      new ShellValue(RegistryValueKind.None, new byte[0])), "REG_NONE changed");
                Shell(store).Apply(layout, Version(1), All());
                Shell(store).Apply(layout, Version(2), All());
                Equal(layout.BrowserExe, Text(store, WindowsShell.AppPathKey, ""));
                Check(WindowsShell.IsDefault(layout, store, delegate { return WindowsShell.ProgId; }), "Read back");
                store.DeleteEmptyKey(WindowsShell.ClassKey);
                Check(store.Exists(WindowsShell.ClassKey), "A key in use was deleted");
                Shell(store).Remove(layout);
                store.Delete(Unrelated, "Other");
                store.DeleteEmptyKey(Unrelated);
                store.DeleteEmptyKey(@"Software\Classes\.html");
                store.DeleteEmptyKey(@"Software\Classes");
                store.Delete(@"Software\Kinds", "expand");
                store.DeleteEmptyKey(@"Software\Kinds");
                Equal("Software|Software\\Microsoft|Software\\Microsoft\\Windows|" +
                      "Software\\Microsoft\\Windows\\CurrentVersion|", Tree(store, "Software"));
            }
        }

        private static string Tree(IShellStore store, string path)
        {
            if (!store.Exists(path)) return "";
            string result = path + "|";
            foreach (string name in store.Names(path)) result += path + "@" + name + "|";
            foreach (string key in store.Keys(path)) result += Tree(store, path + "\\" + key);
            return result;
        }

        // ---- Helpers ----

        private static WindowsShell Shell(IShellStore store)
        {
            return new WindowsShell(store, delegate { ++notified; });
        }

        private static InstallLayout Layout() { return Layout("Wayfinch Development"); }

        private static InstallLayout Layout(string folder)
        {
            string home = Path.Combine(scratch, Guid.NewGuid().ToString("N").Substring(0, 8) + " \u00e9");
            InstallLayout layout = new InstallLayout(Path.Combine(home, folder),
                Path.Combine(home, "Programs"), Path.Combine(home, "Desktop"));
            foreach (string directory in new string[] { layout.BrowserDir, layout.Programs, layout.Desktop })
                Directory.CreateDirectory(directory);
            File.WriteAllText(layout.BrowserExe, "test");
            File.WriteAllText(layout.SetupExe, "test");
            return layout;
        }

        private static void Clean(InstallLayout layout) { Directory.Delete(Path.GetDirectoryName(layout.Root), true); }

        private static Release Version(int build)
        {
            return new Release(build, "0.1.0." + build, new ReleaseFile[] {
                new ReleaseFile("browser/wayfinch.exe", 2048, new string('0', 64)),
                new ReleaseFile("browser/chrome.dll", 1, new string('0', 64))
            });
        }

        private static Choices All()
        {
            Choices choices = new Choices();
            choices.Desktop = true;
            return choices;
        }

        private static string Text(IShellStore store, string path, string name)
        {
            ShellValue value = store.Read(path, name);
            return value == null ? null : (string)value.Data;
        }

        private static void Refused(FakeStore store, InstallLayout layout, Choices choices)
        {
            string before = State(store, layout);
            bool refused = false;
            try { Shell(store).Apply(layout, Version(1), choices); }
            catch (InvalidOperationException) { refused = true; }
            catch (DirectoryNotFoundException) { refused = true; }
            Check(refused, "A conflict was accepted");
            Equal(before, State(store, layout));
        }

        // Registry contents plus the names and bytes of every shortcut.
        private static string State(FakeStore store, InstallLayout layout)
        {
            StringBuilder text = new StringBuilder(store.Dump());
            foreach (string directory in new string[] { layout.Programs, layout.Desktop })
                if (Directory.Exists(directory))
                    foreach (string file in Directory.GetFileSystemEntries(directory))
                        text.AppendLine(file + "=" + (Directory.Exists(file) ? "folder"
                            : Convert.ToBase64String(File.ReadAllBytes(file))));
            return text.ToString();
        }

        private static void Equal(object expected, object actual)
        {
            if (!Equals(expected, actual)) throw new Exception("Expected <" + expected + "> but got <" + actual + ">");
        }

        private static void Check(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode)]
        private static extern int RegLoadAppKey(string file, out IntPtr key, int access, int options, int reserved);

        private sealed class SimulatedFailure : Exception { }

        private sealed class FakeStore : IShellStore
        {
            private readonly SortedDictionary<string, SortedDictionary<string, ShellValue>> keys =
                new SortedDictionary<string, SortedDictionary<string, ShellValue>>(StringComparer.OrdinalIgnoreCase);
            private int failAt, crashAt, undoAfter, undoAt;
            private bool failLate, undoLate, crashed;
            internal int Changes;
            internal Action BeforeFailure;

            // Changes the store before failing if late is true.
            internal void FailAt(int change, bool late) { failAt = Changes + change; failLate = late; }
            // Also fails one change after that failure, counted from it.
            internal void FailUndoAt(int change, bool late) { undoAfter = change; undoLate = late; }
            // Every later change fails too, including those that would undo work.
            internal void CrashAt(int change) { crashAt = Changes + change; }
            internal void Restart() { crashAt = 0; crashed = false; }

            private void Change(Action action)
            {
                ++Changes;
                if (crashed || Changes == crashAt) { crashed = true; throw new SimulatedFailure(); }
                if (undoAt != 0 && Changes == undoAt)
                {
                    if (undoLate) action();
                    throw new SimulatedFailure();
                }
                if (Changes != failAt) { action(); return; }
                if (undoAfter != 0) undoAt = Changes + undoAfter;
                if (failLate) action();
                if (BeforeFailure != null) BeforeFailure();
                throw new SimulatedFailure();
            }

            public bool Exists(string path) { return keys.ContainsKey(path); }

            public string[] Keys(string path)
            {
                List<string> result = new List<string>();
                foreach (string key in keys.Keys)
                    if (string.Equals(ShellJournal.Parent(key), path, StringComparison.OrdinalIgnoreCase))
                        result.Add(key.Substring(path.Length + 1));
                return result.ToArray();
            }

            public string[] Names(string path)
            {
                return keys.ContainsKey(path) ? new List<string>(keys[path].Keys).ToArray() : new string[0];
            }

            public ShellValue Read(string path, string name)
            {
                ShellValue value;
                return keys.ContainsKey(path) && keys[path].TryGetValue(name, out value) ? value : null;
            }

            public void Create(string path) { Change(delegate { Add(path); }); }

            private void Add(string path)
            {
                for (string key = path; key != null; key = ShellJournal.Parent(key))
                    if (!keys.ContainsKey(key))
                        keys.Add(key, new SortedDictionary<string, ShellValue>(StringComparer.OrdinalIgnoreCase));
            }

            public void Write(string path, string name, ShellValue value)
            {
                Change(delegate { Add(path); keys[path][name] = value; });
            }

            public void Delete(string path, string name)
            {
                Change(delegate { if (keys.ContainsKey(path)) keys[path].Remove(name); });
            }

            public void DeleteEmptyKey(string path)
            {
                Change(delegate
                {
                    if (keys.ContainsKey(path) && keys[path].Count == 0 && Keys(path).Length == 0) keys.Remove(path);
                });
            }

            internal string Dump()
            {
                StringBuilder text = new StringBuilder();
                foreach (KeyValuePair<string, SortedDictionary<string, ShellValue>> key in keys)
                {
                    // Neutral parents that every real user hive already has.
                    if (key.Value.Count == 0 && Neutral(key.Key)) continue;
                    text.AppendLine("[" + key.Key + "]");
                    foreach (KeyValuePair<string, ShellValue> value in key.Value)
                    {
                        string[] list = value.Value.Data as string[];
                        text.AppendLine(value.Key + "=" + value.Value.Kind + ":" +
                            (list == null ? value.Value.Data : string.Join(";", list)));
                    }
                }
                return text.ToString();
            }

            private static bool Neutral(string path)
            {
                return @"Software\Microsoft\Windows\CurrentVersion".StartsWith(path, StringComparison.OrdinalIgnoreCase) ||
                    path.Equals(@"Software\Classes", StringComparison.OrdinalIgnoreCase);
            }
        }
    }
}
