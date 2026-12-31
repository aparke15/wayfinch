// SPDX-License-Identifier: MPL-2.0
// Install, update, roll back and uninstall with the real setup classes and a
// fake Windows shell. Built and started by windows/test-distribution.py.
//
// There is no option for an install location. Everything happens below the
// disposable folder that holds this executable.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Threading;
using System.Threading.Tasks;

namespace Wayfinch.Setup
{
    // Deployment names the points between its file moves. Without this half
    // the compiler drops them.
    internal sealed partial class Deployment
    {
        partial void Checkpoint(string name) { Tests.Lifecycle.Step(name); }
    }
}

namespace Wayfinch.Setup.Tests
{
    internal static class Lifecycle
    {
        internal static readonly string Self = Assembly.GetExecutingAssembly().Location;
        internal static readonly string Scratch = Path.GetDirectoryName(Self);
        private static readonly string[] Both = { "blocking.dll", "recall.dll" };
        private static readonly string[] None = { };
        private static readonly string[] Blocking = { "blocking.dll" };
        private const int Killed = 77;

        // Called at every progress report and checkpoint of a tested operation.
        // Per thread, because the step tests run side by side.
        [ThreadStatic]
        private static Action<string> step;

        internal static void Step(string name)
        {
            if (step != null) step(name);
        }

        private static int Main(string[] args)
        {
            // The synthetic kits ship this file as wayfinch.exe, to have a
            // real running browser image without a browser.
            if (Path.GetFileName(Self) == "wayfinch.exe")
            {
                Console.WriteLine("running");
                Console.In.ReadToEnd();
                return 0;
            }
            try
            {
                RequireScratch();
                switch (args.Length == 0 ? "" : args[0])
                {
                    case "synthetic": return Synthetic(args.Length > 1 ? args[1] : "");
                    case "real-install": RealInstall(); return 0;
                    case "real-check": RealCheck(int.Parse(args[1])); return 0;
                    case "real-update": RealUpdate(); return 0;
                    case "real-rollback": RealRollback(); return 0;
                    case "real-uninstall": RealUninstall(); return 0;
                    case "crash": return Crash(args[1], args[2], int.Parse(args[3]));
                }
                throw new Exception("Start this through windows/test-distribution.py");
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                return 1;
            }
        }

        private static void RequireScratch()
        {
            DirectoryInfo directory = new DirectoryInfo(Scratch);
            if (directory.Parent == null || directory.Parent.Name != "dist-lifecycle" ||
                !directory.Name.StartsWith("run-", StringComparison.Ordinal) ||
                !File.Exists(Path.Combine(Scratch, "disposable.txt")))
                throw new Exception("Refusing to run outside a target/dist-lifecycle/run-* folder");
            for (; directory != null; directory = directory.Parent)
                Check((directory.Attributes & FileAttributes.ReparsePoint) == 0, "Refusing a redirected scratch folder");
        }

        private static int Synthetic(string filter)
        {
            Action[] tests =
            {
                FreshInstall, UpdateKeepsModules, CoreOnlyUpdate, RemoveModule, RefuseModuleRemoval, LongestPath,
                InstallAgain, ChangeOptions, RefuseDowngrade, Rollback, RefuseDamagedPrevious,
                RefuseBadPackages, RefuseForeignFiles, RefuseAlteredFile, KeepUnknownRootFile, RefuseWhileRunning, RefuseLockedFile,
                RefuseSecondSetup, ShellFailures, CancelAtEveryStep, CrashAtEveryStep, Uninstall
            };
            int failed = 0, ran = 0;
            foreach (Action test in tests)
            {
                string name = test.Method.Name;
                if (name.IndexOf(filter, StringComparison.OrdinalIgnoreCase) < 0) continue;
                ran++;
                Stopwatch clock = Stopwatch.StartNew();
                try
                {
                    test();
                    Console.WriteLine("ok    {0} ({1:0.0} s)", name, clock.Elapsed.TotalSeconds);
                }
                catch (Exception caught)
                {
                    Exception error = caught;
                    failed++;
                    AggregateException several = error as AggregateException;
                    if (several != null)
                        error = new Exception(string.Join("\n", several.InnerExceptions.Select(one => one.Message)));
                    Console.WriteLine("FAIL  {0}: {1}", name, error);
                }
            }
            Check(ran > 0, "No test matches " + filter);
            Console.WriteLine("{0} of {1} lifecycle tests passed", ran - failed, ran);
            return failed == 0 ? 0 : 1;
        }

        // Tests. Synthetic package N holds build N. Builds 1 to 4 offer both
        // modules, with different DLLs each time. Build 5 offers none.

        private static void FreshInstall()
        {
            Machine pc = new Machine("fresh");
            Deployment setup = pc.Open();
            Check(setup.Installed() == null && setup.Previous() == null, "A clean machine reports an installation");
            Choices options = setup.Options();
            Check(options.StartMenu && !options.Desktop && options.Register, "Wrong default options");
            options.StartMenu = false;
            options.Desktop = true;
            setup.Install(Package(1), options, pc.Report);
            pc.Expect(1, None);
            Check(pc.Open().Previous() == null, "A first install has a previous release");
            pc.ExpectOptions(false, true, true);
            Check(Hash(pc.Layout.SetupExe) == Hash(Self), "The maintenance copy is not the setup program");
        }

