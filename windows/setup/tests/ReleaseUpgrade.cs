// SPDX-License-Identifier: MPL-2.0
// Takes two finished preview bundles through one install, update, options,
// rollback and uninstall sequence. Built and started by
// windows/test-release-upgrade.py, one process per stage, like separate runs of
// setup.
//
// There is no option for an install location. Everything happens below the
// disposable folder that holds this executable, with a fake Windows shell.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;

namespace Wayfinch.Setup.Tests
{
    internal static class ReleaseUpgrade
    {
        private const string SetupEntry = "setup/WayfinchSetup.exe";
        private static readonly string Scratch = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        private static readonly string Home = Path.Combine(Scratch, "pc");
        private static readonly InstallLayout Layout = new InstallLayout(
            Path.Combine(Home, @"Local\Programs\Wayfinch Development"),
            Path.Combine(Home, "Start Menu"), Path.Combine(Home, "Desktop"));
        private static readonly string Modules = Path.Combine(Layout.BrowserDir, "wayfinch-modules");
        // Setup must never touch these: another app's files, browsing data and
        // a file that someone put in the install folder.
        private static readonly string RootFile = Path.Combine(Layout.Root, "mine.txt");
        private static readonly string[] Outside =
        {
            Path.Combine(Layout.Programs, "Other app.lnk"), Path.Combine(Layout.Desktop, "Notes.txt"),
            Path.Combine(Home, @"Local\Wayfinch\Development\User Data\Local State"),
            Path.Combine(Home, @"Local\Wayfinch\Development\User Data\Default\Wayfinch\modules.json")
        };
        // Neither set matches the defaults, so a reset would show.
        private static readonly Choices First = new Choices { StartMenu = false, Desktop = true, Register = true };
        private static readonly Choices Changed = new Choices { StartMenu = true, Desktop = true, Register = false };

        private static readonly RecordingShell Shell = new RecordingShell(Path.Combine(Home, "shell.txt"));
        private static Bundle before, after;
        // The modules both bundles offer, so an update can carry them over.
        private static string[] shared;

        private static int Main(string[] args)
        {
            try
            {
                RequireScratch();
                Check(args.Length == 3, "Start this through windows/test-release-upgrade.py");
                before = new Bundle(args[1]);
                after = new Bundle(args[2]);
                shared = before.Offered().Intersect(after.Offered()).ToArray();
                switch (args[0])
                {
                    case "install": Install(); break;
                    case "update": Update(); break;
                    case "options": Options(); break;
                    case "rollback": Rollback(); break;
                    case "return": Return(); break;
                    case "uninstall": Uninstall(); break;
                    default: throw new Exception("Unknown stage " + args[0]);
                }
                return 0;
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
            Check(directory.Parent != null && directory.Parent.Name == "dist-release-upgrade" &&
                directory.Name.StartsWith("run-", StringComparison.Ordinal) &&
                File.Exists(Path.Combine(Scratch, "disposable.txt")),
                "Refusing to run outside a target/dist-release-upgrade/run-* folder");
            for (; directory != null; directory = directory.Parent)
                Check((directory.Attributes & FileAttributes.ReparsePoint) == 0, "Refusing a redirected scratch folder");
        }

        private static void Install()
        {
            Check(!Directory.Exists(Home), "The test machine already exists");
            foreach (string path in Outside)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                File.WriteAllText(path, "keep");
            }
            Check(!Open(before).HasInstallation(), "A clean machine reports an installation");
            Open(before).Install(before.Package, First, Report);
            Expect(before, before, null, new string[0], First);
            File.WriteAllText(RootFile, "keep");

            // What the browser does when the user installs a module.
            Directory.CreateDirectory(Modules);
            foreach (string name in shared)
                File.Copy(Path.Combine(Layout.Current, "packages", name), Path.Combine(Modules, name));
            Expect(before, before, null, shared, First);
            Pass("installed build " + before.Release.Build + " with " + shared.Length + " active modules");
        }

