// SPDX-License-Identifier: MPL-2.0
// DeploymentTests.exe <new scratch folder> <test signing key as RSA XML> [part/parts]
// Parts are independent and can run at the same time in separate folders.
// Runs the real package and access checks with a fake shell. The matching
// public key must be compiled in as ReleaseKey.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace Wayfinch.Setup
{
    internal sealed partial class Deployment
    {
        internal static Action<string> TestCheckpoint;

        partial void Checkpoint(string name)
        {
            if (TestCheckpoint != null) TestCheckpoint(name);
        }
    }

    // Keeps its registration in a file so that it survives a killed process.
    internal sealed class FakeShell : IShellIntegration
    {
        private readonly string path;
        internal bool Fail;
        // Number of changes that stop halfway and cannot be undone.
        internal int Partial;

        internal FakeShell(string path) { this.path = path; }

        internal string State { get { return File.Exists(path) ? File.ReadAllText(path) : "none"; } }

        public void Apply(InstallLayout layout, Release release, Choices choices)
        {
            if (Fail) throw new IOException("shell failure");
            BreakHalfway();
            if (!File.Exists(layout.BrowserExe) || !File.Exists(layout.SetupExe))
                throw new InvalidOperationException("Shell applied without an installed browser");
            File.WriteAllText(path, Describe(release.Build, choices));
        }

        public void Remove(InstallLayout layout)
        {
            if (Fail) throw new IOException("shell failure");
            BreakHalfway();
            File.Delete(path);
        }

        private void BreakHalfway()
        {
            if (Partial == 0) return;
            Partial--;
            File.WriteAllText(path, "half");
            throw new ShellRollbackException("shell undo failure", new IOException("store unavailable"));
        }

        internal static string Describe(int build, Choices choices)
        {
            return build + ":" + choices.StartMenu + choices.Desktop + choices.Register;
        }
    }

    internal static class DeploymentTests
    {
        private static readonly string[] Both = { "blocking", "recall" };
        private static readonly string[] None = { };
        private static string scratch;
        private static string keyPath;
        private static string self;
        private static int counter;

        private sealed class Fixture
        {
            internal readonly string Folder;
            internal readonly InstallLayout Layout;
            internal readonly FakeShell Shell;
            internal readonly string Setup;

            internal Fixture(string folder)
            {
                Folder = folder;
                Layout = new InstallLayout(Path.Combine(folder, "App"), Path.Combine(folder, "Menu"),
                    Path.Combine(folder, "Desktop"));
                Shell = new FakeShell(Path.Combine(folder, "shell.txt"));
                Setup = Path.Combine(folder, "download.exe");
            }

            internal Deployment Open() { return new Deployment(Layout, Shell, Setup); }

            internal void Install(string package) { Open().Install(package, null, null); }

            internal string Module(string slot, string name)
            {
                return Path.Combine(Layout.Root, slot, "browser", "wayfinch-modules", name + ".dll");
            }

            // Does what the browser does when the user adds a feature.
            internal void Enable(string name)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Module("Current", name)));
                File.Copy(Path.Combine(Layout.Current, "packages", name + ".dll"), Module("Current", name));
            }

            internal int Build
            {
                get
                {
                    Release release = Open().Installed();
                    return release == null ? 0 : release.Build;
                }
            }

            internal int PreviousBuild
            {
                get
                {
                    Release release = Open().Previous();
                    return release == null ? 0 : release.Build;
                }
            }

            internal string StatePath { get { return Path.Combine(Layout.Root, "state.txt"); } }

            // The spare copies of setup must be gone after a finished operation.
            internal void Settled(string setup)
            {
                Healthy();
                Equal(setup, SetupLabel(Layout.SetupExe));
                foreach (string name in new[] { "WayfinchSetup.new", "WayfinchSetup.old", "Next", "Old" })
                    Check(Tree(Layout.Root).IndexOf("\\" + name + " ", StringComparison.Ordinal) < 0, name + " remains");
            }

            internal string Program()
            {
                return Tree(Layout.Root);
            }

            internal void Healthy()
            {
                Release current = Open().Installed();
                if (current == null)
                {
                    Equal("none", Shell.State);
                    Check(!Directory.Exists(Layout.Current), "no release but a Current folder");
                    return;
                }
                Payload.VerifyInstalled(Layout.Current, null);
                RuntimeAccess.Verify(Layout.BrowserDir);
                Equal(FakeShell.Describe(current.Build, Open().Options()), Shell.State);
                Check(File.Exists(Layout.SetupExe), "maintenance copy missing");
                Contains("\nsetup=" + Hash(Layout.SetupExe) + "\n", File.ReadAllText(StatePath));
                if (Directory.Exists(Layout.Previous))
                {
                    Payload.VerifyInstalled(Layout.Previous, null);
                    RuntimeAccess.Verify(Path.Combine(Layout.Previous, "browser"));
                }
                Check(!File.Exists(Path.Combine(Layout.Root, "setup.lock")), "lock left behind");
            }
        }

        private static int Main(string[] args)
        {
            self = Assembly.GetExecutingAssembly().Location;
            if (args.Length == 1 && args[0] == "--wait")
            {
                Console.In.Read();
                return 0;
            }
            if (args.Length == 5 && args[0] == "--crash") return Crash(args);
            if (args.Length != 2 && args.Length != 3) return 2;
            string[] part = (args.Length == 3 ? args[2] : "0/1").Split('/');
            scratch = Path.GetFullPath(args[0]);
            keyPath = Path.GetFullPath(args[1]);
            Directory.CreateDirectory(scratch);

            int failed = 0;
            int index = 0;
            foreach (MethodInfo test in typeof(DeploymentTests).GetMethods(BindingFlags.Static | BindingFlags.NonPublic))
            {
                if (!test.Name.StartsWith("Test", StringComparison.Ordinal)) continue;
                if (index++ % int.Parse(part[1]) != int.Parse(part[0])) continue;
                try
                {
                    Deployment.TestCheckpoint = null;
                    test.Invoke(null, null);
                    Console.WriteLine("ok   " + test.Name);
                }
                catch (TargetInvocationException error)
                {
                    failed++;
                    Console.WriteLine("FAIL " + test.Name + "\n" + error.InnerException);
                }
            }
            Console.WriteLine(failed == 0 ? "All deployment tests passed" : failed + " failed");
            return failed == 0 ? 0 : 1;
        }

        private static void TestFreshInstallAndUninstall()
        {
            Fixture f = New();
            string profile = Path.Combine(f.Folder, "User Data", "Local State");
            Directory.CreateDirectory(Path.GetDirectoryName(profile));
            File.WriteAllText(profile, "keep");
            Check(f.Open().Installed() == null && f.Open().Previous() == null, "expected nothing installed");
            Check(!Directory.Exists(f.Layout.Root), "reading created the root");
            Choices choices = new Choices();
            choices.Desktop = true;
            choices.Register = false;
            int last = -1;
            f.Open().Install(Package(1, Both), choices, delegate(int percent, string text)
            {
                Check(percent >= last && percent <= 100 && text.Length > 0, "progress went backwards");
                last = percent;
            });
            Equal(100, last);
            f.Healthy();
            Equal("1:TrueTrueFalse", f.Shell.State);
            Check(!File.Exists(f.Module("Current", "recall")), "feature enabled by default");
            f.Open().Uninstall(null);
            Check(!Directory.Exists(f.Layout.Root), "root remains");
            f.Healthy();
            Equal("keep", File.ReadAllText(profile));
            f.Open().Uninstall(null);
        }

        private static void TestUpdateCarriesFeaturesAndChoices()
        {
            Fixture f = New();
            Choices choices = new Choices();
            choices.StartMenu = false;
            f.Open().Install(Package(1, Both), choices, null);
            f.Enable("recall");
            string before = Hash(f.Module("Current", "recall"));
            f.Install(Package(2, Both));
            f.Healthy();
            Equal("2:FalseFalseTrue", f.Shell.State);
            Equal(1, f.PreviousBuild);
            Check(Hash(f.Module("Current", "recall")) != before, "old feature bytes kept");
            Equal(Hash(Path.Combine(f.Layout.Current, "packages", "recall.dll")), Hash(f.Module("Current", "recall")));
            Check(!File.Exists(f.Module("Current", "blocking")), "extra feature enabled");
            f.Install(Package(3, Both));
            f.Healthy();
            Equal(2, f.PreviousBuild);
            Check(!Directory.Exists(Path.Combine(f.Layout.Root, "Old")), "oldest version remains");
        }

        private static void TestMissingFeatureSourceIsRefused()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, Both));
            f.Enable("recall");
            string before = f.Program();
            Contains("Recall", Fails(delegate { f.Install(Package(3, new[] { "blocking" })); }));
            Contains("Recall", Fails(delegate { f.Open().Rollback(null); }));
            Equal(before, f.Program());
            File.Delete(f.Module("Current", "recall"));
            f.Install(Package(3, new[] { "blocking" }));
            f.Healthy();
        }

        private static void TestRollbackKeepsHighWaterMark()
        {
            Fixture f = New();
            f.Install(Package(1, Both));
            f.Enable("blocking");
            string third = Package(3, Both);
            f.Install(third);
            f.Enable("recall");
            File.Delete(f.Module("Current", "blocking"));
            f.Open().Rollback(null);
            f.Healthy();
            Equal(1, f.Build);
            Equal(3, f.PreviousBuild);
            Check(File.Exists(f.Module("Current", "recall")), "enabled feature lost");
            Check(!File.Exists(f.Module("Current", "blocking")), "removed feature returned");
            string before = f.Program();
            Contains("older", Fails(delegate { f.Install(Package(2, Both)); }));
            Contains("same build", Fails(delegate { f.Install(Package(3, None, "0.1.0.99")); }));
            Equal(before, f.Program());
            f.Install(third);
            f.Healthy();
            Equal(3, f.Build);
            Contains("older", Fails(delegate { f.Install(Package(2, Both)); }));
            f.Open().Rollback(null);
            f.Open().Rollback(null);
            Equal(3, f.Build);
            f.Healthy();
        }

        private static void TestSameReleaseChangesOnlyChoices()
        {
            Fixture f = New();
            string package = Package(1, None);
            f.Install(package);
            string before = Tree(f.Layout.Current);
            Choices choices = new Choices();
            choices.Desktop = true;
            f.Shell.Fail = true;
            Contains("shell failure", Fails(delegate { f.Open().Install(package, choices, null); }));
            f.Shell.Fail = false;
            f.Healthy();
            Equal("1:TrueFalseTrue", f.Shell.State);
            f.Open().Install(package, choices, null);
            f.Healthy();
            Equal("1:TrueTrueTrue", f.Shell.State);
            Equal(before, Tree(f.Layout.Current));
            Check(f.Open().Previous() == null, "previous appeared");
        }

        private static void TestInvalidPackageChangesNothing()
        {
            Fixture f = New();
            string bad = Path.Combine(f.Folder, "bad.wfu");
            byte[] bytes = File.ReadAllBytes(Package(1, None));
            // Metadata stays valid, so this fails while files are extracted.
            using (MemoryStream stream = new MemoryStream())
            {
                stream.Write(bytes, 0, bytes.Length);
                using (ZipArchive zip = new ZipArchive(stream, ZipArchiveMode.Update, true))
                {
                    int length = (int)zip.GetEntry("browser/chrome.dll").Length;
                    zip.GetEntry("browser/chrome.dll").Delete();
                    using (Stream output = zip.CreateEntry("browser/chrome.dll").Open())
                        output.Write(new byte[length], 0, length);
                }
                File.WriteAllBytes(bad, stream.ToArray());
            }
            Fails(delegate { f.Install(bad); });
            Check(!Directory.Exists(f.Layout.Root), "failed install left files");
            f.Install(Package(1, None));
            string before = f.Program();
            File.WriteAllText(bad, "not a package");
            Fails(delegate { f.Install(bad); });
            Equal(before, f.Program());
        }

        private static void TestShellFailureRestores()
        {
            Fixture f = New();
            f.Shell.Fail = true;
            Contains("shell failure", Fails(delegate { f.Install(Package(1, None)); }));
            Check(!Directory.Exists(f.Layout.Root), "failed install left files");
            f.Shell.Fail = false;
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            string before = f.Program();
            f.Shell.Fail = true;
            Contains("shell failure", Fails(delegate { f.Install(Package(3, None)); }));
            Contains("shell failure", Fails(delegate { f.Open().Rollback(null); }));
            Contains("shell failure", Fails(delegate { f.Open().Uninstall(null); }));
            f.Shell.Fail = false;
            Equal(before, f.Program());
            f.Healthy();
        }

        private static void TestRunningBrowserIsRefused()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            string before = f.Program();
            foreach (string slot in new[] { "Current", "Previous" })
            {
                using (Process browser = Start(Path.Combine(f.Layout.Root, slot, "browser", "wayfinch.exe")))
                {
                    try
                    {
                        Contains("running", Fails(delegate { f.Install(Package(3, None)); }));
                        Contains("running", Fails(delegate { f.Open().Rollback(null); }));
                        Contains("running", Fails(delegate { f.Open().Uninstall(null); }));
                        Check(!browser.HasExited, "setup stopped the browser");
                    }
                    finally
                    {
                        browser.Kill();
                        browser.WaitForExit();
                    }
                }
                Equal(before, f.Program());
            }
            f.Healthy();
        }

        // The browser starts after the last check but before the folder moves.
        private static void TestBrowserStartedDuringUpdate()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            string before = f.Program();
            Process browser = null;
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name == "swap") browser = Start(f.Layout.BrowserExe);
            };
            try
            {
                Fails(delegate { f.Install(Package(2, None)); });
                Deployment.TestCheckpoint = null;
                Check(!browser.HasExited, "setup stopped the browser");
            }
            finally
            {
                browser.Kill();
                browser.WaitForExit();
                browser.Dispose();
            }
            f.Healthy();
            Equal(before, f.Program());
        }

        private static void TestOpenFileRestores()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            string before = f.Program();
            // Not an image, so only the folder move notices it.
            using (File.OpenRead(Path.Combine(f.Layout.Current, "browser", "resources.pak")))
            {
                Contains("Could not move", Fails(delegate { f.Install(Package(3, None)); }));
                Contains("Could not move", Fails(delegate { f.Open().Rollback(null); }));
                Contains("Could not move", Fails(delegate { f.Open().Uninstall(null); }));
            }
            Equal(before, f.Program());
            f.Healthy();
        }

        private static void TestUnknownFilesAreKept()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            string mine = Path.Combine(f.Layout.Root, "notes.txt");
            File.WriteAllText(mine, "mine");
            foreach (string slot in new[] { f.Layout.Current, f.Layout.Previous })
            {
                string unknown = Path.Combine(slot, "browser", "mine.txt");
                File.WriteAllText(unknown, "mine");
                string before = f.Program();
                Contains("mine.txt", Fails(delegate { f.Install(Package(3, None)); }));
                Contains("mine.txt", Fails(delegate { f.Open().Rollback(null); }));
                Contains("mine.txt", Fails(delegate { f.Open().Uninstall(null); }));
                Equal(before, f.Program());
                File.Delete(unknown);
            }
            // A module we did not sign is not ours either.
            Directory.CreateDirectory(Path.GetDirectoryName(f.Module("Current", "recall")));
            File.WriteAllText(f.Module("Current", "recall"), "mine");
            Contains("recall.dll", Fails(delegate { f.Open().Uninstall(null); }));
            File.Delete(f.Module("Current", "recall"));
            f.Healthy();
            f.Open().Uninstall(null);
            Equal("mine", File.ReadAllText(mine));
            Equal(1, Directory.GetFileSystemEntries(f.Layout.Root).Length);
            f.Install(Package(1, None));
            f.Healthy();
        }

        private static void TestFoldersWithoutRecordAreRefused()
        {
            foreach (string name in new[] { "Current", "Previous", "Next", "Old" })
            {
                Fixture f = New();
                string file = Path.Combine(f.Layout.Root, name, "mine.txt");
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                File.WriteAllText(file, "mine");
                Contains("recognize", Fails(delegate { f.Install(Package(1, None)); }));
                Contains("recognize", Fails(delegate { f.Open().Installed(); }));
                Contains("recognize", Fails(delegate { f.Open().Uninstall(null); }));
                Equal("mine", File.ReadAllText(file));
            }
        }

        private static void TestLinksAreRefused()
        {
            Fixture f = New();
            string target = Path.Combine(f.Folder, "target");
            Directory.CreateDirectory(target);
            File.WriteAllText(Path.Combine(target, "mine.txt"), "mine");
            Link(f.Layout.Root, target);
            Contains("link", Fails(delegate { f.Install(Package(1, None)); }));
            Directory.Delete(f.Layout.Root);
            f.Install(Package(1, None));
            string link = Path.Combine(f.Layout.Current, "browser", "wayfinch-modules");
            Link(link, target);
            Contains("link", Fails(delegate { f.Install(Package(2, None)); }));
            Contains("link", Fails(delegate { f.Open().Uninstall(null); }));
            Directory.Delete(link);
            link = f.Layout.Previous;
            Link(link, target);
            Contains("link", Fails(delegate { f.Install(Package(2, None)); }));
            Contains("link", Fails(delegate { f.Open().Uninstall(null); }));
            Directory.Delete(link);
            Equal("mine", File.ReadAllText(Path.Combine(target, "mine.txt")));
            Equal(1, Directory.GetFileSystemEntries(target).Length);
            f.Healthy();
        }

        private static void TestDamage()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            File.AppendAllText(Path.Combine(f.Layout.Current, "browser", "resources.pak"), "x");
            string before = f.Program();
            Fails(delegate { f.Install(Package(3, None)); });
            Equal(before, f.Program());
            f.Open().Rollback(null);
            Payload.VerifyInstalled(f.Layout.Current, null);
            Equal(1, f.Build);
            // The damaged release is now Previous and must not come back.
            before = f.Program();
            Fails(delegate { f.Open().Rollback(null); });
            Equal(before, f.Program());
            f.Install(Package(3, None));
            f.Healthy();
            Equal(1, f.PreviousBuild);

            string state = Path.Combine(f.Layout.Root, "state.txt");
            string saved = File.ReadAllText(state);
            foreach (string bad in new[] { "", saved + "x", saved.Replace("high-water=3", "high-water=03"),
                saved.Replace("operation=None", "operation=0") })
            {
                File.WriteAllText(state, bad);
                Contains("record is damaged", Fails(delegate { f.Open().Installed(); }));
                Contains("record is damaged", Fails(delegate { f.Install(Package(4, None)); }));
            }
            File.WriteAllText(state, saved);
            File.AppendAllText(Path.Combine(f.Layout.Current, "browser", "resources.pak"), "x");
            f.Open().Uninstall(null);
            Check(!Directory.Exists(f.Layout.Root), "damaged release could not be uninstalled");
        }

        private static void TestDamagedReceiptCanBeMovedAside()
        {
            foreach (string slot in new[] { "Current", "Previous" })
                foreach (string name in new[] { "manifest.json", "manifest.sig" })
                    foreach (bool missing in new[] { true, false })
                    {
                        Fixture f = New();
                        f.Install(Package(1, None));
                        f.Install(Package(2, None));
                        bool current = slot == "Current";
                        string folder = Path.Combine(f.Layout.Root, slot);
                        string receipt = Path.Combine(folder, name);
                        if (missing) File.Delete(receipt);
                        else File.AppendAllText(receipt, "x");
                        File.WriteAllText(Path.Combine(folder, "mine.txt"), "mine");
                        string before = f.Program(), shell = f.Shell.State;

                        List<Action> refused = new List<Action>();
                        refused.Add(delegate { f.Install(Package(3, None)); });
                        refused.Add(delegate { f.Open().Rollback(null); });
                        refused.Add(delegate { f.Open().Uninstall(null); });
                        if (current) refused.Add(delegate { f.Open().Installed(); });
                        else refused.Add(delegate { f.Open().Previous(); });
                        foreach (Action action in refused)
                        {
                            string message = DamagedReceipt(action);
                            Contains(" in " + folder + " is missing or not valid", message);
                            Contains("move only the " + slot + " folder to a safe place outside " + f.Layout.Root + ".", message);
                            // Another build of setup may be at fault, so its owner is asked first.
                            int open = message.IndexOf("open " + f.Layout.SetupExe, StringComparison.Ordinal);
                            Check(open >= 0 && open < message.IndexOf("move only", StringComparison.Ordinal), "moving comes first");
                            Check(message.Length < 600 + 4 * f.Layout.Root.Length, "message is too long");
                            Equal(before, f.Program());
                            Equal(shell, f.Shell.State);
                        }
                        if (!current)
                        {
                            Equal(2, f.Build);
                            Choices choices = new Choices();
                            choices.Desktop = true;
                            f.Open().ChangeOptions(choices, null);
                            Equal("2:TrueTrueTrue", f.Shell.State);
                        }

                        string kept = Tree(folder), aside = Path.Combine(f.Folder, "aside");
                        Directory.Move(folder, aside);
                        if (current)
                        {
                            Equal(0, f.Build);
                            Equal(1, f.PreviousBuild);
                            Check(f.Open().HasInstallation(), "nothing left to uninstall");
                            f.Open().Uninstall(null);
                            Check(!Directory.Exists(f.Layout.Root), "root remains");
                        }
                        f.Install(Package(3, None));
                        f.Healthy();
                        Equal(current ? 0 : 2, f.PreviousBuild);
                        f.Open().Uninstall(null);
                        Check(!Directory.Exists(f.Layout.Root), "root remains after the update");
                        Equal(kept, Tree(aside));
                    }
        }

        private static void TestBusyReceiptIsNotDamage()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            foreach (string slot in new[] { f.Layout.Current, f.Layout.Previous })
                foreach (string name in new[] { "manifest.json", "manifest.sig" })
                    using (new FileStream(Path.Combine(slot, name), FileMode.Open, FileAccess.Read, FileShare.None))
                    {
                        try
                        {
                            f.Open().Installed();
                            f.Open().Previous();
                            throw new Exception("Expected a busy file");
                        }
                        catch (IOException error)
                        {
                            Check(!(error is ReceiptException), "a busy file was reported as damage");
                        }
                    }
            f.Healthy();
        }

        private static string DamagedReceipt(Action action)
        {
            try
            {
                action();
            }
            catch (ReceiptException error)
            {
                Check(error.InnerException != null, "the cause is missing");
                return error.Message;
            }
            throw new Exception("Expected a damaged receipt");
        }

        // The high-water mark still applies when only Current was deleted.
        private static void TestMissingCurrent()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Install(Package(2, None));
            Directory.Delete(f.Layout.Current, true);
            Equal(0, f.Build);
            Contains("older", Fails(delegate { f.Install(Package(1, None)); }));
            f.Install(Package(2, None));
            f.Healthy();
            Equal(1, f.PreviousBuild);
        }

        private static void TestMaintenanceCopy()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            Contains("copy of setup", Fails(delegate
            {
                new Deployment(f.Layout, f.Shell, f.Layout.SetupExe).Uninstall(null);
            }));
            new Deployment(f.Layout, f.Shell, f.Layout.SetupExe).Install(Package(2, None), null, null);
            File.Delete(f.Layout.SetupExe);
            f.Install(Package(3, None));
            f.Healthy();
            File.WriteAllText(f.Layout.SetupExe, "replaced");
            f.Open().Uninstall(null);
            Equal("replaced", File.ReadAllText(f.Layout.SetupExe));
            Equal(1, Directory.GetFileSystemEntries(f.Layout.Root).Length);
        }

        private static void TestConcurrentSetupIsRefused()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            bool ran = false;
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name != "staged") return;
                ran = true;
                Contains("Another", Fails(delegate { f.Install(Package(3, None)); }));
                Contains("Another", Fails(delegate { f.Open().Installed(); }));
            };
            f.Install(Package(2, None));
            Deployment.TestCheckpoint = null;
            Check(ran, "checkpoint not reached");
            f.Healthy();
            Equal(2, f.Build);
        }

        private static void TestLongPathIsRefused()
        {
            Fixture f = New();
            InstallLayout layout = new InstallLayout(Path.Combine(f.Folder, new string('a', 230 - f.Folder.Length)),
                f.Layout.Programs, f.Layout.Desktop);
            Contains("too long", Fails(delegate
            {
                new Deployment(layout, f.Shell, f.Setup).Install(Package(1, None), null, null);
            }));
            Check(!Directory.Exists(layout.Root), "root created");
        }

        private static void TestCrashFreshInstall()
        {
            CrashEverywhere("install", 0, 3, new[] { "staging", "setup-copied", "staged", "swap", "swapped",
                "setup-moved", "shell", "applied",
                "committed" });
        }

        private static void TestCrashUpdate()
        {
            CrashEverywhere("install", 2, 3, new[] { "staging", "staged", "swap", "previous-moved", "current-moved",
                "swapped", "shell", "applied", "committed" });
        }

        private static void TestCrashSetupSwap()
        {
            CrashEverywhere("install", 2, 3, new[] { "setup-copied", "setup-moved", "old-deleted", "setup-cleaned" });
        }

        private static void TestCrashSetupUndo()
        {
            CrashEverywhere("install", 2, 3, new[] { "setup-moved", "applied" }, "setup-returned");
            CrashEverywhere("install", 2, 3, new[] { "swapped", "setup-moved" }, "setup-undone");
        }

        private static void TestCrashUninstallCleanup()
        {
            CrashEverywhere("uninstall", 2, 0, new[] { "current-deleted", "previous-deleted", "setup-deleted" });
        }

        private static void TestCrashSetupRepair()
        {
            foreach (string point in new[] { "setup-repairing", "setup-copied", "setup-repaired" })
            {
                Fixture f = New();
                f.Install(Signed(1));
                File.Delete(f.Layout.SetupExe);
                Kill(f, "choices", Signed(1), point);
                f.Open().ChangeOptions(new Choices(), null);
                f.Settled("signed setup 1");
            }
        }

        private static void TestSignedSetupReplacesOldCopy()
        {
            Fixture f = New();
            f.Install(Package(1, None));
            f.Settled("setup program");
            // Only a signed copy may replace it, not whatever program is running.
            File.WriteAllText(f.Setup, "another download");
            f.Install(Package(2, None));
            f.Settled("setup program");
            f.Install(Signed(3));
            f.Settled("signed setup 3");
            f.Install(Signed(4));
            f.Settled("signed setup 4");
            f.Open().Rollback(null);
            f.Settled("signed setup 4");
            Equal(3, f.Build);
            Fails(delegate { f.Install(Signed(3 - 1)); });
            f.Install(Signed(4));
            f.Settled("signed setup 4");
            f.Install(Package(5, None));
            f.Settled("signed setup 4");
            f.Open().Uninstall(null);
            Check(!Directory.Exists(f.Layout.Root), "root remains");

            f = New();
            f.Install(Signed(1));
            f.Settled("signed setup 1");
        }

        private static void TestReplacedSetupIsRefused()
        {
            foreach (string bad in new[] { "", "replaced" })
            {
                Fixture f = New();
                f.Install(Signed(1));
                f.Install(Signed(2));
                File.WriteAllText(f.Layout.SetupExe, bad);
                string before = f.Program();
                string shell = f.Shell.State;
                Contains("maintenance program", Fails(delegate { f.Install(Signed(3)); }));
                Contains("maintenance program", Fails(delegate { f.Install(Signed(2)); }));
                Contains("maintenance program", Fails(delegate { f.Open().Rollback(null); }));
                Contains("maintenance program", Fails(delegate { f.Open().ChangeOptions(new Choices(), null); }));
                Equal(before, f.Program());
                Equal(shell, f.Shell.State);
                File.Delete(f.Layout.SetupExe);
                f.Install(Signed(3));
                f.Settled("signed setup 3");
            }
        }

        private static void TestMissingSetupIsRestored()
        {
            Fixture f = New();
            f.Install(Signed(1));
            f.Install(Signed(2));
            f.Open().Rollback(null);
            File.Delete(f.Layout.SetupExe);
            // The recorded copy is the newer one, now in Previous.
            f.Open().ChangeOptions(new Choices(), null);
            f.Settled("signed setup 2");
            // An altered copy does not count as signed.
            File.WriteAllText(Path.Combine(f.Layout.Previous, "setup", "WayfinchSetup.exe"), "signed setup X");
            File.Delete(f.Layout.SetupExe);
            f.Open().ChangeOptions(new Choices(), null);
            Equal("signed setup 1", SetupLabel(f.Layout.SetupExe));
        }

        private static void TestInterruptedSetupSwapKeepsForeignFiles()
        {
            // Windows stopped between its two renames.
            Fixture f = New();
            f.Install(Signed(1));
            string before = f.Program();
            string spare = Path.Combine(f.Layout.Root, "WayfinchSetup.old");
            string staged = Path.Combine(f.Layout.Root, "WayfinchSetup.new");
            Kill(f, "install", Signed(2), "swapped");
            File.Move(f.Layout.SetupExe, spare);
            Equal(1, f.Build);
            f.Settled("signed setup 1");
            Equal(before, f.Program());

            // Someone replaced the new copy before recovery ran.
            Kill(f, "install", Signed(2), "setup-moved");
            File.WriteAllText(f.Layout.SetupExe, "mine");
            Contains("recognize", Fails(delegate { f.Open().Installed(); }));
            Equal("mine", File.ReadAllText(f.Layout.SetupExe));
            Equal("signed setup 1", SetupLabel(spare));
            File.Delete(f.Layout.SetupExe);
            f.Settled("signed setup 1");

            // Someone replaced the staged copy.
            Kill(f, "install", Signed(2), "swapped");
            File.WriteAllText(staged, "mine");
            Contains("recognize", Fails(delegate { f.Open().Installed(); }));
            Equal("mine", File.ReadAllText(staged));
            File.Delete(staged);
            f.Settled("signed setup 1");

            // The backup is gone, so the signed new copy stays.
            Kill(f, "install", Signed(2), "setup-moved");
            File.Delete(spare);
            Equal(1, f.Build);
            f.Settled("signed setup 2");

            // Files with our spare names, but no operation that made them.
            foreach (string path in new[] { spare, staged })
            {
                File.WriteAllText(path, "mine");
                Contains("recognize", Fails(delegate { f.Install(Signed(3)); }));
                Equal("mine", File.ReadAllText(path));
                File.Delete(path);
            }

            // Replaced while the update was running.
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name == "swapped") File.WriteAllText(f.Layout.SetupExe, "mine");
            };
            Contains("maintenance program", Fails(delegate { f.Install(Signed(3)); }));
            Deployment.TestCheckpoint = null;
            Equal("mine", File.ReadAllText(f.Layout.SetupExe));
            Equal(1, f.Build);

            // An altered staged copy never becomes the maintenance program.
            File.Delete(f.Layout.SetupExe);
            f.Open().ChangeOptions(new Choices(), null);
            f.Settled("signed setup 1");
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name == "swapped") File.WriteAllText(staged, "mine");
            };
            Contains("recognize", Fails(delegate { f.Install(Signed(3)); }));
            Deployment.TestCheckpoint = null;
            Equal("mine", File.ReadAllText(staged));
            File.Delete(staged);
            Equal(1, f.Build);
            f.Settled("signed setup 1");
        }

        private static void TestSetupInsideReleaseIsRefused()
        {
            Fixture f = New();
            f.Install(Signed(1));
            f.Install(Signed(2));
            string before = f.Program();
            foreach (string slot in new[] { f.Layout.Current, f.Layout.Previous })
            {
                Deployment inside = new Deployment(f.Layout, f.Shell, Path.Combine(slot, "setup", "WayfinchSetup.exe"));
                Contains("Open " + f.Layout.SetupExe, Fails(delegate { inside.Install(Signed(3), null, null); }));
                Contains("Open " + f.Layout.SetupExe, Fails(delegate { inside.Rollback(null); }));
                Contains("Open " + f.Layout.SetupExe, Fails(delegate { inside.ChangeOptions(new Choices(), null); }));
                Contains("Open " + f.Layout.SetupExe, Fails(delegate { inside.Uninstall(null); }));
            }
            Equal(before, f.Program());
            f.Healthy();
        }

        private static void TestHasInstallation()
        {
            Fixture f = New();
            Check(!f.Open().HasInstallation(), "nothing is installed yet");
            Check(!Directory.Exists(f.Layout.Root), "asking created the root");
            Kill(f, "install", Signed(1), "swapped");
            Check(!f.Open().HasInstallation(), "an interrupted first install counted");
            f.Install(Signed(1));
            f.Install(Signed(2));
            Check(f.Open().HasInstallation(), "installation not found");
            Directory.Delete(f.Layout.Current, true);
            Check(f.Open().Installed() == null && f.Open().HasInstallation(), "missing Current hid the installation");
            f.Open().Uninstall(null);
            Check(!f.Open().HasInstallation() && !Directory.Exists(f.Layout.Root), "uninstall did not finish");
            Equal("none", f.Shell.State);

            f.Install(Signed(1));
            Kill(f, "uninstall", "none", "committed");
            Check(f.Open().Installed() == null && f.Open().HasInstallation(), "pending cleanup hid the installation");
            // A replaced maintenance copy stays and does not turn success into a failure.
            File.WriteAllText(f.Layout.SetupExe, "mine");
            int last = 0;
            f.Open().Uninstall(delegate(int percent, string text) { last = percent; });
            Equal(100, last);
            Equal("mine", File.ReadAllText(f.Layout.SetupExe));
            Equal(1, Directory.GetFileSystemEntries(f.Layout.Root).Length);
        }

        private static void TestChangeOptions()
        {
            Fixture f = New();
            Choices choices = new Choices();
            choices.Desktop = true;
            choices.Register = false;
            Contains("not installed", Fails(delegate { f.Open().ChangeOptions(choices, null); }));
            Check(!Directory.Exists(f.Layout.Root), "root created");
            f.Install(Signed(1));
            f.Install(Signed(2));
            f.Enable("recall");
            f.Open().Rollback(null);
            Contains("choices", Fails(delegate { f.Open().ChangeOptions(null, null); }));
            string before = f.Program();
            f.Shell.Fail = true;
            Contains("shell failure", Fails(delegate { f.Open().ChangeOptions(choices, null); }));
            f.Shell.Fail = false;
            Equal(before, f.Program());
            f.Healthy();
            string current = Tree(f.Layout.Current);
            string previous = Tree(f.Layout.Previous);
            using (Process browser = Start(f.Layout.BrowserExe))
            {
                try { f.Open().ChangeOptions(choices, null); }
                finally
                {
                    browser.Kill();
                    browser.WaitForExit();
                }
            }
            f.Settled("signed setup 2");
            Equal("1:TrueTrueFalse", f.Shell.State);
            Equal(current, Tree(f.Layout.Current));
            Equal(previous, Tree(f.Layout.Previous));
            Contains("\nhigh-water=2\n", File.ReadAllText(f.StatePath));
            Directory.Delete(f.Layout.Current, true);
            Contains("not installed", Fails(delegate { f.Open().ChangeOptions(choices, null); }));
        }

        private static void TestPartialShellUndoIsRecovered()
        {
            Choices choices = new Choices();
            choices.Desktop = true;
            foreach (string operation in new[] { "install", "rollback", "options", "uninstall" })
            {
                // Once: recovery works at once. Twice: only when setup opens again.
                foreach (int failures in new[] { 1, 2 })
                {
                    Fixture f = New();
                    f.Install(Signed(1));
                    f.Install(Signed(2));
                    string before = f.Program();
                    f.Shell.Partial = failures;
                    Contains("shell undo failure", Fails(delegate
                    {
                        if (operation == "install") f.Install(Signed(3));
                        else if (operation == "rollback") f.Open().Rollback(null);
                        else if (operation == "options") f.Open().ChangeOptions(choices, null);
                        else f.Open().Uninstall(null);
                    }));
                    if (failures == 2)
                    {
                        Equal("half", f.Shell.State);
                        Contains("\nphase=Shell\n", File.ReadAllText(f.StatePath));
                    }
                    f.Settled("signed setup 2");
                    Equal(before, f.Program());
                }
            }
            Fixture fresh = New();
            fresh.Shell.Partial = 2;
            Fails(delegate { fresh.Install(Signed(1)); });
            Check(!fresh.Open().HasInstallation(), "a failed first install counted");
            Equal("none", fresh.Shell.State);
            Check(!Directory.Exists(fresh.Layout.Root), "failed install left files");
        }

        // The setup file disappears during an uninstall that has to be undone.
        private static void TestUndoneUninstallRestoresSetup()
        {
            Fixture f = New();
            f.Install(Signed(1));
            File.Delete(f.Layout.SetupExe);
            f.Shell.Partial = 1;
            Contains("shell undo failure", Fails(delegate { f.Open().Uninstall(null); }));
            f.Settled("signed setup 1");
            File.WriteAllText(f.Layout.SetupExe, "mine");
            f.Shell.Partial = 1;
            Contains("maintenance program", Fails(delegate { f.Open().Uninstall(null); }));
            Equal("mine", File.ReadAllText(f.Layout.SetupExe));
            Equal("half", f.Shell.State);
            File.Delete(f.Layout.SetupExe);
            f.Settled("signed setup 1");
        }

        private static void TestBriefLocksDoNotStopCleanup()
        {
            Fixture f = New();
            f.Install(Signed(1));
            f.Install(Signed(2));
            string before = f.Program();
            f.Shell.Fail = true;
            HoldAt("undone", Path.Combine(f.Layout.Root, "Next", "notices", "license.txt"));
            string message = Fails(delegate { f.Install(Signed(3)); });
            Equal("shell failure", message);
            f.Shell.Fail = false;
            Equal(before, f.Program());
            HoldAt("old-deleted", Path.Combine(f.Layout.Root, "WayfinchSetup.old"));
            f.Install(Signed(3));
            f.Settled("signed setup 3");
            HoldAt("current-deleted", Path.Combine(f.Layout.Previous, "notices", "license.txt"));
            f.Open().Uninstall(null);
            Check(!Directory.Exists(f.Layout.Root), "root remains");
        }

        private static void TestLongLockLeavesResumableUninstall()
        {
            Fixture f = New();
            f.Install(Signed(1));
            f.Install(Signed(2));
            using (File.OpenRead(Path.Combine(f.Layout.Previous, "notices", "license.txt")))
                Contains("some program files remain", Fails(delegate { f.Open().Uninstall(null); }));
            Check(f.Open().HasInstallation(), "remaining files are not offered for removal");
            Equal("none", f.Shell.State);
            f.Open().Uninstall(null);
            Check(!Directory.Exists(f.Layout.Root), "root remains");
        }

        // Opens the file at a checkpoint and lets go shortly afterwards.
        private static void HoldAt(string point, string path)
        {
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name != point) return;
                Deployment.TestCheckpoint = null;
                FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
                new Thread(delegate()
                {
                    Thread.Sleep(600);
                    file.Dispose();
                }).Start();
            };
        }

        private static void TestBrowserFilesDoNotStopSetup()
        {
            foreach (string leaf in new[] { "debug.log",
                "wayfinch-modules\\recall.dll.0123456789abcdef0123456789abcdef.tmp" })
            {
                Fixture f = New();
                f.Install(Signed(1));
                f.Install(Signed(2));
                Leave(f, leaf);
                f.Install(Signed(3));
                f.Healthy();
                Check(!File.Exists(Path.Combine(f.Layout.BrowserDir, leaf)), "a new version inherited " + leaf);
                Leave(f, leaf);
                f.Open().Rollback(null);
                f.Healthy();
                Leave(f, leaf);
                f.Open().Uninstall(null);
                Check(!Directory.Exists(f.Layout.Root), "root remains");
            }
            foreach (string leaf in new[] { "debug.txt", "wayfinch-modules\\recall.dll.tmp", "wayfinch-modules\\mine.tmp" })
            {
                Fixture f = New();
                f.Install(Signed(1));
                Leave(f, leaf);
                Contains(Path.GetFileName(leaf), Fails(delegate { f.Install(Signed(2)); }));
                Contains(Path.GetFileName(leaf), Fails(delegate { f.Open().Uninstall(null); }));
                Check(File.Exists(Path.Combine(f.Layout.BrowserDir, leaf)), "unknown file removed");
            }
        }

        private static void Leave(Fixture f, string leaf)
        {
            string path = Path.Combine(f.Layout.BrowserDir, leaf);
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, "left by the browser");
        }

        private static void TestCrashRollback()
        {
            CrashEverywhere("rollback", 2, 1, new[] { "staging", "staged", "swap", "current-moved", "previous-moved",
                "swapped", "shell", "applied", "committed" });
        }

        private static void TestCrashUninstall()
        {
            CrashEverywhere("uninstall", 2, 0, new[] { "swap", "current-moved", "shell", "applied", "committed" });
        }

        private static void TestInterruptedDeletionResumes()
        {
            foreach (string operation in new[] { "install", "uninstall" })
            {
                Fixture f = New();
                f.Install(Package(1, None));
                f.Install(Package(2, None));
                Kill(f, operation, Package(3, None), "committed");
                string folder = Path.Combine(f.Layout.Root, operation == "install" ? "Old" : "Next");
                File.Delete(Path.Combine(folder, "browser", "chrome.dll"));
                string mine = Path.Combine(folder, "browser", "mine.txt");
                File.WriteAllText(mine, "mine");
                Contains("mine.txt", Fails(delegate { f.Install(Package(4, None)); }));
                Equal("mine", File.ReadAllText(mine));
                Equal(operation == "install" ? 3 : 0, f.Build);
                // Deletion stopped just before the signature, its last file.
                foreach (string child in Directory.GetDirectories(folder)) Directory.Delete(child, true);
                File.Delete(Path.Combine(folder, "catalog.json"));
                File.Delete(Path.Combine(folder, "manifest.json"));
                f.Install(Package(4, None));
                f.Healthy();
                Equal(operation == "install" ? 3 : 0, f.PreviousBuild);
            }
        }

        private static void TestPartialFeatureCopyIsRemoved()
        {
            Fixture f = New();
            f.Install(Package(1, Both));
            f.Install(Package(2, Both));
            f.Enable("recall");
            Kill(f, "rollback", "none", "staging");
            Directory.CreateDirectory(Path.GetDirectoryName(f.Module("Previous", "recall")));
            File.WriteAllText(f.Module("Previous", "recall"), "part");
            f.Healthy();
            Check(!File.Exists(f.Module("Previous", "recall")), "partial copy remains");
            f.Open().Rollback(null);
            f.Healthy();
            Check(File.Exists(f.Module("Current", "recall")), "feature lost");
        }

        private static void TestCrashChoices()
        {
            foreach (string point in new[] { "shell", "applied", "committed" })
            {
                Fixture f = New();
                f.Install(Package(1, None));
                Kill(f, "choices", Package(1, None), point);
                f.Healthy();
                Equal(point == "committed" ? "1:TrueTrueTrue" : "1:TrueFalseTrue", f.Shell.State);
            }
        }

        private static readonly string[] Committed = { "committed", "old-deleted", "setup-cleaned", "current-deleted",
            "previous-deleted", "setup-deleted" };

        private static string Signed(int build)
        {
            return Package(build, Both, null, "signed setup " + build);
        }

        // The headers of an x64 program, then a label.
        private static byte[] SetupProgram(string label)
        {
            byte[] bytes = new byte[LabelStart + label.Length];
            bytes[0] = (byte)'M';
            bytes[1] = (byte)'Z';
            bytes[0x3c] = 0x40;
            bytes[0x40] = (byte)'P';
            bytes[0x41] = (byte)'E';
            bytes[0x44] = 0x64;
            bytes[0x45] = 0x86;
            Encoding.ASCII.GetBytes(label).CopyTo(bytes, LabelStart);
            return bytes;
        }

        private const int LabelStart = 0x46;

        private static string SetupLabel(string path)
        {
            string text = Encoding.ASCII.GetString(File.ReadAllBytes(path));
            return text.StartsWith("MZ", StringComparison.Ordinal) ? text.Substring(LabelStart) : text;
        }

        // Kills a real process at each step, then once more during recovery.
        private static void CrashEverywhere(string operation, int before, int after, string[] points,
            string recovery = "undone")
        {
            foreach (string point in points)
            {
                foreach (bool twice in new[] { false, true })
                {
                    Fixture f = New();
                    if (before == 2)
                    {
                        f.Install(Signed(1));
                        f.Install(Signed(2));
                        f.Enable("recall");
                    }
                    string tree = before == 0 ? "" : f.Program();
                    string current = before == 0 ? "" : Tree(f.Layout.Current);
                    string label = operation + " at " + point + (twice ? " twice" : "");
                    try
                    {
                        Kill(f, operation, Signed(3), point);
                        bool committed = Array.IndexOf(Committed, point) >= 0;
                        bool undo = point != "staging" && point != "setup-copied" && point != "staged" && !committed;
                        if (twice && undo) Kill(f, "read", "none", recovery);
                        else if (twice) continue;
                        Equal(committed ? after : before, f.Build);
                        f.Healthy();
                        if (!committed && before == 0) Check(!Directory.Exists(f.Layout.Root), "files remain");
                        else if (!committed)
                        {
                            Equal(current, Tree(f.Layout.Current));
                            // A stopped rollback may leave its verified feature copy.
                            if (operation != "rollback") Equal(tree, f.Program());
                            Equal(1, f.PreviousBuild);
                        }
                        f.Install(Signed(4));
                        f.Settled("signed setup 4");
                        Equal(4, f.Build);
                        f.Open().Uninstall(null);
                        Check(!Directory.Exists(f.Layout.Root), "root remains");
                    }
                    catch (Exception error)
                    {
                        throw new Exception(label, error);
                    }
                }
            }
        }

        private static int Crash(string[] args)
        {
            Fixture f = new Fixture(args[1]);
            Deployment.TestCheckpoint = delegate(string name)
            {
                if (name == args[4]) Process.GetCurrentProcess().Kill();
            };
            Choices choices = new Choices();
            choices.Desktop = true;
            if (args[2] == "install") f.Install(args[3]);
            else if (args[2] == "choices") f.Open().Install(args[3], choices, null);
            else if (args[2] == "rollback") f.Open().Rollback(null);
            else if (args[2] == "uninstall") f.Open().Uninstall(null);
            else f.Open().Installed();
            return 42;
        }

        private static void Kill(Fixture f, string operation, string package, string point)
        {
            ProcessStartInfo info = new ProcessStartInfo(self, "--crash \"" + f.Folder + "\" " + operation + " \"" +
                package + "\" " + point);
            info.UseShellExecute = false;
            using (Process process = Process.Start(info))
            {
                process.WaitForExit();
                Check(process.ExitCode == -1, "child did not stop at " + point + ": " + process.ExitCode);
            }
        }

        private static Process Start(string path)
        {
            ProcessStartInfo info = new ProcessStartInfo(path, "--wait");
            info.UseShellExecute = false;
            info.RedirectStandardInput = true;
            return Process.Start(info);
        }

        private static void Link(string link, string target)
        {
            ProcessStartInfo info = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/d /c mklink /J \"" + link + "\" \"" + target + "\"");
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            info.RedirectStandardOutput = true;
            using (Process process = Process.Start(info))
            {
                process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                Equal(0, process.ExitCode);
            }
        }

        private static Fixture New()
        {
            string folder = Path.Combine(scratch, "t" + ++counter);
            Directory.CreateDirectory(folder);
            Fixture fixture = new Fixture(folder);
            File.WriteAllText(fixture.Setup, "setup program");
            return fixture;
        }

        private static string Package(int build, string[] modules, string version = null, string setup = null)
        {
            string path = Path.Combine(scratch, build + "-" + string.Join("-", modules) + "-" + version + "-" + setup + ".wfu");
            if (File.Exists(path)) return path;
            SortedDictionary<string, byte[]> files = new SortedDictionary<string, byte[]>(StringComparer.Ordinal);
            foreach (string name in new[] { "browser/chrome.dll", "browser/chrome_elf.dll", "browser/icudtl.dat",
                "browser/locales/en-US.pak", "browser/resources.pak", "browser/wayfinch.dll", "notices/license.txt" })
                files.Add(name, Encoding.ASCII.GetBytes(name + " build " + build));
            if (setup != null) files.Add("setup/WayfinchSetup.exe", SetupProgram(setup));
            byte[] program = File.ReadAllBytes(self);
            Array.Resize(ref program, program.Length + 4);
            BitConverter.GetBytes(build).CopyTo(program, program.Length - 4);
            files.Add("browser/wayfinch.exe", program);
            string catalog = "{\"base\":\"" + DeploymentFiles.Hash(files["browser/wayfinch.dll"]) + "\"";
            foreach (string module in modules)
            {
                byte[] bytes = Encoding.ASCII.GetBytes(module + " build " + build);
                files.Add("packages/" + module + ".dll", bytes);
                catalog += ",\"" + module + "\":\"" + DeploymentFiles.Hash(bytes) + "\"";
            }
            files.Add("catalog.json", Encoding.ASCII.GetBytes(catalog + "}"));
            List<string> entries = new List<string>();
            foreach (KeyValuePair<string, byte[]> file in files)
                entries.Add("{\"path\":\"" + file.Key + "\",\"size\":" + file.Value.Length + ",\"sha256\":\"" +
                    DeploymentFiles.Hash(file.Value) + "\"}");
            byte[] manifest = Encoding.ASCII.GetBytes("{\"schema\":1,\"product\":\"Wayfinch.Development\"," +
                "\"platform\":\"windows-x64\",\"build\":" + build + ",\"version\":\"" + (version ?? "0.1.0." + build) +
                "\",\"files\":[" + string.Join(",", entries) + "]}");
            using (RSACng rsa = new RSACng())
            {
                rsa.FromXmlString(File.ReadAllText(keyPath));
                files.Add("manifest.sig", rsa.SignData(manifest, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1));
            }
            files.Add("manifest.json", manifest);
            using (ZipArchive zip = new ZipArchive(File.Create(path), ZipArchiveMode.Create))
                foreach (KeyValuePair<string, byte[]> file in files)
                    using (Stream output = zip.CreateEntry(file.Key).Open())
                        output.Write(file.Value, 0, file.Value.Length);
            return path;
        }

        // Everything in the folder, including names and contents.
        private static string Tree(string folder)
        {
            List<string> lines = new List<string>();
            foreach (string path in Directory.GetFileSystemEntries(folder, "*", SearchOption.AllDirectories))
                lines.Add(path.Substring(folder.Length) + " " + (Directory.Exists(path) ? "folder" : Hash(path)));
            lines.Sort(StringComparer.Ordinal);
            return string.Join("\n", lines);
        }

        private static string Hash(string path) { return DeploymentFiles.Hash(path); }

        private static string Fails(Action action)
        {
            try
            {
                action();
            }
            catch (Exception error)
            {
                return error.Message;
            }
            throw new Exception("Expected a failure");
        }

        private static void Contains(string expected, string actual)
        {
            Check(actual.IndexOf(expected, StringComparison.OrdinalIgnoreCase) >= 0,
                "Expected \"" + expected + "\" in: " + actual);
        }

        private static void Equal(object expected, object actual)
        {
            Check(expected.Equals(actual), "Expected:\n" + expected + "\nActual:\n" + actual);
        }

        private static void Check(bool value, string message)
        {
            if (!value) throw new Exception(message);
        }
    }
}