        private static void UpdateKeepsModules()
        {
            Machine pc = Installed("update", 1, "blocking.dll");
            pc.Open().Install(Package(2), pc.Open().Options(), pc.Report);
            pc.Expect(2, Blocking);
            Check(pc.Open().Previous().Build == 1, "The update did not keep the previous release");
            Payload.VerifyInstalled(pc.Layout.Previous, null);

            pc.Activate("recall.dll");
            pc.Open().Install(Package(3), pc.Open().Options(), pc.Report);
            pc.Expect(3, Both);
            pc.ExpectOptions(true, false, true);
            Check(pc.Open().Previous().Build == 2, "The second update kept the wrong previous release");

            foreach (string name in Both) File.Delete(Path.Combine(pc.Modules, name));
            pc.Open().Install(Package(4), pc.Open().Options(), null);
            pc.Expect(4, None);
        }

        private static void CoreOnlyUpdate()
        {
            Machine pc = Installed("core-only", 1, "recall.dll");
            Exception refusal = pc.Refuse("a core-only update with Recall active",
                delegate { pc.Open().Install(Package(5), pc.Open().Options(), null); });
            Check(refusal.Message.Contains("Manage Wayfinch > Shared feature files"), "The refusal does not say what to do");
            pc.Open().RemoveModule("recall", null);
            pc.Open().Install(Package(5), pc.Open().Options(), pc.Report);
            pc.Expect(5, None);

            // Going back does not restore the removed copy. Then build 5 is the
            // previous release, so returning to it has the same limit.
            pc.Open().Rollback(null);
            pc.Expect(1, None);
            pc.Activate("recall.dll");
            pc.Refuse("a rollback to a core-only release with Recall active", delegate { pc.Open().Rollback(null); });
            pc.Open().RemoveModule("recall", null);
            pc.Open().Rollback(pc.Report);
            pc.Expect(5, None);
        }

        private static void RemoveModule()
        {
            Machine pc = Installed("remove-module", 1, Both);
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            ExpectShared(pc, "blocking", "recall");
            string state = Path.Combine(pc.Layout.Root, "state.txt");
            string saved = Hash(state);
            string removed = Path.Combine(pc.Modules, "recall.dll") + " ";
            string expected = string.Join("\n", pc.Snapshot().Split('\n')
                .Where(line => !line.StartsWith(removed, StringComparison.OrdinalIgnoreCase)));
            pc.Open().RemoveModule("recall", pc.Report);
            Check(pc.Snapshot() == expected, "Removing Recall changed something else");
            Check(Hash(state) == saved, "Removing Recall changed the saved state");
            pc.Expect(2, Blocking);
            ExpectShared(pc, "blocking");
            pc.Refuse("removing Recall twice", delegate { pc.Open().RemoveModule("recall", null); });

            // Previous still has both copies, but only the user adds one back.
            pc.Open().Rollback(null);
            pc.Expect(1, Blocking);
            pc.Open().Install(Package(3), pc.Open().Options(), null);
            pc.Expect(3, Blocking);
            pc.Open().RemoveModule("blocking", null);
            pc.Expect(3, None);
            ExpectShared(pc);
            pc.Activate("recall.dll");
            pc.Expect(3, new[] { "recall.dll" });

            // An interrupted update is undone before the removal.
            Machine stopped = Prepare("remove-after-crash", "update");
            CrashAt("update", "remove-after-crash", Steps("update").IndexOf("swapped"), "the swap");
            stopped.Open().RemoveModule("blocking", null);
            stopped.Expect(1, None);
        }