        private static void Update()
        {
            // An unknown file or maintenance program stops the update.
            string mine = Path.Combine(Layout.BrowserDir, "mine.txt");
            File.WriteAllText(mine, "keep");
            Refuse("an update over an unknown file", delegate { Open(before).Install(after.Package, null, Report); });
            Check(File.ReadAllText(mine) == "keep", "The refused update changed an unknown file");
            File.Delete(mine);

            string aside = Path.Combine(Home, "setup-aside.exe");
            File.Move(Layout.SetupExe, aside);
            File.WriteAllText(Layout.SetupExe, "not setup");
            Refuse("an update over an unknown maintenance program",
                delegate { Open(before).Install(after.Package, null, Report); });
            Check(File.ReadAllText(Layout.SetupExe) == "not setup", "The refused update replaced an unknown program");
            File.Delete(Layout.SetupExe);
            File.Move(aside, Layout.SetupExe);
            Expect(before, before, null, shared, First);

            // The installed copy of the old setup performs this update.
            Open(before).Install(after.Package, null, Report);
            Expect(after, after, before, shared, First);
            Pass("updated to build " + after.Release.Build + " and refreshed the maintenance program");
        }

        private static void Options()
        {
            Open(after).ChangeOptions(Changed, Report);
            Expect(after, after, before, shared, Changed);
            Refuse("the older package as an update", delegate { Open(before).Install(before.Package, null, Report); });
            Expect(after, after, before, shared, Changed);
            Pass("changed the options without changing either release");
        }

        private static void Rollback()
        {
            Open(after).Rollback(Report);
            Expect(before, after, after, shared, Changed);
            // Opening the old download again must not bring its setup back.
            Open(before).Install(before.Package, null, Report);
            Expect(before, after, after, shared, Changed);
            Pass("rolled back to build " + before.Release.Build + " and kept the newer maintenance program");
        }

        private static void Return()
        {
            Open(after).Install(after.Package, null, Report);
            Expect(after, after, before, shared, Changed);
            Pass("returned to build " + after.Release.Build);
        }

        private static void Uninstall()
        {
            Open(after).Uninstall(Report);
            Check(!Open(after).HasInstallation() && Open(after).Installed() == null && Open(after).Previous() == null,
                "Uninstall left an installation");
            Check(Shell.Saved == null, "Uninstall left the registration");
            string[] left = Directory.GetFileSystemEntries(Layout.Root);
            Check(left.Length == 1 && left[0] == RootFile, "Uninstall left " + string.Join(", ", left));
            ExpectUntouched();
            Pass("uninstalled, keeping browsing data and unknown files");
        }

        // The current release, the bundle that supplied the maintenance program,
        // the release kept for rollback, active modules and saved options.
        private static void Expect(Bundle current, Bundle setup, Bundle previous, string[] modules, Choices choices)
        {
            Deployment deployment = Open(setup);
            Check(deployment.HasInstallation(), "The installation is not reported");
            ExpectRelease(Layout.Current, deployment.Installed(), current, modules);
            RuntimeAccess.Verify(Layout.BrowserDir);
            Release kept = deployment.Previous();
            if (previous == null) Check(kept == null, "There is an unexpected previous release");
            else ExpectRelease(Layout.Previous, kept, previous, null);

            Check(Hash(Layout.SetupExe) == setup.SetupHash,
                "The maintenance program is not the one from build " + setup.Release.Build);
            string options = RecordingShell.Describe(choices);
            string saved = RecordingShell.Describe(deployment.Options());
            Check(saved == options, "The saved options are " + saved + ", expected " + options);
            string registered = current.Release.Build + " " + options;
            Check(Shell.Saved == registered, "Windows has " + Shell.Saved + ", expected " + registered);
            foreach (string directory in Directory.GetDirectories(Layout.Root))
                Check(directory == Layout.Current || directory == Layout.Previous, "Setup left " + directory);
            ExpectUntouched();
        }

        private static void ExpectRelease(string directory, Release found, Bundle expected, string[] modules)
        {
            string build = "build " + expected.Release.Build;
            Check(found != null, "Missing " + build + " in " + directory);
            // The signed list from the package, then every installed byte against it.
            Check(Describe(found) == Describe(expected.Release), directory + " does not hold " + build);
            Payload.VerifyInstalled(directory, null);
            string active = Path.Combine(directory, "browser", "wayfinch-modules");
            string[] names = Directory.Exists(active)
                ? Directory.GetFileSystemEntries(active).Select(path => Path.GetFileName(path)).ToArray() : new string[0];
            if (modules != null)
                Check(names.OrderBy(name => name).SequenceEqual(modules.OrderBy(name => name)),
                    "Active modules are [" + string.Join(", ", names) + "], expected [" + string.Join(", ", modules) + "]");
            foreach (string name in names)
                Check(Hash(Path.Combine(active, name)) == expected.Digest("packages/" + name),
                    name + " is not from " + build);
        }

