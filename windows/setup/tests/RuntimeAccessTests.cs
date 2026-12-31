// SPDX-License-Identifier: MPL-2.0
// Usage: RuntimeAccessTests.exe SCRATCH_DIRECTORY
// Works only in a new folder inside the given directory, and removes it.
using System;
using System.Diagnostics;
using System.IO;
using System.Security.AccessControl;
using System.Security.Principal;

namespace Wayfinch.Setup
{
    internal static class RuntimeAccessTests
    {
        private const string Install = "S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646";
        private const string Lpac = "S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798";
        private const string AllPackages = "S-1-15-2-1";
        private const InheritanceFlags Inherit = InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit;

        private static string scratch;
        private static int failures;

        private static int Main(string[] args)
        {
            if (args.Length != 1 || !Directory.Exists(args[0]))
            {
                Console.Error.WriteLine("Pass an existing scratch directory");
                return 2;
            }
            scratch = Path.Combine(Path.GetFullPath(args[0]), "run-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(scratch);
            try
            {
                Run("grant is exact and inherited", GrantIsExact);
                Run("verified tree survives moves and module installs", MovesAndModules);
                Run("verification changes nothing and works on open files", VerifyIsPassive);
                Run("grant refuses anything but a fresh directory", GrantRefusals);
                Run("bad paths", BadPaths);
                Run("redirected directories", Redirected);
                Run("redirected descendants", RedirectedDescendants);
                Run("missing access", MissingAccess);
                Run("altered access", AlteredAccess);
                Run("sandbox write access", SandboxWrites);
            }
            finally
            {
                Directory.Delete(scratch, true);
            }
            Console.WriteLine(failures == 0 ? "All tests passed" : failures + " failed");
            return failures == 0 ? 0 : 1;
        }

        private static void GrantIsExact()
        {
            string parent = New();
            string sibling = Path.Combine(parent, "sibling");
            Directory.CreateDirectory(sibling);
            string browser = Path.Combine(parent, "browser");
            Directory.CreateDirectory(browser);
            string parentBefore = Sddl(parent), siblingBefore = Sddl(sibling), before = Sddl(browser);
            RuntimeAccess.Grant(browser);
            RuntimeAccess.Verify(browser);
            string after = Sddl(browser);
            foreach (string sid in new[] { Install, Lpac })
            {
                string ace = "(A;OICI;0x1200a9;;;" + sid + ")";
                Equal(1, Count(after, sid));
                if (Count(after, ace) != 1) throw new Exception("Expected " + ace + " in " + after);
                after = after.Replace(ace, "");
            }
            // Beyond the two grants, the access rules are as they were.
            Equal(before.Substring(before.IndexOf('(')), after.Substring(after.IndexOf('(')));
            Equal(parentBefore, Sddl(parent));
            Equal(siblingBefore, Sddl(sibling));
            Fill(browser);
            RuntimeAccess.Verify(browser);
            foreach (string sid in new[] { Install, Lpac })
            {
                foreach (string path in Directory.GetFiles(browser, "*", SearchOption.AllDirectories))
                    Equal(1, Count(Sddl(path), "(A;ID;0x1200a9;;;" + sid + ")"));
                foreach (string path in Directory.GetDirectories(browser))
                    Equal(1, Count(Sddl(path), "(A;OICIID;0x1200a9;;;" + sid + ")"));
            }
        }

        private static void MovesAndModules()
        {
            string parent = New();
            string staging = Path.Combine(parent, "staging");
            string browser = Path.Combine(staging, "browser");
            Directory.CreateDirectory(browser);
            RuntimeAccess.Grant(browser);
            Fill(browser);
            string current = Path.Combine(parent, "Current");
            Directory.Move(staging, current);
            browser = Path.Combine(current, "browser");
            // As the browser does: a temporary file next to its final name.
            string modules = Path.Combine(browser, "wayfinch-modules");
            File.WriteAllText(Path.Combine(modules, "new.tmp"), "synthetic");
            File.Move(Path.Combine(modules, "new.tmp"), Path.Combine(modules, "recall.dll"));
            RuntimeAccess.Verify(browser);
            RuntimeAccess.Verify(browser + "\\");
        }

        private static void VerifyIsPassive()
        {
            string browser = Staged();
            string pak = Path.Combine(browser, "resources.pak");
            string before = Sddl(browser) + Sddl(pak);
            using (new FileStream(pak, FileMode.Open, FileAccess.Read, FileShare.Read))
                RuntimeAccess.Verify(browser);
            Equal(before, Sddl(browser) + Sddl(pak));
        }

        private static void GrantRefusals()
        {
            string browser = New();
            string file = Path.Combine(browser, "existing");
            File.WriteAllText(file, "");
            string before = Sddl(browser);
            Refuses(delegate { RuntimeAccess.Grant(browser); }, "not empty");
            Refuses(delegate { RuntimeAccess.Grant(file); }, "Not a directory");
            Refuses(delegate { RuntimeAccess.Verify(file); }, "Not a directory");
            Equal(before, Sddl(browser));

            string again = New();
            RuntimeAccess.Grant(again);
            Refuses(delegate { RuntimeAccess.Grant(again); }, "not new");
            RuntimeAccess.Verify(again);
        }

        private static void BadPaths()
        {
            foreach (string bad in new[] { "", "browser", @"C:", @"C:\", @"C:\x\..", @"C:browser", @"\browser",
                                           @"\\server\share\browser", @"\\?\C:\browser" })
            {
                string path = bad;
                Refuses(delegate { RuntimeAccess.Grant(path); }, "The browser directory");
                Refuses(delegate { RuntimeAccess.Verify(path); }, "The browser directory");
            }
            Refuses(delegate { RuntimeAccess.Grant(null); }, "browserDir");
            string missing = Path.Combine(New(), "missing");
            Refuses(delegate { RuntimeAccess.Grant(missing); }, "Could not check");
            Refuses(delegate { RuntimeAccess.Verify(missing); }, "Could not check");
            Equal(false, Directory.Exists(missing));
        }

        private static void Redirected()
        {
            string parent = New();
            string real = Path.Combine(parent, "real");
            string browser = Path.Combine(real, "browser");
            Directory.CreateDirectory(browser);
            string link = Path.Combine(parent, "link");
            string direct = Path.Combine(parent, "direct");
            Junction(link, real);
            Junction(direct, browser);
            try
            {
                string before = Sddl(browser);
                foreach (string item in new[] { direct, Path.Combine(link, "browser") })
                {
                    string path = item;
                    Refuses(delegate { RuntimeAccess.Grant(path); }, "redirected");
                    Refuses(delegate { RuntimeAccess.Verify(path); }, "redirected");
                }
                Equal(before, Sddl(browser));
            }
            finally
            {
                Directory.Delete(link);
                Directory.Delete(direct);
            }
        }

        private static void RedirectedDescendants()
        {
            string browser = Staged();
            string target = New();
            string link = Path.Combine(browser, "linked");
            Junction(link, target);
            try { Refuses(delegate { RuntimeAccess.Verify(browser); }, "redirected"); }
            finally { Directory.Delete(link); }
            RuntimeAccess.Verify(browser);
        }

        private static void MissingAccess()
        {
            string plain = New();
            Refuses(delegate { RuntimeAccess.Verify(plain); }, "Missing");
            foreach (string name in new[] { "resources.pak", "chrome.dll", @"locales\en-US.pak", @"wayfinch-modules\blocking.dll" })
            {
                // Files moved in from elsewhere keep their own access rules.
                string browser = Staged();
                string file = Path.Combine(browser, name);
                string outside = Path.Combine(New(), "outside");
                File.WriteAllText(outside, "");
                File.Delete(file);
                File.Move(outside, file);
                Refuses(delegate { RuntimeAccess.Verify(browser); }, "Missing");
            }
        }

        private static void AlteredAccess()
        {
            string browser = Staged();
            string file = Path.Combine(browser, "chrome.dll");
            FileSecurity security = File.GetAccessControl(file, AccessControlSections.Access);
            security.SetAccessRuleProtection(true, true);
            File.SetAccessControl(file, security);
            // Same rights, but no longer inherited from the browser directory.
            Refuses(delegate { RuntimeAccess.Verify(browser); }, "Unexpected");

            foreach (FileSystemRights rights in new[] { FileSystemRights.Modify, FileSystemRights.Read })
            {
                string other = New();
                Allow(other, Install, rights, Inherit);
                Allow(other, Lpac, FileSystemRights.ReadAndExecute, Inherit);
                Refuses(delegate { RuntimeAccess.Verify(other); }, "access");
                Refuses(delegate { RuntimeAccess.Grant(other); }, rights == FileSystemRights.Modify ? "more than" : "not new");
            }

            string shallow = New();
            Allow(shallow, Install, FileSystemRights.ReadAndExecute, Inherit);
            Allow(shallow, Lpac, FileSystemRights.ReadAndExecute, InheritanceFlags.None);
            Refuses(delegate { RuntimeAccess.Verify(shallow); }, "Unexpected");

            string one = New();
            Allow(one, Install, FileSystemRights.ReadAndExecute, Inherit);
            Refuses(delegate { RuntimeAccess.Verify(one); }, "Missing");

            string denied = Staged();
            string pak = Path.Combine(denied, "resources.pak");
            security = File.GetAccessControl(pak, AccessControlSections.Access);
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(Install),
                FileSystemRights.ReadData, AccessControlType.Deny));
            File.SetAccessControl(pak, security);
            Refuses(delegate { RuntimeAccess.Verify(denied); }, "Unexpected");
        }