        private static void RefuseModuleRemoval()
        {
            Machine empty = new Machine("remove-empty");
            ExpectShared(empty);
            empty.Refuse("removing a feature without an installation", delegate { empty.Open().RemoveModule("recall", null); });
            Check(!Directory.Exists(empty.Layout.Root), "A refused removal created the install folder");

            Machine pc = Installed("remove-refused", 1, Both);
            foreach (string name in new[] { null, "", "Recall", "recall ", "recall.dll", @"..\wayfinch", "other" })
                pc.Refuse("removing the feature \"" + name + "\"", delegate { pc.Open().RemoveModule(name, null); });
            pc.Refuse("a canceled removal", delegate
            {
                pc.Open().RemoveModule("recall", delegate(int percent, string text)
                {
                    if (percent >= 60) throw new OperationCanceledException("Canceled by the test");
                });
            });
            using (new FileStream(Path.Combine(pc.Modules, "recall.dll"), FileMode.Open, FileAccess.Read, FileShare.Read))
                pc.Refuse("removing a feature in use", delegate { pc.Open().RemoveModule("recall", null); });
            Exception second = null;
            pc.Open().RemoveModule("recall", delegate
            {
                if (second != null) return;
                try { pc.Open().RemoveModule("blocking", null); }
                catch (Exception error) { second = error; }
            });
            Check(second != null, "Two setups removed features at once");
            Explained(second);
            pc.Expect(1, Blocking);

            // Unknown files and leftovers of the browser stay.
            string mine = Path.Combine(pc.Modules, "mine.txt");
            string partial = Path.Combine(pc.Modules, "blocking.dll." + new string('a', 32) + ".tmp");
            foreach (string path in new[] { mine, partial }) File.WriteAllText(path, "mine");
            pc.Open().RemoveModule("blocking", null);
            Check(!File.Exists(Path.Combine(pc.Modules, "blocking.dll")), "The module is still there");
            foreach (string path in new[] { mine, partial })
                Check(File.ReadAllText(path) == "mine", "The removal changed " + path);

            RefuseRemoval("remove-altered", delegate(Machine each) { Damage(Path.Combine(each.Modules, "recall.dll")); });
            RefuseRemoval("remove-receipt", delegate(Machine each) { Damage(Path.Combine(each.Layout.Current, "manifest.sig")); });
            RefuseRemoval("remove-linked-folder", delegate(Machine each)
            {
                // The link leads to the right bytes, so only the link is wrong.
                string outside = Path.Combine(each.Home, "outside");
                Directory.Move(each.Modules, outside);
                Link(each.Modules, outside);
            });
            RefuseRemoval("remove-linked-file", delegate(Machine each)
            {
                string outside = Path.Combine(each.Home, "outside");
                Directory.CreateDirectory(outside);
                File.WriteAllText(Path.Combine(outside, "mine.txt"), "mine");
                File.Delete(Path.Combine(each.Modules, "recall.dll"));
                Link(Path.Combine(each.Modules, "recall.dll"), outside);
            });
        }

        private static void RefuseRemoval(string name, Action<Machine> change)
        {
            Machine pc = Installed(name, 1, "recall.dll");
            change(pc);
            pc.Refuse("a list of features with " + name, delegate { pc.Open().InstalledModules(); });
            pc.Refuse("a removal with " + name, delegate { pc.Open().RemoveModule("recall", null); });
        }

        private static void ExpectShared(Machine pc, params string[] modules)
        {
            string[] found = pc.Open().InstalledModules();
            Check(found.SequenceEqual(modules), "Setup lists the features [" + string.Join(", ", found) + "]");
        }

        // The browser writes its longest file name while it installs a module.
        private static void LongestPath()
        {
            Machine pc = new Machine("longest-path");
            string partial = @"\browser\wayfinch-modules\blocking.dll." + new string('a', 32) + ".tmp";
            int length = 259 - partial.Length - @"\Previous".Length;
            string root = Path.Combine(pc.Home, "Long").PadRight(length, 'x');
            Check(root.Length == length, "The scratch folder path is too long for this test");
            pc.Refuse("a folder with a path one character too long", delegate
            {
                new Deployment(new InstallLayout(root + "x", pc.Layout.Programs, pc.Layout.Desktop), pc.Shell, Self)
                    .Install(Package(1), new Choices(), null);
            });
            Check(!Directory.Exists(root + "x"), "A refused install created its folder");
            InstallLayout layout = new InstallLayout(root, pc.Layout.Programs, pc.Layout.Desktop);
            foreach (int build in new[] { 1, 2 })
                new Deployment(layout, pc.Shell, Self).Install(Package(build), new Choices(), null);
            string longest = layout.Previous + partial;
            Directory.CreateDirectory(Path.GetDirectoryName(longest));
            File.WriteAllText(longest, "partial");
            Payload.VerifyInstalled(layout.Previous, null);
        }

        private static void InstallAgain()
        {
            Machine pc = Installed("again", 1, "blocking.dll");
            pc.Open().Install(Package(1), new Choices { StartMenu = false, Desktop = true, Register = false }, pc.Report);
            pc.Expect(1, Blocking);
            pc.ExpectOptions(false, true, false);
        }

        private static void ChangeOptions()
        {
            Machine empty = new Machine("options-empty");
            empty.Refuse("options without an installation", delegate { empty.Open().ChangeOptions(new Choices(), null); });
            Machine pc = Installed("options", 1, "blocking.dll");
            Choices changed = new Choices { StartMenu = false, Desktop = true };
            pc.Shell.Fail = true;
            pc.Refuse("options without registration", delegate { pc.Open().ChangeOptions(changed, null); });
            pc.ExpectOptions(true, false, true);
            pc.Shell.Fail = false;
            pc.Open().ChangeOptions(changed, pc.Report);
            pc.ExpectOptions(false, true, true);
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            pc.Expect(2, Blocking);
            pc.ExpectOptions(false, true, true);
        }

        private static void RefuseDowngrade()
        {
            Machine pc = Installed("downgrade", 3, "recall.dll");
            foreach (int older in new[] { 1, 2 })
                pc.Refuse("build " + older + " over 3", delegate { pc.Open().Install(Package(older), new Choices(), null); });
            pc.Refuse("another build 3",
                delegate { pc.Open().Install(Path.Combine(Scratch, "synthetic", "3-other.wfu"), new Choices(), null); });
        }