        private static void ExpectUntouched()
        {
            foreach (string path in Outside)
                Check(File.Exists(path) && File.ReadAllText(path) == "keep", "Setup changed " + path);
            // Install creates this one only after its first check.
            Check(!File.Exists(RootFile) || File.ReadAllText(RootFile) == "keep", "Setup changed " + RootFile);
            string[] files = Directory.GetFiles(Home, "*", SearchOption.AllDirectories)
                .Where(path => !path.StartsWith(Layout.Root + "\\", StringComparison.OrdinalIgnoreCase) &&
                    path != Shell.Path).ToArray();
            Check(files.Length == Outside.Length, "Setup wrote outside its folder: " + string.Join(", ", files.Except(Outside)));
        }

        // A refusal has to come from a check, not from a slip in the code.
        private static void Refuse(string what, Action action)
        {
            Exception refusal = null;
            try { action(); }
            catch (Exception error) { refusal = error; }
            Check(refusal != null, "Setup accepted " + what);
            Check(refusal is IOException || refusal is InvalidOperationException || refusal is InvalidDataException,
                "Setup failed without a clear reason: " + refusal);
            Pass("refused " + what + ": " + refusal.Message.Replace(Home, "<pc>"));
        }

        // A new object each time, as in a new run of setup.
        private static Deployment Open(Bundle bundle) { return new Deployment(Layout, Shell, bundle.Setup); }

        private static void Report(int percent, string text)
        {
            Check(percent >= 0 && percent <= 100 && !string.IsNullOrEmpty(text), "Bad progress report");
        }

        private static void Pass(string text) { Console.WriteLine("ok    " + text); }

        internal static void Check(bool condition, string message)
        {
            if (!condition) throw new Exception(message);
        }

        private static string Describe(Release release)
        {
            return release.Build + " " + release.Version + "\n" + string.Join("\n",
                release.Files.Select(file => file.Path + " " + file.Size + " " + file.Sha256));
        }

        private static string Hash(string path)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream file = File.OpenRead(path))
                return BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
        }

        // The two files a person receives, side by side.
        private sealed class Bundle
        {
            internal readonly string Setup;
            internal readonly string Package;
            internal readonly string SetupHash;
            internal readonly Release Release;

            internal Bundle(string folder)
            {
                Setup = Path.Combine(folder, "WayfinchSetup.exe");
                Package = Path.Combine(folder, "Wayfinch.wfu");
                Release = Payload.Inspect(Package);
                SetupHash = Hash(Setup);
                Check(Digest(SetupEntry) == SetupHash, "The package does not carry the setup beside it");
            }

            internal string Digest(string path)
            {
                ReleaseFile file = Release.Files.SingleOrDefault(item => item.Path == path);
                return file == null ? null : file.Sha256;
            }

            internal IEnumerable<string> Offered()
            {
                return new[] { "blocking.dll", "recall.dll" }.Where(name => Digest("packages/" + name) != null);
            }
        }

        // Keeps the registration in a text file between stages. It writes no
        // shortcut and opens no registry key.
        private sealed class RecordingShell : IShellIntegration
        {
            internal readonly string Path;

            internal RecordingShell(string path) { Path = path; }

            internal string Saved { get { return File.Exists(Path) ? File.ReadAllText(Path) : null; } }

            internal static string Describe(Choices choices)
            {
                return "StartMenu=" + choices.StartMenu + " Desktop=" + choices.Desktop + " Register=" + choices.Register;
            }

            public void Apply(InstallLayout layout, Release release, Choices choices)
            {
                Check(File.Exists(layout.BrowserExe) && File.Exists(layout.SetupExe) &&
                    Payload.Receipt(layout.Current).Build == release.Build, "Setup registered files that are not in place");
                File.WriteAllText(Path, release.Build + " " + Describe(choices));
            }

            public void Remove(InstallLayout layout) { File.Delete(Path); }
        }
    }
}