        private static void SandboxWrites()
        {
            string parent = New();
            Allow(parent, AllPackages, FileSystemRights.Modify, Inherit);
            string browser = Path.Combine(parent, "browser");
            Directory.CreateDirectory(browser);
            string before = Sddl(browser);
            Refuses(delegate { RuntimeAccess.Grant(browser); }, "more than read and execute");
            Equal(before, Sddl(browser));

            string staged = Staged();
            Allow(Path.Combine(staged, "locales"), AllPackages, FileSystemRights.Write, Inherit);
            Refuses(delegate { RuntimeAccess.Verify(staged); }, "more than read and execute");
        }

        private static string New()
        {
            string path = Path.Combine(scratch, Guid.NewGuid().ToString("N").Substring(0, 12));
            Directory.CreateDirectory(path);
            return path;
        }

        private static string Staged()
        {
            string browser = New();
            RuntimeAccess.Grant(browser);
            Fill(browser);
            RuntimeAccess.Verify(browser);
            return browser;
        }

        private static void Fill(string browser)
        {
            Directory.CreateDirectory(Path.Combine(browser, "locales"));
            Directory.CreateDirectory(Path.Combine(browser, "wayfinch-modules"));
            foreach (string name in new[] { "wayfinch.exe", "wayfinch.dll", "chrome.dll", "chrome_elf.dll", "resources.pak",
                                            "icudtl.dat", @"locales\en-US.pak", @"wayfinch-modules\blocking.dll" })
                File.WriteAllText(Path.Combine(browser, name), "synthetic");
        }