        private static void Rollback()
        {
            Machine pc = Installed("rollback", 1, "blocking.dll");
            pc.Refuse("rollback without a previous release", delegate { pc.Open().Rollback(null); });
            pc.Open().Install(Package(3), pc.Open().Options(), null);
            pc.Open().Rollback(pc.Report);
            pc.Expect(1, Blocking);
            // The rollback must not reopen the door to releases older than 3.
            pc.Refuse("build 2 after a rollback from 3",
                delegate { pc.Open().Install(Package(2), pc.Open().Options(), null); });
            pc.Open().Install(Package(4), pc.Open().Options(), null);
            pc.Expect(4, Blocking);
        }

        private static void RefuseDamagedPrevious()
        {
            Machine pc = Installed("damaged-previous", 1);
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            Damage(Path.Combine(pc.Layout.Previous, @"browser\chrome.dll"));
            pc.Refuse("rollback to an altered release", delegate { pc.Open().Rollback(null); });
        }

        private static void RefuseBadPackages()
        {
            string[] packages = Directory.GetFiles(Path.Combine(Scratch, "bad"));
            Check(packages.Length > 0, "No altered packages to test");
            Machine clean = new Machine("bad-fresh");
            Machine used = Installed("bad-update", 1, "blocking.dll");
            foreach (string package in packages)
            {
                string name = Path.GetFileName(package);
                clean.Refuse(name + " on a clean machine", delegate { clean.Open().Install(package, new Choices(), null); });
                used.Refuse(name + " as an update", delegate { used.Open().Install(package, new Choices(), null); });
            }
            clean.Refuse("a missing package",
                delegate { clean.Open().Install(Path.Combine(Scratch, "missing.wfu"), new Choices(), null); });
            Check(clean.Open().Installed() == null, "A refused first install left a release");
            clean.Open().Install(Package(1), new Choices(), null);
            clean.Expect(1, None);
        }

        private static void RefuseForeignFiles()
        {
            Machine taken = new Machine("foreign-folder");
            Directory.CreateDirectory(taken.Layout.Current);
            File.WriteAllText(Path.Combine(taken.Layout.Current, "mine.txt"), "mine");
            taken.Refuse("a first install over an unknown folder",
                delegate { taken.Open().Install(Package(1), new Choices(), null); });

            RefuseChanged("foreign-file", delegate(Machine pc)
            {
                File.WriteAllText(Path.Combine(pc.Layout.BrowserDir, "mine.txt"), "mine");
            });
            RefuseChanged("foreign-module", delegate(Machine pc)
            {
                pc.Activate("recall.dll");
                Damage(Path.Combine(pc.Modules, "recall.dll"));
            });
            RefuseChanged("linked-modules", delegate(Machine pc)
            {
                string outside = Path.Combine(pc.Home, "outside");
                Directory.CreateDirectory(outside);
                File.WriteAllText(Path.Combine(outside, "mine.txt"), "mine");
                if (Directory.Exists(pc.Modules)) Directory.Delete(pc.Modules);
                Link(pc.Modules, outside);
            });
        }

        private static void Link(string path, string target)
        {
            using (Process link = Process.Start(new ProcessStartInfo("cmd.exe",
                "/d /c mklink /J \"" + path + "\" \"" + target + "\"")
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true }))
            {
                link.StandardOutput.ReadToEnd();
                link.WaitForExit();
                Check(link.ExitCode == 0, "Could not create the test junction");
            }
        }

        // The altered name is still ours, so uninstall may remove it.
        private static void RefuseAlteredFile()
        {
            Machine pc = Installed("altered-file", 1);
            Damage(Path.Combine(pc.Layout.BrowserDir, "chrome.dll"));
            pc.Refuse("an update of an altered release", delegate { pc.Open().Install(Package(2), new Choices(), null); });
            pc.Open().Uninstall(null);
            pc.ExpectRemoved();
        }

        private static void RefuseChanged(string name, Action<Machine> change)
        {
            Machine pc = Installed(name, 1);
            change(pc);
            pc.Refuse("an update with " + name, delegate { pc.Open().Install(Package(2), new Choices(), null); });
            pc.Refuse("an uninstall with " + name, delegate { pc.Open().Uninstall(null); });
        }

        // Setup may refuse here, but it may never remove a file it does not know.
        private static void KeepUnknownRootFile()
        {
            Machine pc = Installed("unknown-root-file", 1);
            string mine = Path.Combine(pc.Layout.Root, "mine.txt");
            File.WriteAllText(mine, "mine");
            bool refused = false;
            try { pc.Open().Uninstall(null); }
            catch (Exception error)
            {
                Explained(error);
                refused = true;
            }
            Check(File.Exists(mine) && File.ReadAllText(mine) == "mine", "Uninstall removed an unknown file");
            if (refused) pc.Expect(1, None);
            else pc.ExpectRemoved(mine);
        }

