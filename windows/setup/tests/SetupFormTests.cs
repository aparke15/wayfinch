// SPDX-License-Identifier: MPL-2.0
// Drives SetupForm with synthetic actions on a separate desktop that is never shown.
// Nothing here installs, registers or starts Wayfinch.
// Compile with windows/setup/*.cs, a ReleaseKey and /main:Wayfinch.Setup.SetupFormTests.
// Run with one argument, a scratch folder for the screenshots.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace Wayfinch.Setup
{
    internal static class SetupFormTests
    {
        private static string output;
        private static int checks;
        private static readonly List<string> failures = new List<string>();

        private sealed class Fake : ISetupActions
        {
            internal Release Now, Saved, Package;
            internal Exception NowError, SavedError, PresentError, PackageError, WorkError, OpenError, ModulesError;
            internal Choices Remembered = new Choices();

            internal bool Default;
            internal bool Leftover; // Something to remove, with or without a browser.
            internal string Pick;
            internal readonly ManualResetEvent Gate = new ManualResetEvent(true);
            internal readonly ManualResetEvent Reading = new ManualResetEvent(true);
            internal int Installs, Changes, Rollbacks, Uninstalls, Opened, Defaults, WorkerThread;
            internal ApartmentState Apartment;
            internal string InstalledPackage;
            internal Choices Used;
            internal readonly List<string> Modules = new List<string>();
            internal readonly List<string> Removed = new List<string>(); // Every attempt.
            internal int ModuleReads;
            internal int StopAt = 100;

            public string Location { get { return @"C:\Users\Sample\AppData\Local\Programs\Wayfinch Development"; } }
            public string ProfileLocation { get { return @"C:\Users\Sample\AppData\Local\Wayfinch\Development\User Data"; } }
            public bool HasInstallation()
            {
                if (PresentError != null) throw PresentError;
                return Leftover || Now != null || Saved != null;
            }

            public Release Installed() { Reading.WaitOne(); if (NowError != null) throw NowError; return Now; }
            public Release Previous() { if (SavedError != null) throw SavedError; return Saved; }
            public Choices Options() { return Remembered; }
            public Release Inspect(string path) { if (PackageError != null) throw PackageError; return Package; }

            private void Run(Action<int, string> report)
            {
                WorkerThread = Thread.CurrentThread.ManagedThreadId;
                Apartment = Thread.CurrentThread.GetApartmentState();
                for (int i = 0; i <= StopAt; i++) report(i, "Verifying the new files");
                Gate.WaitOne();
                if (WorkError != null) throw WorkError;
            }

            public void Install(string path, Choices options, Action<int, string> report)
            {
                Installs++;
                InstalledPackage = path;
                Used = options;
                Run(report);
                Saved = Now;
                Now = Package;
                Remembered = options;
            }

            public void ChangeOptions(Choices options, Action<int, string> report)
            {
                Changes++;
                Used = options;
                Run(report);
                Remembered = options;
            }

            public void Rollback(Action<int, string> report)
            {
                Rollbacks++;
                Run(report);
                Release old = Now;
                Now = Saved;
                Saved = old;
            }

            public string[] InstalledModules()
            {
                ModuleReads++;
                if (ModulesError != null) throw ModulesError;
                return Modules.ToArray();
            }

            public void RemoveModule(string module, Action<int, string> report)
            {
                Removed.Add(module);
                Run(report);
                Modules.Remove(module);
            }

            public void Uninstall(Action<int, string> report)
            {
                Uninstalls++;
                if (WorkError != null && Leftover) Now = Saved = null; // Fails after the browser has gone.
                Run(report);
                Now = Saved = null;
                Leftover = false;
            }

            public bool IsDefault() { return Default; }
            public void OpenDefaultApps() { Defaults++; if (OpenError != null) throw OpenError; }
            public void OpenBrowser() { Opened++; if (OpenError != null) throw OpenError; }
            public string PickPackage(IWin32Window owner) { return Pick; }
        }

        private static Release Build(int build, params string[] optional)
        {
            List<ReleaseFile> files = new List<ReleaseFile>();
            files.Add(new ReleaseFile("browser/wayfinch.exe", 1, new string('0', 64)));
            foreach (string id in optional)
                files.Add(new ReleaseFile("packages/" + id + ".dll", 1, new string('0', 64)));
            return new Release(build, "0.1.0." + build, files.ToArray());
        }

        private static void Check(bool value, string name)
        {
            checks++;
            if (!value) { failures.Add(name); Console.WriteLine("FAIL " + name); }
        }

        private static void Until(Func<bool> done, string name)
        {
            Stopwatch clock = Stopwatch.StartNew();
            while (!done() && clock.ElapsedMilliseconds < 5000) { Application.DoEvents(); Thread.Sleep(2); }
            Application.DoEvents();
            Check(done(), name);
        }

        private static IEnumerable<Control> All(Control root)
        {
            foreach (Control child in root.Controls)
            {
                yield return child;
                foreach (Control nested in All(child)) yield return nested;
            }
        }

        private static string Words(Form form)
        {
            StringBuilder text = new StringBuilder();
            foreach (Control control in All(form)) text.Append(control.Text.Replace("&", "")).Append('\n');
            return text.ToString();
        }

        private static bool Shows(Form form, string text) { return Words(form).Contains(text); }

        private static T Find<T>(Form form, string text) where T : Control
        {
            foreach (Control control in All(form))
                if (control is T && control.Text.Replace("&", "").StartsWith(text, StringComparison.Ordinal)) return (T)control;
            throw new InvalidOperationException("No control named " + text + " in:\n" + Words(form));
        }

        private static void Click(Form form, string text)
        {
            Find<SetupButton>(form, text).PerformClick();
            Application.DoEvents();
        }

        // Real key messages to the focused control, through the same preprocessing as a message loop.
        private static void Press(Form form, Keys key)
        {
            Control at = form;
            while (at is ContainerControl && ((ContainerControl)at).ActiveControl != null) at = ((ContainerControl)at).ActiveControl;
            PostMessage(at.Handle, 0x0100, (IntPtr)(int)key, IntPtr.Zero);
            PostMessage(at.Handle, 0x0101, (IntPtr)(int)key, (IntPtr)unchecked((int)0xC0000001));
            Application.DoEvents();
        }

        private static SetupForm Open(Fake fake, string package, bool uninstall, SetupTheme theme, float scale, string heading)
        {
            SetupForm form = new SetupForm(fake, package, uninstall, theme, scale);
            form.Show();
            if (heading != null) Until(delegate { return Shows(form, heading); }, "opens " + heading);
            return form;
        }

        private static SetupForm Open(Fake fake, string package, bool uninstall, string heading)
        {
            return Open(fake, package, uninstall, SetupTheme.Saffron(false), 1, heading);
        }

        private static void Inspect(Form form, string name)
        {
            HashSet<char> keys = new HashSet<char>();
            foreach (Control control in All(form))
            {
                if (control is SetupText)
                    Check(control.Height >= control.GetPreferredSize(new Size(control.Width, 0)).Height, name + ": clipped text " + control.Text);
                Control parent = control.Parent;
                bool scrolls = parent is SetupStack;
                Check(control.Left >= 0 && control.Right <= parent.ClientSize.Width &&
                    (scrolls || (control.Top >= 0 && control.Bottom <= parent.ClientSize.Height)),
                    name + ": outside its parent: " + control.GetType().Name + " " + control.Text);
                foreach (Control other in parent.Controls)
                    if (other != control) Check(!other.Bounds.IntersectsWith(control.Bounds) || control.Height == 0 || other.Height == 0,
                        name + ": overlap " + control.GetType().Name + control.Bounds + " / " + other.GetType().Name + other.Bounds);
                if (control is ButtonBase)
                {
                    int at = control.Text.IndexOf('&');
                    if (at >= 0) Check(keys.Add(Char.ToLowerInvariant(control.Text[at + 1])), name + ": repeated access key " + control.Text);
                }
            }
        }

        private static void Shot(Form form, string name)
        {
            Application.DoEvents();
            Inspect(form, name);
            SetupText note = Find<SetupText>(form, "Unsigned developer preview");
            Check(note.Height < 2 * note.Font.Height, name + ": footer note wraps");
            foreach (Control control in All(form))
            {
                SetupStack stack = control as SetupStack;
                if (stack == null) continue;
                foreach (Control child in stack.Controls)
                    Check(Math.Abs(stack.ClientSize.Width - child.Right - child.Left) <= 1, name + ": uneven side margins");
            }
            using (Bitmap whole = new Bitmap(form.Width, form.Height))
            {
                form.DrawToBitmap(whole, new Rectangle(Point.Empty, form.Size));
                Point origin = form.PointToScreen(Point.Empty);
                Rectangle client = new Rectangle(origin.X - form.Left, origin.Y - form.Top, form.ClientSize.Width, form.ClientSize.Height);
                using (Bitmap crop = whole.Clone(client, PixelFormat.Format24bppRgb))
                    crop.Save(Path.Combine(output, name + ".png"), ImageFormat.Png);
            }
        }

        private static double Contrast(Color a, Color b)
        {
            double x = Light(a), y = Light(b);
            return (Math.Max(x, y) + .05) / (Math.Min(x, y) + .05);
        }

        private static double Light(Color color)
        {
            double[] parts = { color.R / 255.0, color.G / 255.0, color.B / 255.0 };
            for (int i = 0; i < 3; i++) parts[i] = parts[i] <= .04045 ? parts[i] / 12.92 : Math.Pow((parts[i] + .055) / 1.055, 2.4);
            return .2126 * parts[0] + .7152 * parts[1] + .0722 * parts[2];
        }

        private static void Themes()
        {
            foreach (bool dark in new[] { false, true })
            {
                SetupTheme theme = SetupTheme.Saffron(dark);
                foreach (Color back in new[] { theme.Paper, theme.Band })
                {
                    Check(Contrast(theme.Ink, back) >= 7, "ink contrast " + dark);
                    Check(Contrast(theme.Muted, back) >= 4.5, "muted contrast " + dark);
                }
                Check(Contrast(theme.PrimaryText, theme.Primary) >= 4.5, "primary contrast " + dark);
                Check(Contrast(theme.DangerText, theme.Danger) >= 4.5, "danger contrast " + dark);
                Check(Contrast(theme.Field, theme.Paper) >= 3, "control edge contrast " + dark);
            }
        }

        private static void Install()
        {
            Fake fake = new Fake();
            fake.Package = Build(1, "blocking", "recall");
            fake.Reading.Reset();
            SetupForm form = Open(fake, "Wayfinch.wfu", false, "Checking this PC");
            Check(!Shows(form, "Install Wayfinch"), "waits for the check");
            fake.Reading.Set();
            Until(delegate { return Shows(form, "Install Wayfinch"); }, "install page");
            Shot(form, "01-install");
            Check(Find<SetupCheck>(form, "Add to the Start").Checked, "Start menu starts checked");
            Check(!Find<SetupCheck>(form, "Add a desktop").Checked, "desktop starts unchecked");
            Check(Find<SetupCheck>(form, "List").Checked, "registration starts checked");
            Check(form.ActiveControl == Find<SetupCheck>(form, "Add to the Start"), "first choice has focus");
            Press(form, Keys.Tab);
            Check(form.ActiveControl == Find<SetupCheck>(form, "Add a desktop"), "Tab reaches desktop");
            Press(form, Keys.Tab);
            Press(form, Keys.Space);
            Check(!Find<SetupCheck>(form, "List").Checked, "Space changes registration");
            Press(form, Keys.Tab);
            Check(form.ActiveControl == Find<SetupButton>(form, "Install"), "Tab reaches Install");
            Check(fake.Installs == 0, "nothing starts without Install");

            fake.Gate.Reset();
            fake.StopAt = 62;
            Press(form, Keys.Enter);
            Until(delegate { return Shows(form, "(62%)"); }, "progress arrives");
            Check(form.Busy && fake.Installs == 1, "install runs once");
            Check(fake.WorkerThread != Thread.CurrentThread.ManagedThreadId && fake.Apartment == ApartmentState.STA, "work leaves the UI thread");
            form.Close();
            Application.DoEvents();
            Check(!form.IsDisposed && form.Visible && Shows(form, "still working"), "closing waits for setup");
            Shot(form, "02-installing");
            fake.Gate.Set();
            Until(delegate { return Shows(form, "Wayfinch is installed"); }, "install finishes");
            Check(fake.Used.StartMenu && !fake.Used.Desktop && !fake.Used.Register, "choices pass through");
            Check(!Shows(form, "Default apps"), "no default prompt when unregistered");
            Check(fake.Opened == 0 && fake.Defaults == 0, "finishing opens nothing");
            Press(form, Keys.Escape);
            Check(form.IsDisposed, "Escape closes when idle");

            fake = new Fake();
            fake.Package = Build(1, "blocking", "recall");
            form = Open(fake, "Wayfinch.wfu", false, "Install Wayfinch");
            Click(form, "Install");
            Until(delegate { return Shows(form, "Wayfinch is installed"); }, "default install finishes");
            Shot(form, "03-installed");
            Click(form, "Open Default apps");
            Check(fake.Defaults == 1 && fake.Opened == 0 && !form.IsDisposed, "Default apps opens only on request");
            Click(form, "Open Wayfinch");
            Check(fake.Opened == 1 && form.IsDisposed, "Open Wayfinch opens once and closes setup");
        }

        private static void MissingPackage()
        {
            Fake fake = new Fake();
            SetupForm form = Open(fake, null, false, "Choose the Wayfinch package");
            Shot(form, "04-choose-package");
            fake.Pick = "bad.wfu";
            fake.PackageError = new InvalidDataException("The package signature is not valid.");
            Click(form, "Choose package");
            Until(delegate { return Shows(form, "signature is not valid"); }, "bad package explained");
            Shot(form, "05-bad-package");
            fake.PackageError = null;
            fake.Package = Build(1);
            fake.Pick = "good.wfu";
            Click(form, "Choose package");
            Until(delegate { return Shows(form, "Install Wayfinch"); }, "good package accepted");
            Check(Shows(form, "no optional features"), "base-only package described");
            Click(form, "Install");
            Until(delegate { return Shows(form, "Wayfinch is installed"); }, "picked package installs");
            Check(fake.InstalledPackage == "good.wfu", "installs the chosen package");
            form.Close();
        }

        private static void Maintain()
        {
            Fake fake = new Fake();
            fake.Now = Build(2, "blocking", "recall");
            fake.Saved = Build(1);
            fake.Remembered.StartMenu = false;
            fake.Remembered.Desktop = true;
            SetupForm form = Open(fake, null, false, "Manage Wayfinch");
            Shot(form, "06-manage");

            fake.Pick = "same.wfu";
            fake.Package = Build(2);
            Click(form, "Choose package");
            Until(delegate { return Shows(form, "You already have this build"); }, "same build refused");
            fake.Package = Build(1);
            Click(form, "Choose another");
            Until(delegate { return Shows(form, "older than your copy"); }, "older build refused");
            Shot(form, "07-older-package");
            fake.Package = Build(3, "blocking");
            Click(form, "Choose another");
            Until(delegate { return Shows(form, "To version 0.1.0.3"); }, "update confirmation");
            Check(fake.Installs == 0, "update waits for confirmation");
            Shot(form, "08-update");
            fake.WorkError = new IOException("Wayfinch is open. Close all of its windows.");
            Click(form, "Update");
            Until(delegate { return Shows(form, "wasn’t updated"); }, "failure explained");
            Check(Shows(form, "Version 0.1.0.2, build 2 is installed"), "failure states what is installed");
            Shot(form, "09-update-error");
            fake.WorkError = null;
            Click(form, "Try again");
            Until(delegate { return Shows(form, "Wayfinch is updated"); }, "retry succeeds");
            Check(!fake.Used.StartMenu && fake.Used.Desktop && fake.Used.Register, "update keeps choices");
            Shot(form, "10-updated");
            Check(fake.Opened == 0 && fake.Defaults == 0, "update opens nothing");
            form.Close();

            form = Open(fake, null, false, "Manage Wayfinch");
            Click(form, "Go back");
            Check(Shows(form, "isn’t rolled back") && fake.Rollbacks == 0, "rollback asks first");
            Shot(form, "11-rollback");
            Check(form.ActiveControl == Find<SetupButton>(form, "Cancel"), "rollback starts on Cancel");
            Click(form, "Use version");
            Until(delegate { return Shows(form, "Wayfinch changed versions"); }, "rollback finishes");
            Check(fake.Rollbacks == 1 && Shows(form, "Version 0.1.0.2"), "rollback reports the active version");
            form.Close();

            form = Open(fake, null, false, "Manage Wayfinch");
            Check(Shows(form, "Return to version 0.1.0.3"), "newer saved copy named correctly");
            form.Close();
        }

        private static void Uninstall()
        {
            Fake fake = new Fake();
            fake.Now = Build(2);
            SetupForm form = Open(fake, null, true, "Uninstall Wayfinch?");
            Shot(form, "12-uninstall");
            Check(form.AcceptButton == null, "no default button for uninstall");
            Press(form, Keys.Enter);
            Check(form.IsDisposed && fake.Uninstalls == 0, "Enter cancels a requested uninstall");

            form = Open(fake, null, true, "Uninstall Wayfinch?");
            Click(form, "Uninstall");
            Until(delegate { return Shows(form, "Wayfinch is uninstalled"); }, "uninstall finishes");
            Check(fake.Uninstalls == 1 && Shows(form, fake.ProfileLocation), "uninstall points to the kept profile");
            Shot(form, "13-uninstalled");
            form.Close();
            form = Open(fake, null, true, "Wayfinch isn’t installed");
            form.Close();
        }

        private static string Kept(Fake fake)
        {
            Choices now = fake.Remembered;
            return (now.StartMenu ? "S" : "-") + (now.Desktop ? "D" : "-") + (now.Register ? "L" : "-");
        }

        private static void Options()
        {
            Fake fake = new Fake();
            fake.Now = Build(2, "blocking", "recall");
            fake.Saved = Build(1);
            SetupForm form = Open(fake, null, false, "Manage Wayfinch");
            Click(form, "Change");
            Check(form.ActiveControl == Find<SetupCheck>(form, "Show in the Start"), "options start on the first choice");
            Check(!Find<SetupButton>(form, "Save").Enabled, "nothing to save yet");
            Shot(form, "23-options");
            Press(form, Keys.Enter);
            Check(fake.Changes == 0, "Enter does nothing without a change");
            Find<SetupCheck>(form, "Show a desktop").Checked = true;
            Check(Find<SetupButton>(form, "Save").Enabled, "a change can be saved");
            Check(Kept(fake) == "S-L", "editing leaves the remembered choices alone");
            Shot(form, "24-options-changed");
            Find<SetupCheck>(form, "Show a desktop").Checked = false;
            Check(!Find<SetupButton>(form, "Save").Enabled, "undoing the change disables Save");
            Find<SetupCheck>(form, "Show a desktop").Checked = true;
            Press(form, Keys.Escape);
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "Escape declines the change");
            Check(!form.IsDisposed && fake.Changes == 0 && Kept(fake) == "S-L", "declining changes nothing");
            Click(form, "Change");
            Check(!Find<SetupCheck>(form, "Show a desktop").Checked, "declined edits are forgotten");

            Find<SetupCheck>(form, "Show a desktop").Checked = true;
            Find<SetupCheck>(form, "Show in the Start").Checked = false;
            fake.WorkError = new InvalidOperationException("Windows registration failed.");
            Click(form, "Save");
            Until(delegate { return Shows(form, "weren’t saved"); }, "failed change explained");
            Check(Kept(fake) == "S-L" && !Shows(form, "choices are saved"), "failure keeps the remembered choices");
            Shot(form, "25-options-error");
            fake.WorkError = null;
            Click(form, "Try again");
            Until(delegate { return Shows(form, "Your choices are saved"); }, "retry saves");
            Check(Kept(fake) == "-DL" && fake.Changes == 2, "retry saves the same edits");
            Check(fake.Installs == 0 && fake.Now.Build == 2 && fake.Saved.Build == 1, "both versions stay");
            Check(fake.Opened == 0 && fake.Defaults == 0, "saving opens nothing");
            Shot(form, "26-options-saved");
            Click(form, "Back to Setup");
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "saved page returns to manage");
            Click(form, "Change");
            Check(!Find<SetupCheck>(form, "Show in the Start").Checked && Find<SetupCheck>(form, "Show a desktop").Checked,
                "saved choices load again");

            // Wayfinch became the default after this window read the state.
            fake.Default = true;
            Find<SetupCheck>(form, "List").Checked = false;
            Click(form, "Save");
            Until(delegate { return Shows(form, "Wayfinch is your default browser"); }, "default browser warning");
            Check(fake.Changes == 2 && fake.Remembered.Register && fake.Defaults == 0, "warning comes before any change");
            Check(form.ActiveControl == Find<SetupButton>(form, "Back") && form.AcceptButton == null, "warning starts on Back");
            Shot(form, "27-default-warning");
            Click(form, "Open Default apps");
            Check(fake.Defaults == 1 && fake.Changes == 2 && Shows(form, "Nothing has changed yet"), "chooser opens on request only");
            Press(form, Keys.Escape);
            Check(!Find<SetupCheck>(form, "List").Checked && Find<SetupButton>(form, "Save").Enabled, "Back keeps the edits");
            Check(Kept(fake) == "-DL", "Back saves nothing");
            Click(form, "Save");
            Until(delegate { return Shows(form, "Remove from the browser list?"); }, "warning repeats");
            Click(form, "Remove from list");
            Until(delegate { return Shows(form, "Your choices are saved"); }, "listing removed on request");
            Check(Kept(fake) == "-D-" && fake.Defaults == 1 && !Shows(form, "Open Default apps"), "listing choice remembered");
            Shot(form, "28-unlisted");
            form.Close();

            fake = new Fake();
            fake.Now = Build(2);
            form = Open(fake, null, false, "Manage Wayfinch");
            Click(form, "Change");
            Find<SetupCheck>(form, "List").Checked = false;
            Click(form, "Save");
            Until(delegate { return Shows(form, "Your choices are saved"); }, "no warning when not the default");
            form.Close();

            // The browser vanishes while the choices are open.
            fake = new Fake();
            fake.Now = Build(2);
            fake.Leftover = true;
            form = Open(fake, null, false, "Manage Wayfinch");
            Click(form, "Change");
            Find<SetupCheck>(form, "List").Checked = false;
            fake.Now = null;
            Click(form, "Save");
            Until(delegate { return Shows(form, "Finish uninstalling Wayfinch?"); }, "vanished browser is noticed");
            Check(fake.Changes == 0, "nothing saved without a browser");
            form.Close();
        }

        private static void SharedFiles()
        {
            Fake fake = new Fake();
            fake.Now = Build(2, "blocking", "recall");
            fake.Saved = Build(1);
            SetupForm form = Open(fake, null, false, "Manage Wayfinch");
            Check(!Shows(form, "Shared feature files"), "no row without shared copies");
            form.Close();

            fake.Modules.AddRange(new[] { "blocking", "recall" });
            form = Open(fake, null, false, "Manage Wayfinch");
            Shot(form, "36-manage-shared");
            Click(form, "Review");
            Check(form.ActiveControl == Find<SetupButton>(form, "Back") && form.AcceptButton == null, "list starts on Back");
            Shot(form, "37-shared-files");
            Press(form, Keys.Escape);
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "Escape leaves the list");
            Click(form, "Review");
            Click(form, "Remove blocking");
            Check(Shows(form, "Remove shared request blocking?") && Shows(form, "every Wayfinch profile") &&
                Shows(form, "close every Wayfinch window") && Shows(form, "could turn back on") &&
                Shows(form, "offline package"), "consequences come first");
            Check(form.ActiveControl == Find<SetupButton>(form, "Cancel") && form.AcceptButton == null, "removal starts on Cancel");
            Shot(form, "38-remove-blocking");
            Press(form, Keys.Enter);
            Check(Shows(form, "Remove Recall") && !form.IsDisposed, "Enter cancels to the list");
            Click(form, "Remove Recall");
            Check(Shows(form, "Remove shared Recall?"), "each feature has its own confirmation");
            Shot(form, "39-remove-recall");
            Press(form, Keys.Escape);
            Check(Shows(form, "Remove blocking") && fake.Removed.Count == 0 && fake.Modules.Count == 2, "Escape removes nothing");

            Click(form, "Remove Recall");
            fake.WorkError = new IOException("Wayfinch is open. Close all of its windows.");
            Click(form, "Remove for all profiles");
            Until(delegate { return Shows(form, "Recall wasn’t removed"); }, "failed removal explained");
            Check(Shows(form, "Wayfinch is open") && fake.Modules.Count == 2, "failure leaves both copies");
            Shot(form, "40-remove-error");
            fake.WorkError = null;
            int reads = fake.ModuleReads;
            fake.Gate.Reset();
            Click(form, "Try again");
            Until(delegate { return fake.Removed.Count == 2 && Shows(form, "Removing Recall"); }, "removal shows progress");
            Check(form.Busy && fake.WorkerThread != Thread.CurrentThread.ManagedThreadId, "removal leaves the UI thread");
            form.Close();
            Check(!form.IsDisposed, "closing waits for the removal");
            fake.Gate.Set();
            Until(delegate { return Shows(form, "Recall is removed"); }, "retry removes the feature");
            Check(String.Join(",", fake.Removed.ToArray()) == "recall,recall" && String.Join(",", fake.Modules.ToArray()) == "blocking",
                "only the chosen feature is removed");
            Check(fake.ModuleReads > reads && fake.Installs + fake.Changes + fake.Rollbacks + fake.Uninstalls + fake.Opened == 0,
                "state reloads and nothing else runs");
            Shot(form, "41-removed");
            Click(form, "Back to Setup");
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "removal returns to manage");
            Click(form, "Review");
            Check(!Shows(form, "Recall") && Shows(form, "Remove blocking"), "removed feature leaves the list");
            Click(form, "Remove blocking");
            Click(form, "Remove for all profiles");
            Until(delegate { return Shows(form, "Request blocking is removed"); }, "last feature removed");
            Click(form, "Back to Setup");
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "returns after the last removal");
            Check(!Shows(form, "Shared feature files"), "row goes with the last copy");
            form.Close();

            // A failed read costs only this row.
            fake.ModulesError = new InvalidDataException("browser/wayfinch-modules/recall.dll isn’t recognized.");
            form = Open(fake, null, false, "Manage Wayfinch");
            Check(Shows(form, "Shared feature files can’t be checked") && Shows(form, "isn’t recognized") &&
                Find<SetupButton>(form, "Uninstall").Enabled && Find<SetupButton>(form, "Open Wayfinch").Enabled, "read error stays local");
            Shot(form, "42-shared-unreadable");
            form.Close();
            form = Open(fake, null, true, "Uninstall Wayfinch?");
            Check(!Shows(form, "isn’t recognized"), "read error stays off the uninstall page");
            Click(form, "Uninstall");
            Until(delegate { return Shows(form, "Wayfinch is uninstalled"); }, "read error does not block uninstall");
            form.Close();
            fake.Package = Build(3);
            reads = fake.ModuleReads;
            form = Open(fake, "Wayfinch.wfu", false, "Install Wayfinch");
            Check(fake.ModuleReads == reads, "a first install never reads shared copies");
            Click(form, "Install");
            Until(delegate { return Shows(form, "Wayfinch is installed"); }, "read error does not block install");
            Check(fake.Removed.Count == 3, "nothing is removed automatically");
            form.Close();

            Fake shown = new Fake();
            shown.Now = Build(2, "blocking", "recall");
            shown.Modules.AddRange(new[] { "blocking", "recall" });
            form = Open(shown, null, false, SetupTheme.HighContrast(Color.Black, Color.White, Color.FromArgb(26, 235, 255), Color.Black),
                1, "Manage Wayfinch");
            Click(form, "Review");
            Shot(form, "43-shared-contrast");
            form.Size = form.MinimumSize;
            Click(form, "Remove blocking");
            Shot(form, "44-remove-contrast-narrow");
            form.Close();
            form = Open(shown, null, false, SetupTheme.Saffron(true), 2, "Manage Wayfinch");
            Click(form, "Review");
            Shot(form, "45-shared-dark-200");
            Click(form, "Remove blocking");
            Shot(form, "46-remove-dark-200");
            form.Close();
        }

        private static void Unfinished()
        {
            // Ordinary launch next to a package, --manage and --uninstall all reach the same page.
            foreach (string route in new[] { "Wayfinch.wfu", null, "--uninstall" })
            {
                Fake fake = new Fake();
                fake.Leftover = true;
                fake.Package = Build(3);
                bool requested = route == "--uninstall";
                SetupForm form = Open(fake, requested ? null : route, requested, "Finish uninstalling Wayfinch?");
                string name = " (" + (route ?? "--manage") + ")";
                Check(fake.Uninstalls == 0 && fake.Installs == 0, "cleanup waits for confirmation" + name);
                Check(form.AcceptButton == null && form.ActiveControl == Find<SetupButton>(form, "Not now"), "cleanup starts on Not now" + name);
                if (route == null) Shot(form, "29-unfinished");
                Press(form, Keys.Escape);
                Check(form.IsDisposed && fake.Uninstalls == 0 && fake.Leftover, "cleanup can be declined" + name);

                form = Open(fake, requested ? null : route, requested, "Finish uninstalling Wayfinch?");
                fake.WorkError = new IOException("Some program files remain.");
                Click(form, "Finish uninstalling");
                Until(delegate { return Shows(form, "Uninstalling isn’t finished"); }, "failed cleanup explained" + name);
                Check(!Shows(form, "is uninstalled") && Shows(form, "still has something to remove"), "failed cleanup claims nothing" + name);
                if (route == null) Shot(form, "30-unfinished-error");
                Click(form, "Back");
                Until(delegate { return Shows(form, "Finish uninstalling Wayfinch?"); }, "cleanup stays available" + name);
                fake.WorkError = null;
                Click(form, "Finish uninstalling");
                Until(delegate { return Shows(form, "Wayfinch is uninstalled"); }, "cleanup finishes" + name);
                Check(fake.Uninstalls == 2 && fake.Installs == 0, "cleanup runs only when asked" + name);
                form.Close();
                form = Open(fake, requested ? null : route, requested,
                    requested ? "Wayfinch isn’t installed" : route == null ? "Choose the Wayfinch package" : "Install Wayfinch");
                form.Close();
            }

            // The first uninstall removes the browser, then fails.
            Fake partial = new Fake();
            partial.Now = Build(2);
            partial.Leftover = true;
            partial.WorkError = new IOException("Some program files remain.");
            SetupForm window = Open(partial, null, true, "Uninstall Wayfinch?");
            Click(window, "Uninstall");
            Until(delegate { return Shows(window, "Uninstalling isn’t finished"); }, "partial uninstall named correctly");
            Check(!Shows(window, "wasn’t uninstalled") && !Shows(window, "is uninstalled"), "partial uninstall claims neither");
            partial.WorkError = null;
            Click(window, "Try again");
            Until(delegate { return Shows(window, "Wayfinch is uninstalled"); }, "partial uninstall retries");
            window.Close();

            // Not knowing whether anything is installed must not look like a clean PC.
            Fake unknown = new Fake();
            unknown.Package = Build(1);
            unknown.PresentError = new IOException("The setup record can’t be read.");
            window = Open(unknown, "Wayfinch.wfu", false, "needs attention");
            Check(Shows(window, "setup record can’t be read"), "unknown state explained");
            window.Close();
        }

        private static void Trouble()
        {
            Fake fake = new Fake();
            fake.NowError = new InvalidDataException("browser/chrome.dll doesn’t match its signed digest.");
            fake.Saved = Build(1);
            SetupForm form = Open(fake, null, false, "needs attention");
            Shot(form, "14-needs-attention");
            fake.NowError = null;
            fake.Now = Build(2);
            Click(form, "Check again");
            Until(delegate { return Shows(form, "Manage Wayfinch"); }, "recovers after a new check");
            fake.OpenError = new Win32Exception(5);
            Click(form, "Open Wayfinch");
            Check(Shows(form, "Wayfinch didn’t open") && !form.IsDisposed, "launch failure stays open");
            form.Close();

            fake = new Fake();
            fake.Package = Build(1);
            fake.WorkError = new NullReferenceException("internal detail");
            form = Open(fake, "Wayfinch.wfu", false, "Install Wayfinch");
            Click(form, "Install");
            Until(delegate { return Shows(form, "wasn’t installed"); }, "install failure explained");
            Check(Shows(form, "Something unexpected") && !Shows(form, "internal detail"), "unexpected errors stay readable");
            form.Close();
        }

        private static ReceiptException Damage(string slot)
        {
            const string Root = @"C:\Users\Sample\AppData\Local\Programs\Wayfinch Development";
            return new ReceiptException("The signed record in " + Root + "\\" + slot + " is missing or not valid. Setup left the " +
                "files alone.\r\nFirst, close this window, open " + Root + "\\WayfinchSetup.exe and check again.\r\nIf that Setup " +
                "shows this too, close Wayfinch and move only the " + slot + " folder to a safe place outside " + Root + ".",
                new InvalidDataException("raw detail"));
        }

        private static void NoBlockedActions(Form form, string name)
        {
            foreach (Control control in All(form))
            {
                string text = control.Text.Replace("&", "");
                Check(!(control is SetupButton) || !(text.StartsWith("Go back") || text.StartsWith("Uninstall") ||
                    text.StartsWith("Finish") || text.StartsWith("Update") || text.StartsWith("Choose")), name + ": offers " + text);
            }
            Check(!Shows(form, "raw detail"), name + ": shows the raw error");
        }

        private static void Untouched(Fake fake, string name)
        {
            Check(fake.Installs + fake.Changes + fake.Rollbacks + fake.Uninstalls + fake.Opened + fake.Defaults == 0,
                name + ": something ran");
        }

        private static void DamagedReceipts()
        {
            // Every way in, with a valid saved version and a newer package at hand.
            foreach (string route in new[] { "Wayfinch.wfu", null, "--uninstall" })
            {
                bool requested = route == "--uninstall";
                string package = requested ? null : route, name = "damaged Current (" + (route ?? "--manage") + ")";
                Fake fake = new Fake();
                fake.Leftover = true;
                fake.NowError = Damage("Current");
                fake.Saved = Build(1);
                fake.Package = Build(3);
                SetupForm form = Open(fake, package, requested, "needs attention");
                Check(Shows(form, "move only the Current folder"), name + ": explained");
                NoBlockedActions(form, name);
                if (route == null) Shot(form, "47-damaged-current");
                Click(form, "Check again");
                Until(delegate { return Shows(form, "needs attention"); }, name + ": still damaged");
                Press(form, Keys.Escape);
                Check(form.IsDisposed, name + ": Escape closes");
                Untouched(fake, name);

                // Moving Current aside reveals damage to Previous, then the ordinary cleanup.
                form = Open(fake, package, requested, "needs attention");
                fake.NowError = null;
                fake.SavedError = Damage("Previous");
                Click(form, "Check again");
                Until(delegate { return Shows(form, "move only the Previous folder"); }, name + ": Previous is next");
                NoBlockedActions(form, name);
                fake.SavedError = null;
                Click(form, "Check again");
                Until(delegate { return Shows(form, "Finish uninstalling Wayfinch?"); }, name + ": recovers");
                Untouched(fake, name);
                form.Close();

                name = "damaged Previous (" + (route ?? "--manage") + ")";
                fake = new Fake();
                fake.Now = Build(2);
                fake.SavedError = Damage("Previous");
                fake.Package = Build(3);
                form = Open(fake, package, requested, requested ? "needs attention" : "Manage Wayfinch");
                Check(Shows(form, "move only the Previous folder") && Shows(form, "You can keep using"), name + ": explained");
                NoBlockedActions(form, name);
                if (route != "Wayfinch.wfu") Shot(form, requested ? "48-damaged-previous-uninstall" : "49-damaged-previous");
                if (!requested)
                    Check(Find<SetupButton>(form, "Open Wayfinch").Enabled && Find<SetupButton>(form, "Change").Enabled,
                        name + ": the browser stays usable");
                fake.SavedError = null;
                fake.Saved = null;
                Click(form, "Check again");
                Until(delegate { return Shows(form, requested ? "Uninstall Wayfinch?" : route == null ? "Update from a file" :
                    "To version 0.1.0.3"); }, name + ": recovers");
                Untouched(fake, name);
                form.Close();
            }

            Fake narrow = new Fake();
            narrow.Now = Build(2);
            narrow.SavedError = Damage("Previous");
            SetupForm window = Open(narrow, null, false, SetupTheme.Saffron(true), 2, "Manage Wayfinch");
            window.Size = window.MinimumSize;
            Shot(window, "50-damaged-previous-narrow-dark-200");
            window.Close();

            // A read that may only be busy keeps its own page and says nothing about moving files.
            Fake busy = new Fake();
            busy.NowError = new IOException("The file is in use.");
            window = Open(busy, null, false, "needs attention");
            Check(Shows(window, "in use") && !Shows(window, "move only") && Find<SetupButton>(window, "Uninstall").Enabled,
                "a busy read is not receipt damage");
            window.Close();
        }

        private static void Appearance()
        {
            SetupTheme night = SetupTheme.HighContrast(Color.Black, Color.White, Color.FromArgb(26, 235, 255), Color.Black);
            Fake fresh = new Fake();
            fresh.Package = Build(1, "blocking", "recall");
            Fake installed = new Fake();
            installed.Now = Build(2);
            installed.Saved = Build(1);
            SetupForm form = Open(fresh, "a.wfu", false, SetupTheme.Saffron(true), 1, "Install Wayfinch");
            Shot(form, "15-install-dark");
            form.Close();
            form = Open(installed, null, false, SetupTheme.Saffron(true), 1, "Manage Wayfinch");
            Shot(form, "16-manage-dark");
            form.Close();
            form = Open(fresh, "a.wfu", false, night, 1, "Install Wayfinch");
            Shot(form, "17-install-contrast");
            form.Close();
            form = Open(installed, null, true, night, 1, "Uninstall Wayfinch?");
            Shot(form, "18-uninstall-contrast");
            form.Close();
            form = Open(installed, null, false, night, 1, "Manage Wayfinch");
            Click(form, "Change");
            Shot(form, "31-options-contrast");
            form.Close();
            form = Open(installed, null, false, SetupTheme.Saffron(true), 2, "Manage Wayfinch");
            Click(form, "Change");
            Find<SetupCheck>(form, "List").Checked = false;
            Shot(form, "32-options-dark-200");
            installed.Default = true;
            Click(form, "Save");
            Until(delegate { return Shows(form, "Remove from the browser list?"); }, "warning at 200%");
            Shot(form, "33-default-warning-dark-200");
            installed.Default = false;
            form.Close();
            Fake partial = new Fake();
            partial.Leftover = true;
            form = Open(partial, null, true, night, 1, "Finish uninstalling Wayfinch?");
            Shot(form, "34-unfinished-contrast");
            form.Size = form.MinimumSize;
            Shot(form, "35-unfinished-narrow");
            form.Close();
            foreach (float scale in new[] { 1.5f, 2f })
            {
                form = Open(fresh, "a.wfu", false, SetupTheme.Saffron(false), scale, "Install Wayfinch");
                Shot(form, "19-install-" + (int)(scale * 100));
                form.Close();
            }
            form = Open(installed, null, false, SetupTheme.Saffron(false), 1, "Manage Wayfinch");
            form.Size = form.MinimumSize;
            Shot(form, "20-manage-narrow");
            Press(form, Keys.PageDown);
            Shot(form, "21-manage-narrow-scrolled");
            form.Close();
            // The default constructor path must also follow Windows without throwing.
            form = Open(installed, null, false, null, 0, "Manage Wayfinch");
            Shot(form, "22-manage-system");
            form.Close();
        }

        // Independent groups run together, each on its own hidden desktop.
        private static readonly Action[][] Groups =
        {
            new Action[] { Themes, Install, MissingPackage },
            new Action[] { Maintain },
            new Action[] { Uninstall, Trouble },
            new Action[] { DamagedReceipts },
            new Action[] { Options },
            new Action[] { SharedFiles },
            new Action[] { Unfinished },
            new Action[] { Appearance }
        };

        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 1) return Parent(Path.GetFullPath(args[0]));
            if (args.Length != 4 || args[0] != "--child") return 2;
            StringBuilder name = new StringBuilder(256);
            uint needed;
            if (!GetUserObjectInformation(GetThreadDesktop(GetCurrentThreadId()), 2, name, 512, out needed) ||
                name.ToString() != args[1]) return 3; // Never draw on the user's desktop.
            output = args[2];
            using (StreamWriter log = new StreamWriter(Path.Combine(output, "tests-" + args[3] + ".log"), false))
            {
                log.AutoFlush = true;
                Console.SetOut(log);
                try
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
                    foreach (Action test in Groups[Int32.Parse(args[3])])
                    {
                        Console.WriteLine(test.Method.Name);
                        test();
                    }
                }
                catch (Exception error) { failures.Add("exception"); Console.WriteLine(error); }
                Console.WriteLine(checks + " checks, " + failures.Count + " failures");
            }
            return failures.Count == 0 ? 0 : 1;
        }

        private static int Parent(string folder)
        {
            Directory.CreateDirectory(folder);
            int[] codes = new int[Groups.Length];
            Thread[] threads = new Thread[Groups.Length];
            for (int i = 0; i < Groups.Length; i++)
            {
                int group = i;
                codes[group] = 5;
                threads[i] = new Thread(delegate() { codes[group] = Child(folder, group); });
                threads[i].Start();
            }
            foreach (Thread thread in threads) thread.Join();
            int worst = 0;
            for (int i = 0; i < Groups.Length; i++)
            {
                string log = Path.Combine(folder, "tests-" + i + ".log");
                Console.Write(File.Exists(log) ? File.ReadAllText(log) : "Group " + i + " wrote no log\r\n");
                worst = Math.Max(worst, codes[i]);
            }
            return worst;
        }

        private static int Child(string folder, int group)
        {
            File.Delete(Path.Combine(folder, "tests-" + group + ".log"));
            string name = "WayfinchFormTests" + Process.GetCurrentProcess().Id + "-" + group;
            IntPtr desktop = CreateDesktop(name, null, IntPtr.Zero, 0, 0x01FF, IntPtr.Zero);
            if (desktop == IntPtr.Zero) throw new Win32Exception();
            try
            {
                StartupInfo start = new StartupInfo();
                start.Size = Marshal.SizeOf(typeof(StartupInfo));
                start.Desktop = name;
                ProcessInfo child;
                StringBuilder command = new StringBuilder("\"" + Application.ExecutablePath + "\" --child " + name + " \"" + folder + "\" " + group);
                if (!CreateProcess(null, command, IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, null, ref start, out child))
                    throw new Win32Exception();
                try
                {
                    if (WaitForSingleObject(child.Process, 60000) != 0)
                    {
                        TerminateProcess(child.Process, 4);
                        Console.WriteLine("Timed out");
                    }
                    uint code;
                    GetExitCodeProcess(child.Process, out code);
                    return (int)code;
                }
                finally { CloseHandle(child.Thread); CloseHandle(child.Process); }
            }
            finally { CloseDesktop(desktop); }
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StartupInfo
        {
            internal int Size;
            internal string Reserved, Desktop, Title;
            internal int X, Y, Width, Height, Columns, Rows, Fill, Flags;
            internal short Show, ReservedSize;
            internal IntPtr ReservedData, Input, Output, Error;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo { internal IntPtr Process, Thread; internal int ProcessId, ThreadId; }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateDesktop(string name, string device, IntPtr mode, int flags, uint access, IntPtr security);
        [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll")] private static extern IntPtr GetThreadDesktop(uint thread);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder value, uint size, out uint needed);
        [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, int message, IntPtr w, IntPtr l);
        [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcess(string file, StringBuilder command, IntPtr process, IntPtr thread, bool inherit,
            uint flags, IntPtr environment, string folder, ref StartupInfo start, out ProcessInfo info);
        [DllImport("kernel32.dll")] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll")] private static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll")] private static extern bool GetExitCodeProcess(IntPtr process, out uint code);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    }
}