        private static void Allow(string path, string sid, FileSystemRights rights, InheritanceFlags inherit)
        {
            DirectorySecurity security = Directory.GetAccessControl(path, AccessControlSections.Access);
            security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid), rights, inherit,
                PropagationFlags.None, AccessControlType.Allow));
            Directory.SetAccessControl(path, security);
        }

        private static string Sddl(string path)
        {
            // FileSecurity would drop the inheritance flags of a directory.
            FileSystemSecurity security;
            if (Directory.Exists(path)) security = Directory.GetAccessControl(path, AccessControlSections.Access);
            else security = File.GetAccessControl(path, AccessControlSections.Access);
            return security.GetSecurityDescriptorSddlForm(AccessControlSections.Access);
        }

        private static void Junction(string link, string target)
        {
            ProcessStartInfo start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                "/d /c mklink /J \"" + link + "\" \"" + target + "\"");
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            using (Process process = Process.Start(start))
            {
                process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                Equal(0, process.ExitCode);
            }
        }

        private static int Count(string text, string part)
        {
            return text.Split(new[] { part }, StringSplitOptions.None).Length - 1;
        }

        private static void Equal(object expected, object actual)
        {
            if (!expected.Equals(actual)) throw new Exception("Expected " + expected + ", got " + actual + "\n" + new StackTrace(true));
        }

        private static void Refuses(Action action, string message)
        {
            try { action(); }
            catch (Exception error)
            {
                if (error.Message.IndexOf(message, StringComparison.Ordinal) >= 0) return;
                throw new Exception("Expected a refusal with \"" + message + "\", got: " + error);
            }
            throw new Exception("Expected a refusal with \"" + message + "\"");
        }

        private static void Run(string name, Action test)
        {
            try
            {
                test();
                Console.WriteLine("ok   " + name);
            }
            catch (Exception error)
            {
                failures++;
                Console.WriteLine("FAIL " + name + ": " + error);
            }
        }
    }
}