        private static void RefuseWhileRunning()
        {
            Machine pc = Installed("running", 1, "blocking.dll");
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            using (Process browser = Process.Start(new ProcessStartInfo(pc.Layout.BrowserExe)
                { UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true, RedirectStandardOutput = true }))
            {
                try
                {
                    Check(browser.StandardOutput.ReadLine() == "running", "The stand-in browser did not start");
                    pc.Refuse("an update while running", delegate { pc.Open().Install(Package(3), new Choices(), null); });
                    pc.Refuse("a rollback while running", delegate { pc.Open().Rollback(null); });
                    pc.Refuse("an uninstall while running", delegate { pc.Open().Uninstall(null); });
                    pc.Refuse("removing a feature while running", delegate { pc.Open().RemoveModule("blocking", null); });
                    Check(!browser.HasExited, "Setup stopped the browser");
                }
                finally
                {
                    browser.StandardInput.Close();
                    if (!browser.WaitForExit(10000)) browser.Kill();
                    browser.WaitForExit();
                }
            }
            pc.Open().Install(Package(3), pc.Open().Options(), null);
            pc.Expect(3, Blocking);
        }

        private static void RefuseLockedFile()
        {
            Machine pc = Installed("locked", 1);
            using (new FileStream(Path.Combine(pc.Layout.BrowserDir, "chrome.dll"), FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                pc.Refuse("an update with a file in use", delegate { pc.Open().Install(Package(2), new Choices(), null); });
                pc.Refuse("an uninstall with a file in use", delegate { pc.Open().Uninstall(null); });
            }
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            pc.Expect(2, None);
        }

        private static void RefuseSecondSetup()
        {
            Machine pc = Installed("second-setup", 1);
            Exception refusal = null;
            bool tried = false, finished = false;
            pc.Open().Install(Package(2), pc.Open().Options(), delegate(int percent, string text)
            {
                // Setup may read the package before it takes the lock.
                if (tried || percent < 20) return;
                tried = true;
                // Another thread, because Windows mutexes let their owner in again.
                Thread other = new Thread(delegate()
                {
                    try { pc.Open().Uninstall(null); }
                    catch (Exception error) { refusal = error; }
                });
                other.IsBackground = true;
                other.Start();
                finished = other.Join(20000);
            });
            Check(tried, "The update reported no progress past 20%");
            Check(finished, "A second setup waited instead of refusing");
            Check(refusal != null, "A second setup ran during an update");
            Explained(refusal);
            pc.Expect(2, None);
        }

        private static void ShellFailures()
        {
            Machine clean = new Machine("shell-install");
            clean.Shell.Fail = true;
            clean.Refuse("a first install without registration",
                delegate { clean.Open().Install(Package(1), new Choices(), null); });
            Check(clean.Open().Installed() == null, "A failed first install left a release");

            Machine pc = Installed("shell-update", 1, "recall.dll");
            pc.Shell.Fail = true;
            Choices changed = new Choices { StartMenu = false, Desktop = true };
            pc.Refuse("an update without registration", delegate { pc.Open().Install(Package(2), changed, null); });
            pc.Expect(1, new[] { "recall.dll" });
            pc.ExpectOptions(true, false, true);
            pc.Shell.Fail = false;
            pc.Open().Install(Package(2), pc.Open().Options(), null);

            pc.Shell.Fail = true;
            pc.Refuse("a rollback without registration", delegate { pc.Open().Rollback(null); });
            pc.Expect(2, new[] { "recall.dll" });
            pc.Refuse("an uninstall without shell cleanup", delegate { pc.Open().Uninstall(null); });
            pc.Expect(2, new[] { "recall.dll" });
            pc.Shell.Fail = false;
            pc.Open().Uninstall(null);
            pc.ExpectRemoved();
        }

        // A step is a progress report, where the window cancels by throwing, or
        // a checkpoint, where an error stands in for a failed file operation.
        private static void CancelAtEveryStep()
        {
            AtEveryStep("cancel", delegate(Machine pc, string operation, string name, int stop, string when)
            {
                int count = 0;
                try { Run(pc, operation, delegate { if (count++ == stop) throw new IOException("Stopped by the test"); }); }
                catch (IOException) { }
                Check(count > stop, "Setup did not reach " + when);
            });
        }

        // A real process exit, so no cleanup code gets to run.
        private static void CrashAtEveryStep()
        {
            AtEveryStep("crash", delegate(Machine pc, string operation, string name, int stop, string when)
            {
                CrashAt(operation, name, stop, when);
            });
        }

        private static void CrashAt(string operation, string name, int stop, string when)
        {
            using (Process child = Process.Start(new ProcessStartInfo(Self,
                "crash " + operation + " " + name + " " + stop) { UseShellExecute = false, CreateNoWindow = true }))
            {
                if (!child.WaitForExit(60000))
                {
                    child.Kill();
                    throw new Exception("Setup hung before " + when);
                }
                Check(child.ExitCode == Killed, "Setup did not reach " + when);
            }
        }

        private static void AtEveryStep(string kind, Action<Machine, string, string, int, string> interrupt)
        {
            List<Action> cases = new List<Action>();
            foreach (string each in new[] { "install", "update", "rollback", "uninstall" })
            {
                string operation = each;
                List<string> steps = Steps(operation);
                for (int i = 0; i < steps.Count; i++)
                {
                    int stop = i;
                    cases.Add(delegate
                    {
                        string name = kind + "-" + operation + "-" + stop;
                        string when = "a " + kind + " at \"" + steps[stop] + "\" of " + operation;
                        Machine pc = Prepare(name, operation);
                        interrupt(pc, operation, name, stop, when);
                        Verify(pc, operation, when);
                    });
                }
            }
            Parallel.ForEach(cases, new ParallelOptions { MaxDegreeOfParallelism = 8 }, delegate(Action run) { run(); });
            Console.WriteLine("      " + cases.Count + " places to " + kind);
        }

        // The next run of setup must find one whole release and carry on.
        private static void Verify(Machine pc, string operation, string when)
        {
            try
            {
                Release found = pc.Open().Installed();
                if (operation == "install")
                {
                    Check(found == null || found.Build == 1, "Unexpected release");
                    pc.Open().Install(Package(1), new Choices(), null);
                    pc.Expect(1, None);
                }
                else if (operation == "update")
                {
                    Check(found != null && (found.Build == 1 || found.Build == 2), "No usable release left");
                    pc.ExpectRelease(found.Build, Blocking, "synthetic");
                    pc.Open().Install(Package(2), pc.Open().Options(), null);
                    pc.Expect(2, Blocking);
                }
                else if (operation == "rollback")
                {
                    Check(found != null && (found.Build == 1 || found.Build == 3), "No usable release left");
                    pc.ExpectRelease(found.Build, Blocking, "synthetic");
                    pc.Refuse("build 2 after " + when, delegate { pc.Open().Install(Package(2), new Choices(), null); }, true);
                    pc.Open().Install(Package(4), pc.Open().Options(), null);
                    pc.Expect(4, Blocking);
                }
                else
                {
                    if (found != null) pc.ExpectRelease(1, Blocking, "synthetic");
                    pc.Open().Uninstall(null);
                    pc.ExpectRemoved();
                }
            }
            catch (Exception error) { throw new Exception("After " + when + ": " + error.Message, error); }
        }

        private static int Crash(string operation, string name, int stop)
        {
            int count = 0;
            Run(Machine.Reopen(name), operation, delegate { if (count++ == stop) TerminateProcess(GetCurrentProcess(), Killed); });
            return 0;
        }

        private static List<string> Steps(string operation)
        {
            List<string> steps = new List<string>();
            Run(Prepare("steps-" + operation + "-" + Guid.NewGuid().ToString("N").Substring(0, 6), operation), operation, steps.Add);
            Check(steps.Count > 0, operation + " reported no steps");
            return steps;
        }

        private static Machine Prepare(string name, string operation)
        {
            if (operation == "install") return new Machine(name);
            Machine pc = Installed(name, 1, "blocking.dll");
            if (operation == "rollback") pc.Open().Install(Package(3), pc.Open().Options(), null);
            return pc;
        }

        private static void Run(Machine pc, string operation, Action<string> onStep)
        {
            Action<int, string> report = delegate(int percent, string text) { onStep(percent + "% " + text); };
            Choices options = pc.Open().Options();
            step = onStep;
            try
            {
                if (operation == "install") pc.Open().Install(Package(1), options, report);
                else if (operation == "update") pc.Open().Install(Package(2), options, report);
                else if (operation == "rollback") pc.Open().Rollback(report);
                else pc.Open().Uninstall(report);
            }
            finally { step = null; }
        }

        private static void Uninstall()
        {
            Machine pc = Installed("uninstall", 1, "blocking.dll");
            pc.Open().Install(Package(2), pc.Open().Options(), null);
            pc.Open().Uninstall(pc.Report);
            pc.ExpectRemoved();
            pc.Open().Install(Package(3), pc.Open().Options(), null);
            pc.Expect(3, None);
            pc.ExpectOptions(true, false, true);
        }

        // The real browser, one step per process so that the Python driver can
        // start the installed browser between them.

        private static void RealInstall()
        {
            Machine pc = new Machine("real");
            pc.Open().Install(Package(1, "real"), new Choices(), pc.Report);
            string packages = Path.Combine(pc.Layout.Current, "packages");
            foreach (string name in Both)
                if (File.Exists(Path.Combine(packages, name))) pc.Activate(name);
            pc.Expect(1, Offered(pc), "real");
            Console.WriteLine("ok    installed the real browser with " + Offered(pc).Length + " active modules");
        }

        private static void RealCheck(int build)
        {
            Machine pc = Machine.Reopen("real");
            pc.Expect(build, Offered(pc), "real");
            Console.WriteLine("ok    real build " + build + " is intact");
        }

        private static void RealUpdate()
        {
            Machine pc = Machine.Reopen("real");
            pc.Open().Install(Package(2, "real"), pc.Open().Options(), pc.Report);
            pc.Expect(2, Offered(pc), "real");
            pc.Refuse("the older real build", delegate { pc.Open().Install(Package(1, "real"), new Choices(), null); });
            Console.WriteLine("ok    updated the real browser and refused the older build");
        }

        private static void RealRollback()
        {
            Machine pc = Machine.Reopen("real");
            pc.Open().Rollback(pc.Report);
            pc.Expect(1, Offered(pc), "real");
            Console.WriteLine("ok    rolled back the real browser");
        }

        private static void RealUninstall()
        {
            Machine pc = Machine.Reopen("real");
            pc.Open().Uninstall(pc.Report);
            pc.ExpectRemoved();
            Console.WriteLine("ok    uninstalled the real browser");
        }

        private static string[] Offered(Machine pc)
        {
            string packages = Path.Combine(pc.Layout.Current, "packages");
            return Both.Where(name => File.Exists(Path.Combine(packages, name))).ToArray();
        }

        // Helpers.

        private static Machine Installed(string name, int build, params string[] modules)
        {
            Machine pc = new Machine(name);
            pc.Open().Install(Package(build), new Choices(), null);
            foreach (string module in modules) pc.Activate(module);
            pc.Expect(build, modules);
            return pc;
        }

        internal static string Package(int build, string set = "synthetic")
        {
            return Path.Combine(Scratch, set, build + ".wfu");
        }

        internal static void Check(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        // A refusal has to come from a check, not from a slip in the code.
        internal static void Explained(Exception error)
        {
            Check(!(error is NullReferenceException || error is IndexOutOfRangeException || error is InvalidCastException ||
                error is KeyNotFoundException || error is ArgumentOutOfRangeException || error is ObjectDisposedException) &&
                !string.IsNullOrWhiteSpace(error.Message), "Setup failed without a clear reason: " + error);
        }

        internal static string Hash(string path)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream file = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        }

        private static void Damage(string path)
        {
            using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite))
            {
                file.Seek(-1, SeekOrigin.End);
                int last = file.ReadByte();
                file.Seek(-1, SeekOrigin.End);
                file.WriteByte((byte)(last ^ 1));
            }
        }

        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();

        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        private static extern bool TerminateProcess(IntPtr process, uint exitCode);
    }

    // One simulated user account: its own install root, Start Menu, desktop
    // and browser data, plus a fake shell.
    internal sealed class Machine
    {
        internal readonly string Home;
        internal readonly InstallLayout Layout;
        internal readonly FakeShell Shell;

        internal Machine(string name) : this(name, true) { }

        internal static Machine Reopen(string name) { return new Machine(name, false); }

        private Machine(string name, bool create)
        {
            Lifecycle.Check(name.Length > 0 && name.All(c => char.IsLetterOrDigit(c) || c == '-'), "Unsafe test name");
            Home = Path.Combine(Lifecycle.Scratch, "pc", name);
            // Like a new Windows account, Local\Programs does not exist yet.
            Layout = new InstallLayout(Path.Combine(Home, @"Local\Programs\Wayfinch Development"),
                Path.Combine(Home, "Start Menu"), Path.Combine(Home, "Desktop"));
            Shell = new FakeShell(Path.Combine(Home, "shell.txt"));
            if (!create)
            {
                Lifecycle.Check(Directory.Exists(Home), "No test machine named " + name);
                return;
            }
            Lifecycle.Check(!Directory.Exists(Home), "The test machine " + name + " already exists");
            foreach (string path in Sentinels())
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                File.WriteAllText(path, "keep");
            }
        }

        internal string Modules { get { return Path.Combine(Layout.BrowserDir, "wayfinch-modules"); } }

        // A new object each time, as in a new run of setup.
        internal Deployment Open() { return new Deployment(Layout, Shell, Lifecycle.Self); }

        internal void Report(int percent, string text)
        {
            Lifecycle.Check(percent >= 0 && percent <= 100 && !string.IsNullOrEmpty(text), "Bad progress report");
        }

        // What the browser does when the user installs a module.
        internal void Activate(string module)
        {
            Directory.CreateDirectory(Modules);
            File.Copy(Path.Combine(Layout.Current, "packages", module), Path.Combine(Modules, module));
        }

        internal void Expect(int build, string[] modules, string set = "synthetic")
        {
            ExpectRelease(build, modules, set);
            foreach (string directory in Directory.GetDirectories(Layout.Root))
                Lifecycle.Check(directory == Layout.Current || directory == Layout.Previous, "Setup left " + directory);
        }

        // Right after a crash, leftovers may wait for the next operation.
        internal void ExpectRelease(int build, string[] modules, string set)
        {
            Release release = Open().Installed();
            Lifecycle.Check(release != null, "Nothing is installed, expected build " + build);
            Lifecycle.Check(release.Build == build, "Build " + release.Build + " is installed, expected " + build);
            Payload.VerifyInstalled(Layout.Current, null);
            RuntimeAccess.Verify(Layout.BrowserDir);

            // Compare with the package too, without trusting the installed receipt.
            foreach (ReleaseFile file in Payload.Inspect(Lifecycle.Package(build, set)).Files)
            {
                string path = Path.Combine(Layout.Current, file.Path.Replace('/', '\\'));
                Lifecycle.Check(File.Exists(path) && Lifecycle.Hash(path) == file.Sha256, "Wrong installed file " + file.Path);
            }
            string[] active = Directory.Exists(Modules)
                ? Directory.GetFileSystemEntries(Modules).Select(path => Path.GetFileName(path)).ToArray() : new string[0];
            Lifecycle.Check(active.OrderBy(name => name).SequenceEqual(modules.OrderBy(name => name)),
                "Active modules are [" + string.Join(", ", active) + "], expected [" + string.Join(", ", modules) + "]");
            foreach (string name in modules)
                Lifecycle.Check(Lifecycle.Hash(Path.Combine(Modules, name)) ==
                    Lifecycle.Hash(Path.Combine(Layout.Current, "packages", name)), name + " is not from this release");

            Lifecycle.Check(Shell.Build == build, "Windows is registered for build " + Shell.Build + ", expected " + build);
            Lifecycle.Check(File.Exists(Layout.SetupExe), "The maintenance program is missing");
            ExpectUntouched();
        }

        internal void ExpectOptions(bool startMenu, bool desktop, bool register)
        {
            Choices options = Open().Options();
            foreach (string saved in new[] { FakeShell.Describe(options), Shell.Options })
                Lifecycle.Check(saved == FakeShell.Describe(new Choices { StartMenu = startMenu, Desktop = desktop, Register = register }),
                    "Setup did not remember the options, found " + saved);
        }

        internal void ExpectRemoved(params string[] kept)
        {
            Lifecycle.Check(Open().Installed() == null && Open().Previous() == null, "Uninstall left a release");
            Lifecycle.Check(Shell.Build == 0, "Uninstall left the registration");
            string[] left = Directory.Exists(Layout.Root)
                ? Directory.GetFiles(Layout.Root, "*", SearchOption.AllDirectories).Except(kept).ToArray() : new string[0];
            Lifecycle.Check(left.Length == 0, "Uninstall left " + string.Join(", ", left));
            ExpectUntouched();
        }

        internal void ExpectUntouched()
        {
            foreach (string path in Sentinels())
                Lifecycle.Check(File.Exists(path) && File.ReadAllText(path) == "keep", "Setup changed " + path);
            Lifecycle.Check(Directory.GetFiles(Layout.Programs).Length == 1 && Directory.GetFiles(Layout.Desktop).Length == 1 &&
                Directory.GetFiles(Path.Combine(Home, "Local"), "*", SearchOption.AllDirectories)
                    .Count(path => !path.StartsWith(Layout.Root + "\\", StringComparison.OrdinalIgnoreCase)) == 1,
                "Setup wrote outside its folder");
        }

        // The action must fail for a stated reason and change nothing.
        internal Exception Refuse(string what, Action action, bool quiet = false)
        {
            string before = Snapshot();
            Exception refusal = null;
            try { action(); }
            catch (Exception error) { refusal = error; }
            Lifecycle.Check(refusal != null, "Setup accepted " + what);
            Lifecycle.Explained(refusal);
            string after = Snapshot();
            Lifecycle.Check(before == after, "Refusing " + what + " changed the installation.\nBefore:\n" + before + "After:\n" + after);
            ExpectUntouched();
            if (!quiet) Console.WriteLine("      refused " + what + ": " + refusal.Message.Replace("\r\n", " ").Replace(Home, "<pc>"));
            return refusal;
        }

        // Everything the user would notice. A lock or log in the root is not.
        internal string Snapshot()
        {
            List<string> lines = new List<string>();
            foreach (string directory in new[] { Layout.Current, Layout.Previous, Path.Combine(Home, "outside") })
            {
                if (!Directory.Exists(directory)) continue;
                lines.Add(directory);
                foreach (string path in Directory.GetFiles(directory, "*", SearchOption.AllDirectories))
                    lines.Add(path + " " + Lifecycle.Hash(path));
            }
            if (File.Exists(Layout.SetupExe)) lines.Add(Layout.SetupExe + " " + Lifecycle.Hash(Layout.SetupExe));
            lines.Add("Registered " + Shell.Build + " " + Shell.Options);
            return string.Join("\n", lines) + "\n";
        }

        private string[] Sentinels()
        {
            return new[]
            {
                Path.Combine(Layout.Programs, "Other app.lnk"), Path.Combine(Layout.Desktop, "Notes.txt"),
                Path.Combine(Home, @"Local\Wayfinch\Development\User Data\Local State")
            };
        }
    }

    // Keeps the registration in one text file, so that it survives a crash
    // test. Like the real one, a failed change leaves the old registration.
    internal sealed class FakeShell : IShellIntegration
    {
        private readonly string file;
        internal bool Fail;

        internal FakeShell(string path) { file = path; }

        internal int Build { get { return File.Exists(file) ? int.Parse(File.ReadAllLines(file)[0]) : 0; } }
        internal string Options { get { return File.Exists(file) ? File.ReadAllLines(file)[1] : "none"; } }

        internal static string Describe(Choices choices)
        {
            return "StartMenu=" + choices.StartMenu + " Desktop=" + choices.Desktop + " Register=" + choices.Register;
        }

        public void Apply(InstallLayout layout, Release release, Choices choices)
        {
            Lifecycle.Check(choices != null && File.Exists(layout.BrowserExe) && File.Exists(layout.SetupExe) &&
                Payload.Receipt(layout.Current).Build == release.Build, "Setup registered files that are not in place");
            Change(delegate { File.WriteAllLines(file, new[] { release.Build.ToString(), Describe(choices) }); });
        }

        public void Remove(InstallLayout layout) { Change(delegate { File.Delete(file); }); }

        private void Change(Action change)
        {
            if (Fail) throw new IOException("The test shell refused the change");
            change();
        }
    }
}
