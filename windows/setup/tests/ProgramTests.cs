// SPDX-License-Identifier: MPL-2.0
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Wayfinch.Setup
{
    // Usage: ProgramTests.exe <new scratch folder>. Opens no window, reads no installation and
    // calls no Deployment, SetupForm or WindowsShell method.
    internal static class ProgramTests
    {
        private static int count;

        private static int Main(string[] args)
        {
            // Handoff starts a copy of this test with the option the real setup would receive.
            if (args.Length == 1 && args[0] == "--uninstall")
                return Environment.CurrentDirectory.Equals(Environment.SystemDirectory,
                    StringComparison.OrdinalIgnoreCase) ? 23 : 24;
            if (args.Length == 2 && args[1] == "child")
            {
                if (args[0] == "reset-folder") Program.ResetEnvironment();
                Console.WriteLine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData) +
                    "|" + Environment.GetEnvironmentVariable("WAYFINCH_TEST"));
                return 0;
            }
            if (args.Length != 1 || Directory.Exists(args[0])) return 2;
            string scratch = Path.GetFullPath(args[0]);
            Directory.CreateDirectory(scratch);
            Options(scratch);
            Folders();
            Files(scratch);
            StaleCopies(scratch);
            HandoffCopy(scratch);
            SeparateCopy(scratch);
            EnvironmentReset(scratch);
            Console.WriteLine(count + " checks passed");
            return 0;
        }

        private static void Options(string scratch)
        {
            string package = Path.Combine(scratch, "a package.wfu");
            string other = Path.Combine(scratch, "a.zip");
            File.WriteAllText(package, "x");
            File.WriteAllText(other, "x");
            Check(Program.Parse(new string[0]).Mode == Program.Mode.Install, "no options");
            Check(Program.Parse(new[] { "--manage" }).Mode == Program.Mode.Manage, "manage");
            Check(Program.Parse(new[] { "--uninstall" }).Mode == Program.Mode.Uninstall, "uninstall");
            Check(Program.Parse(new[] { "--defaults" }).Mode == Program.Mode.Defaults, "defaults");
            Program.Request install = Program.Parse(new[] { package });
            Check(install.Mode == Program.Mode.Install && install.Package == package, "package");
            Program.Request verify = Program.Parse(new[] { "--verify", package });
            Check(verify.Mode == Program.Mode.Verify && verify.Package == package, "verify");
            foreach (string[] bad in new[]
            {
                new[] { "" }, new[] { " " }, new[] { "--verify" }, new[] { "--UNINSTALL" }, new[] { "/uninstall" },
                new[] { "--uninstall", "--silent" }, new[] { "--uninstall", scratch }, new[] { "--uninstall", package },
                new[] { "--root", scratch }, new[] { "--quiet" }, new[] { "-x.wfu" }, new[] { package, package },
                new[] { other }, new[] { scratch }, new[] { "--verify", other }, new[] { "a|b.wfu" },
                new[] { "\\\\?\\" + package }, new[] { Path.Combine(scratch, "missing.wfu") }
            })
                Throws<ArgumentException>(delegate { Program.Parse(bad); }, "accepted: " + string.Join(" ", bad));
            Check(Program.Arguments(install) == "\"" + package + "\"", "quoted package");
            Check(Program.Arguments(Program.Parse(new string[0])) == "--manage", "installed copy manages");
            Throws<ArgumentException>(delegate { Program.Arguments(verify); }, "verify handed off");
        }

        private static void Folders()
        {
            foreach (string bad in new[] { null, "", "relative", "C:", "C:relative", "C:\\", "\\rooted", "C:\\missing-" + Guid.NewGuid() })
                Throws<InvalidOperationException>(delegate { Program.CheckedFolder(bad, "Test"); }, "folder accepted: " + bad);
            Check(Program.CheckedFolder(Environment.SystemDirectory, "Test") == Environment.SystemDirectory, "folder");
        }

        private static void Files(string scratch)
        {
            string one = Path.Combine(scratch, "one");
            string two = Path.Combine(scratch, "two");
            File.WriteAllText(one, "same");
            File.WriteAllText(two, "same");
            using (FileStream stream = Program.OpenShared(one))
            {
                Check(Program.SameFile(stream, one.ToUpperInvariant()), "same file");
                Check(!Program.SameFile(stream, two), "equal content is not the same file");
                Check(!Program.SameFile(stream, one + "-missing"), "missing file");
                Throws<IOException>(delegate { File.Delete(one); }, "pinned file deleted");
                Throws<IOException>(delegate { File.WriteAllText(one, "changed"); }, "pinned file written");
            }
        }

        private static void StaleCopies(string scratch)
        {
            string temporary = Path.Combine(scratch, "stale");
            string ours = Copy(temporary, Guid.NewGuid().ToString("N"), Program.CopyName);
            string badName = Copy(temporary, "notes", Program.CopyName);
            string foreign = Copy(temporary, Guid.NewGuid().ToString("N"), "notes.txt");
            string extra = Copy(temporary, Guid.NewGuid().ToString("N"), Program.CopyName);
            File.WriteAllText(Path.Combine(extra, "notes.txt"), "keep");
            string busy = Copy(temporary, Guid.NewGuid().ToString("N"), Program.CopyName);
            using (Program.OpenShared(Path.Combine(busy, Program.CopyName)))
                Program.RemoveStaleCopies(temporary);
            Check(!Directory.Exists(ours), "stale copy kept");
            Check(File.Exists(Path.Combine(badName, Program.CopyName)), "other folder removed");
            Check(File.Exists(Path.Combine(foreign, "notes.txt")), "unknown file removed");
            Check(Directory.GetFiles(extra).Length == 2, "mixed folder changed");
            Check(File.Exists(Path.Combine(busy, Program.CopyName)), "busy copy removed");
            Program.RemoveStaleCopies(Path.Combine(scratch, "missing"));
        }

        private static string Copy(string temporary, string id, string file)
        {
            string folder = Path.Combine(temporary, Program.CopyPrefix + id);
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, file), "x");
            return folder;
        }

        private static void HandoffCopy(string scratch)
        {
            string self = Assembly.GetExecutingAssembly().Location;
            string temporary = Path.Combine(scratch, "handoff");
            string planted = Path.Combine(scratch, "empty.exe");
            File.WriteAllText(planted, "");
            using (FileStream empty = Program.OpenShared(planted))
                Throws<InvalidDataException>(delegate { Program.Handoff(empty, temporary, "--uninstall"); }, "empty setup");
            File.WriteAllText(planted, "not a program");
            using (FileStream broken = Program.OpenShared(planted))
                Throws<System.ComponentModel.Win32Exception>(delegate { Program.Handoff(broken, temporary, "--uninstall"); }, "broken setup");
            Check(Directory.GetFileSystemEntries(temporary).Length == 0, "failed copy left behind");

            using (FileStream source = Program.OpenShared(self))
            using (Process process = Program.Handoff(source, temporary, "--uninstall"))
            {
                Check(process.WaitForExit(20000), "copy did not exit");
                Check(process.ExitCode == 23, "copy options or folder: " + process.ExitCode);
            }
            string[] folders = Directory.GetDirectories(temporary);
            Check(folders.Length == 1, "one private copy");
            DirectorySecurity security = Directory.GetAccessControl(folders[0]);
            Check(security.AreAccessRulesProtected, "copy folder inherits access");
            SecurityIdentifier user = WindowsIdentity.GetCurrent().User;
            SecurityIdentifier system = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
            foreach (FileSystemAccessRule rule in security.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                Check(rule.IdentityReference.Equals(user) || rule.IdentityReference.Equals(system), "copy folder access");
            // Windows can keep the image open briefly after the process exits.
            for (int i = 0; i < 50 && Directory.Exists(folders[0]); i++)
            {
                Program.RemoveStaleCopies(temporary);
                System.Threading.Thread.Sleep(100);
            }
            Check(!Directory.Exists(folders[0]), "finished copy kept");
        }

        private static void SeparateCopy(string scratch)
        {
            InstallLayout layout = new InstallLayout(Path.Combine(scratch, "root"),
                Path.Combine(scratch, "programs"), Path.Combine(scratch, "desktop"));
            string self = Assembly.GetExecutingAssembly().Location;
            Program.RequireSeparateCopy(layout, self, 0);
            Directory.CreateDirectory(layout.Root);
            File.WriteAllText(layout.SetupExe, "installed");
            Throws<InvalidOperationException>(delegate { Program.RequireSeparateCopy(layout, layout.SetupExe.ToUpperInvariant(), 0); }, "installed setup");
            Program.RequireSeparateCopy(layout, self, 0);
            using (Program.OpenShared(layout.SetupExe))
                Throws<IOException>(delegate { Program.RequireSeparateCopy(layout, self, 200); }, "setup in use");
            Check(File.ReadAllText(layout.SetupExe) == "installed", "probe changed setup");
        }

        // Windows may cache folders within a process, so each lookup uses a new one.
        private static void EnvironmentReset(string scratch)
        {
            string expected = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string profile = Path.Combine(scratch, "profile");
            string redirected = Path.Combine(profile, "AppData\\Local");
            Directory.CreateDirectory(redirected);
            Check(string.Equals(Lookup("folder", profile), redirected + "|caller", StringComparison.OrdinalIgnoreCase),
                "redirection not simulated");
            Check(Lookup("reset-folder", profile) == expected + "|", "caller redirected a folder");
        }

        private static string Lookup(string mode, string profile)
        {
            ProcessStartInfo start = new ProcessStartInfo(Assembly.GetExecutingAssembly().Location, mode + " child");
            start.UseShellExecute = false;
            start.RedirectStandardOutput = true;
            start.EnvironmentVariables["USERPROFILE"] = profile;
            start.EnvironmentVariables["WAYFINCH_TEST"] = "caller";
            using (Process process = Process.Start(start))
            {
                string output = process.StandardOutput.ReadToEnd().Trim();
                process.WaitForExit();
                return output;
            }
        }

        private static void Check(bool value, string message)
        {
            if (!value) throw new Exception("Failed: " + message);
            count++;
        }

        private static void Throws<T>(Action action, string message) where T : Exception
        {
            try { action(); }
            catch (T) { count++; return; }
            throw new Exception("Failed: " + message);
        }
    }
}
