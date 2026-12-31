// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Forms.Automation;

namespace Wayfinch.Setup
{
    internal sealed class SetupForm : Form
    {
        private const string PreviewNote = "Unsigned developer preview";

        // What is on disk, read together on the worker thread.
        private sealed class Snapshot
        {
            internal Release Installed, Previous, Package;
            internal Exception InstalledError, PreviousError, PackageError, ModulesError;
            internal string[] Modules = new string[0];
            internal Choices Options;
            internal bool Present, Default;

            // The browser is gone, but shortcuts, registration or files remain.
            internal bool Unfinished { get { return Present && Installed == null && InstalledError == null; } }

            // Updating, going back and uninstalling all refuse while either receipt is damaged.
            internal ReceiptException Damage
            {
                get { return InstalledError as ReceiptException ?? PreviousError as ReceiptException; }
            }
        }

        private readonly ISetupActions actions;
        private readonly bool followSystem;
        private readonly float fixedScale;
        private SetupTheme theme;
        private SetupLook look;
        private Bitmap mark;

        private string packagePath;
        private bool uninstallRequested;
        private Snapshot state;
        private Choices choices = new Choices();

        private Action page;
        private Control header, footer;
        private SetupStack body;
        private SetupProgress progress;
        private SetupText progressText;
        private string announcement;

        private bool busy, closeRefused;
        private readonly object progressLock = new object();
        private int progressValue, announcedStep;
        private string progressMessage;
        private bool progressPosted;

        internal SetupForm(InstallLayout layout, Deployment deployment, string packagePath, bool uninstall)
            : this(new SetupActions(layout, deployment), packagePath, uninstall, null, 0)
        {
        }

        // A null theme and zero scale follow Windows.
        internal SetupForm(ISetupActions actions, string packagePath, bool uninstall, SetupTheme theme, float scale)
        {
            if (actions == null) throw new ArgumentNullException("actions");
            this.actions = actions;
            this.packagePath = packagePath;
            uninstallRequested = uninstall;
            followSystem = theme == null;
            fixedScale = scale;
            this.theme = theme ?? SetupTheme.FromSystem();

            Text = "Wayfinch Setup";
            AutoScaleMode = AutoScaleMode.None;
            StartPosition = FormStartPosition.Manual;
            MaximizeBox = false;
            KeyPreview = true;
            mark = SetupNative.Mark(Application.ExecutablePath);
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = this.theme.Paper;
        }

        internal bool Busy { get { return busy; } }

        // Window and page plumbing

        protected override void OnLoad(EventArgs e)
        {
            RefreshLook(fixedScale > 0 ? fixedScale : SetupNative.ScaleOf(this));
            Rectangle area = Screen.FromControl(this).WorkingArea;
            Size chrome = Size - ClientSize;
            MinimumSize = new Size(Math.Min(area.Width, look.Px(400) + chrome.Width),
                Math.Min(area.Height, look.Px(380) + chrome.Height));
            Size = new Size(Math.Min(area.Width, look.Px(660) + chrome.Width),
                Math.Min(area.Height, look.Px(664) + chrome.Height));
            Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
            base.OnLoad(e);
            Reload(null);
        }

        private void RefreshLook(float scale)
        {
            SetupLook old = look;
            look = new SetupLook(theme, scale, fixedScale > 0 ? 1 : SetupTheme.SystemTextScale());
            BackColor = theme.Paper;
            SetupNative.DarkFrame(this, theme.Dark);
            if (page != null) page();
            if (old != null) Later(old.Dispose);
        }

        // Finishes the current event before its controls or fonts go away.
        private void Later(Action action)
        {
            if (IsHandleCreated && !IsDisposed) BeginInvoke(action);
            else action();
        }

        private void Show(Action next)
        {
            page = next;
            next();
        }

        private void Compose(string heading, string summary, SetupStack content, string note, Control focus,
            SetupButton cancel, params SetupButton[] buttons)
        {
            Control[] old = { header, body, footer };
            SuspendLayout();
            header = new SetupHeader(heading, summary, mark, look);
            body = content;
            footer = new SetupFooter(note, buttons, look);
            header.TabIndex = 0;
            body.TabIndex = 1;
            footer.TabIndex = 2;
            foreach (Control control in old) if (control != null) Controls.Remove(control);
            Controls.Add(header);
            Controls.Add(body);
            Controls.Add(footer);
            ResumeLayout(true);
            SetupNative.DarkScroll(body, theme.Dark && !theme.Contrast);

            AcceptButton = null;
            foreach (SetupButton button in buttons)
                if (AcceptButton == null && button != cancel && !button.Destructive) AcceptButton = button;
            CancelButton = cancel;
            ActiveControl = focus;
            if (focus != null) focus.Focus();
            announcement = heading + ". " + summary;
            Announce(announcement);
            Later(delegate
            {
                foreach (Control control in old) if (control != null) control.Dispose();
            });
        }

        private void Announce(string text)
        {
            if (header == null || !header.IsHandleCreated) return;
            header.AccessibilityObject.RaiseAutomationNotification(AutomationNotificationKind.Other,
                AutomationNotificationProcessing.ImportantMostRecent, text);
        }

        protected override void OnLayout(LayoutEventArgs e)
        {
            base.OnLayout(e);
            if (header == null || footer == null) return;
            int width = ClientSize.Width, height = ClientSize.Height;
            int top = header.GetPreferredSize(new Size(width, 0)).Height;
            int bottom = footer.GetPreferredSize(new Size(width, 0)).Height;
            header.SetBounds(0, 0, width, top);
            body.SetBounds(0, top, width, Math.Max(0, height - top - bottom));
            footer.SetBounds(0, height - bottom, width, bottom);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == SetupNative.DpiChanged && fixedScale == 0 && look != null)
            {
                SetupNative.Rect to = (SetupNative.Rect)Marshal.PtrToStructure(m.LParam, typeof(SetupNative.Rect));
                float scale = (m.WParam.ToInt64() & 0xFFFF) / 96f;
                Size chrome = Size - ClientSize;
                Rectangle area = Screen.FromRectangle(Rectangle.FromLTRB(to.Left, to.Top, to.Right, to.Bottom)).WorkingArea;
                MinimumSize = Size.Empty;
                SetBounds(to.Left, to.Top, to.Right - to.Left, to.Bottom - to.Top);
                RefreshLook(scale);
                MinimumSize = new Size(Math.Min(area.Width, look.Px(400) + chrome.Width),
                    Math.Min(area.Height, look.Px(380) + chrome.Height));
                m.Result = IntPtr.Zero;
                return;
            }
            base.WndProc(ref m);
            // WM_SETTINGCHANGE and WM_THEMECHANGED cover light, dark, contrast and text size.
            if ((m.Msg == 0x001A || m.Msg == 0x031A) && followSystem && look != null) Later(FollowSystem);
        }

        private void FollowSystem()
        {
            if (IsDisposed) return;
            SetupTheme next = SetupTheme.FromSystem();
            bool same = next.Dark == theme.Dark && next.Contrast == theme.Contrast && next.Paper == theme.Paper &&
                next.Ink == theme.Ink && next.Primary == theme.Primary && next.PrimaryText == theme.PrimaryText &&
                (fixedScale > 0 || SetupTheme.SystemTextScale() == look.TextScale);
            if (same) return;
            theme = next;
            RefreshLook(look.Scale);
        }

        protected override bool ProcessCmdKey(ref Message message, Keys key)
        {
            if (body != null && (key == Keys.PageDown || key == Keys.PageUp))
            {
                body.ScrollBy((key == Keys.PageDown ? 1 : -1) * Math.Max(1, body.Height * 3 / 4));
                return true;
            }
            return base.ProcessCmdKey(ref message, key);
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            // Deployment has no cancellation point, so closing waits. Windows shutdown does not.
            if (busy && e.CloseReason != CloseReason.WindowsShutDown && e.CloseReason != CloseReason.TaskManagerClosing)
            {
                e.Cancel = true;
                closeRefused = true;
                ShowProgress();
                Announce("Setup is still working. You can close this window when it finishes.");
            }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing)
            {
                if (look != null) look.Dispose();
                if (mark != null) mark.Dispose();
                look = null;
                mark = null;
            }
        }

        private SetupButton Primary(string text, Action click) { return new SetupButton(text, SetupButtonKind.Primary, look, click); }
        private SetupButton Secondary(string text, Action click) { return new SetupButton(text, SetupButtonKind.Secondary, look, click); }
        private SetupButton Danger(string text, Action click) { return new SetupButton(text, SetupButtonKind.Danger, look, click); }
        private SetupRow Row(string title, string text, SetupButton button) { return new SetupRow(title, text, button, false, look); }
        private SetupRow Box(string title, string text) { return new SetupRow(title, text, null, true, look); }
        private SetupText Paragraph(string text) { return new SetupText(text, look.Body, look.Theme.Ink); }
        private SetupText Note(string text) { return new SetupText(text, look.Small, look.Theme.Muted); }
        private static string Short(Release release) { return "version " + release.Version; }
        private static string Plain(Release release) { return Short(release) + ", build " + release.Build; }
        private static string Full(Release release) { return "Version " + release.Version + ", build " + release.Build; }

        // Background work

        // Shell links need STA. A foreground thread lets a transaction finish if the window goes away.
        private void Work(Action work, Action<Exception> done)
        {
            Thread thread = new Thread(delegate()
            {
                Exception error = null;
                try { work(); }
                catch (Exception caught) { error = caught; }
                Post(delegate { done(error); });
            });
            thread.Name = "Wayfinch setup work";
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = false;
            thread.Start();
        }

        private void Post(Action action)
        {
            try
            {
                if (IsHandleCreated && !IsDisposed)
                    BeginInvoke(new Action(delegate { if (!IsDisposed) action(); }));
            }
            catch (InvalidOperationException) { } // The window closed between the check and the call.
        }

        private Snapshot Read(string package)
        {
            Snapshot found = new Snapshot();
            try { found.Installed = actions.Installed(); }
            catch (Exception error) { found.InstalledError = error; }
            if (found.Installed != null) found.Present = true;
            else
            {
                try { found.Present = actions.HasInstallation(); }
                catch (Exception error)
                {
                    // Not knowing is not the same as nothing being there.
                    if (found.InstalledError == null) found.InstalledError = error;
                }
            }
            try { found.Previous = actions.Previous(); }
            catch (Exception error) { found.PreviousError = error; }
            try { found.Options = actions.Options(); }
            catch (Exception error)
            {
                // Never guess at remembered choices for an existing installation.
                if (found.InstalledError == null) found.InstalledError = error;
            }
            if (found.Options == null) found.Options = new Choices();
            if (found.Installed != null && found.Options.Register)
            {
                try { found.Default = actions.IsDefault(); }
                catch (Exception) { found.Default = false; } // Affects wording and one extra warning.
            }
            if (found.Installed != null)
            {
                // Only the shared files row depends on this.
                try { found.Modules = actions.InstalledModules() ?? found.Modules; }
                catch (Exception error) { found.ModulesError = error; }
            }
            if (package != null)
            {
                try
                {
                    found.Package = actions.Inspect(package);
                    if (found.Package == null) throw new InvalidDataException("The package could not be read.");
                }
                catch (Exception error) { found.PackageError = error; }
            }
            return found;
        }

        // Pages edit a copy. The remembered choices only change when an operation succeeds.
        private static Choices Copy(Choices from)
        {
            Choices copy = new Choices();
            copy.StartMenu = from.StartMenu;
            copy.Desktop = from.Desktop;
            copy.Register = from.Register;
            return copy;
        }

        private static bool Same(Choices a, Choices b)
        {
            return a.StartMenu == b.StartMenu && a.Desktop == b.Desktop && a.Register == b.Register;
        }

        // Reads everything again, then goes to the right page or to the one given.
        private void Reload(Action next)
        {
            Show(ShowChecking);
            Snapshot found = null;
            string package = uninstallRequested ? null : packagePath;
            Work(delegate { found = Read(package); }, delegate(Exception error)
            {
                if (error != null)
                {
                    Show(delegate { ShowProblem("Setup couldn’t check this PC", error, null, delegate { Reload(next); }); });
                    return;
                }
                state = found;
                choices = Copy(found.Options);
                if (next != null) next();
                else Route();
            });
        }

        private void Route()
        {
            // Damage to the saved version alone leaves the browser and its other settings usable.
            if (state.Damage != null && (uninstallRequested || state.Installed == null)) Show(ShowReceiptDamage);
            else if (state.Unfinished) Show(ShowUnfinished);
            else if (uninstallRequested)
            {
                if (state.Installed == null && state.InstalledError == null) Show(ShowNotInstalled);
                else Show(ShowUninstall);
            }
            else if (state.InstalledError != null) Show(ShowDamaged);
            else if (state.Installed == null)
            {
                if (state.Package != null) Show(ShowInstall);
                else Show(ShowNeedPackage);
            }
            else if (state.Damage == null && state.Package != null && state.Package.Build > state.Installed.Build) Show(ShowUpdate);
            else Show(ShowManage);
        }

        private void Operate(string heading, string failed, Action<Action<int, string>> work, Action done,
            string unfinished = null)
        {
            if (busy) return;
            busy = true;
            closeRefused = false;
            lock (progressLock)
            {
                progressValue = 0;
                progressMessage = "Getting ready";
                progressPosted = false;
            }
            announcedStep = 0;
            Show(delegate { ShowWorking(heading); });
            Snapshot found = null;
            Exception failure = null;
            Work(delegate
            {
                try { work(Report); }
                catch (Exception error) { failure = error; }
                found = Read(null);
            }, delegate(Exception error)
            {
                busy = false;
                failure = failure ?? error;
                if (found != null)
                {
                    state = found;
                    choices = Copy(found.Options);
                }
                if (failure == null) { done(); return; }
                Exception shown = failure;
                string title = unfinished != null && state.Unfinished ? unfinished : failed;
                Show(delegate
                {
                    ShowProblem(title, shown, Outcome(), delegate { Operate(heading, failed, work, done, unfinished); });
                });
            });
        }

        // Called on the worker. Bursts collapse into one pending update.
        private void Report(int percent, string message)
        {
            lock (progressLock)
            {
                progressValue = Math.Max(0, Math.Min(100, percent));
                if (!String.IsNullOrEmpty(message)) progressMessage = message;
                if (progressPosted) return;
                progressPosted = true;
            }
            Post(ShowProgress);
        }

        private void ShowProgress()
        {
            int value;
            string message;
            lock (progressLock)
            {
                value = progressValue;
                message = progressMessage;
                progressPosted = false;
            }
            if (!busy || progress == null || progress.IsDisposed) return;
            progress.Value = value;
            progressText.Text = message + " (" + value + "%)" +
                (closeRefused ? "\r\nSetup is still working. You can close this window when it finishes." : "");
            body.PerformLayout();
            if (value / 25 > announcedStep)
            {
                announcedStep = value / 25;
                Announce(message + ", " + value + "%");
            }
        }

        private string Outcome()
        {
            if (state.InstalledError != null)
                return "The installed copy also needs attention: " + Explain(state.InstalledError);
            if (state.Installed != null)
                return Full(state.Installed) + " is installed on this PC now.";
            if (state.Unfinished)
                return "The browser is no longer installed, but Setup still has something to remove.";
            return "Wayfinch isn’t installed on this PC now.";
        }

        private static string Explain(Exception error)
        {
            bool expected = error is IOException || error is InvalidDataException || error is UnauthorizedAccessException ||
                error is InvalidOperationException || error is CryptographicException || error is Win32Exception ||
                error is System.Security.SecurityException || error is NotSupportedException;
            if (!expected || error is ObjectDisposedException || String.IsNullOrWhiteSpace(error.Message))
                return "Something unexpected went wrong inside Setup.";
            string text = error.Message.Trim();
            char last = text[text.Length - 1];
            return last == '.' || last == '!' || last == '?' ? text : text + ".";
        }

        // Pages

        private void ShowChecking()
        {
            SetupStack content = new SetupStack(look);
            SetupText text = content.Put(Paragraph("Reading the installed copy and checking the package’s signature."), 8);
            text.TabStop = false;
            SetupButton cancel = Secondary("Cancel", Close);
            Compose("Wayfinch Setup", "Checking this PC", content, PreviewNote, cancel, cancel, cancel);
        }

        private void ShowInstall()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("This is a developer preview",
                "This setup program isn’t code signed, so Windows may warn you about it. Setup checked the browser " +
                "package against Wayfinch’s development key."), 8);
            content.Put(Row("A lightweight start", OptionalText(state.Package), null), 6);
            SetupCheck first = content.Put(new SetupCheck("Add to the &Start menu", "",
                choices.StartMenu, look, delegate(bool value) { choices.StartMenu = value; }), 2);
            content.Put(new SetupCheck("Add a &desktop shortcut", "",
                choices.Desktop, look, delegate(bool value) { choices.Desktop = value; }), 2);
            content.Put(new SetupCheck("&List Wayfinch as a browser in Windows",
                "Lets you pick it in Default apps. Your default browser won’t change.",
                choices.Register, look, delegate(bool value) { choices.Register = value; }), 2);
            content.Put(Note("Installs to " + actions.Location), 10);
            SetupButton cancel = Secondary("Cancel", Close);
            Compose("Install Wayfinch", "Version " + state.Package.Version + ", just for your Windows account",
                content, PreviewNote, first, cancel, Primary("&Install", StartInstall), cancel);
        }

        private static string OptionalText(Release package)
        {
            bool blocking = Has(package, "packages/blocking.dll"), recall = Has(package, "packages/recall.dll");
            const string Start = "You get the browser on its own. ";
            if (blocking && recall)
                return Start + "Request blocking and Recall come along for offline use, but stay uninstalled and off " +
                    "until you add them from Features in Wayfinch.";
            if (blocking || recall)
                return Start + (blocking ? "Request blocking" : "Recall") + " comes along for offline use, but stays " +
                    "uninstalled and off until you add it from Features in Wayfinch.";
            return Start + "This package has no optional features in it.";
        }

        private static bool Has(Release release, string path)
        {
            foreach (ReleaseFile file in release.Files)
                if (String.Equals(file.Path, path, StringComparison.Ordinal)) return true;
            return false;
        }

        private void StartInstall()
        {
            string package = packagePath;
            Choices chosen = Copy(choices);
            Operate("Installing Wayfinch", "Wayfinch wasn’t installed",
                delegate(Action<int, string> report) { actions.Install(package, chosen, report); },
                delegate { Show(delegate { ShowDone(false); }); });
        }

        private void ShowNeedPackage()
        {
            SetupStack content = new SetupStack(look);
            if (state.PackageError != null)
                content.Put(Box("This package can’t be used", Explain(state.PackageError)), 8);
            content.Put(Paragraph("Setup needs Wayfinch.wfu, the signed package that comes in the same ZIP file."), 14);
            content.Put(Paragraph("Extract the whole ZIP first, then choose Wayfinch.wfu from the extracted folder."), 10);
            SetupButton choose = Primary("&Choose package…", ChoosePackage);
            SetupButton cancel = Secondary("Close", Close);
            Compose(state.PackageError == null ? "Choose the Wayfinch package" : "Setup needs a different package",
                "Nothing has been installed", content, PreviewNote, choose, cancel, choose, cancel);
        }

        private void ChoosePackage()
        {
            string chosen;
            try { chosen = actions.PickPackage(this); }
            catch (Exception error)
            {
                Show(delegate { ShowProblem("Setup couldn’t open the file picker", error, null, ChoosePackage); });
                return;
            }
            if (chosen == null) return;
            packagePath = chosen;
            Reload(delegate
            {
                if (state.InstalledError == null && state.Installed != null &&
                    (state.Package == null || state.Package.Build <= state.Installed.Build)) Show(ShowUnusableUpdate);
                else Route();
            });
        }

        private void ShowUnusableUpdate()
        {
            SetupStack content = new SetupStack(look);
            if (state.PackageError != null)
            {
                content.Put(Box("What Setup found", Explain(state.PackageError)), 8);
                content.Put(Paragraph("Get a fresh copy of the package and choose it again."), 14);
            }
            else
            {
                bool same = state.Package.Build == state.Installed.Build;
                content.Put(Box(same ? "You already have this build" : "This package is older than your copy",
                    "Installed: " + Plain(state.Installed) + "\r\nPackage: " + Plain(state.Package)), 8);
                content.Put(Paragraph("An update must have a higher build number."), 14);
            }
            SetupButton choose = Primary("&Choose another…", ChoosePackage);
            SetupButton back = Secondary("Back", Manage);
            Compose("This package can’t update Wayfinch", "Your installed copy hasn’t changed", content, PreviewNote,
                choose, back, choose, back);
        }

        private void Manage()
        {
            packagePath = null;
            uninstallRequested = false;
            Reload(null);
        }

        private void ShowManage()
        {
            SetupStack content = new SetupStack(look);
            if (state.PackageError != null)
                content.Put(Box("The package next to Setup can’t be used", Explain(state.PackageError)), 8);
            else if (state.Package != null && state.Package.Build < state.Installed.Build)
                content.Put(Box("The package next to Setup is older",
                    "It contains " + Short(state.Package) + ", so it can’t update this copy."), 8);
            if (state.Damage != null)
                content.Put(Row("You can’t update or uninstall yet", "You can keep using Wayfinch.\r\n" + Explain(state.Damage),
                    Secondary("Check &again", delegate { Reload(null); })), 0);
            else
                content.Put(Row("Update from a file",
                    "Choose a newer signed .wfu package on this PC. Setup never checks online.",
                    Secondary("&Choose package…", ChoosePackage)), 0);
            if (state.Previous != null)
                content.Put(Row(RollbackTitle(), "Setup kept this copy when Wayfinch last changed.",
                    Secondary("&Go back…", delegate { Show(ShowRollback); })), 0);
            else if (state.PreviousError != null && state.Damage == null)
                content.Put(Row("The saved previous version can’t be used", Explain(state.PreviousError), null), 0);
            if (state.Options.Register)
                content.Put(Row(state.Default ? "Wayfinch is your default browser" : "Default browser",
                    "Opens Default apps in Windows, where you make the choice.",
                    Secondary("Open &Default apps", OpenDefaults)), 0);
            content.Put(Row("Shortcuts and browser listing",
                "Choose where Wayfinch appears on this PC.",
                Secondary("C&hange…", delegate { EditOptions(Copy(state.Options)); })), 0);
            if (state.Modules.Length > 0)
                content.Put(Row("Shared feature files", "Every profile uses the same copy. You can remove it here.",
                    Secondary("Re&view…", delegate { Show(ShowModules); })), 0);
            else if (state.ModulesError != null)
                content.Put(Row("Shared feature files can’t be checked", Explain(state.ModulesError), null), 0);
            if (state.Damage == null)
                content.Put(Row("Uninstall", "Removes the browser and keeps your profile on this PC.",
                    Secondary("&Uninstall…", delegate { Show(ShowUninstall); })), 0);
            SetupButton open = Primary("&Open Wayfinch", OpenBrowser);
            SetupButton close = Secondary("Close", Close);
            Compose("Manage Wayfinch", Full(state.Installed), content, PreviewNote, open, close, open, close);
        }

        private void EditOptions(Choices edited) { Show(delegate { ShowOptions(edited); }); }

        private void ShowOptions(Choices edited)
        {
            SetupStack content = new SetupStack(look);
            SetupButton save = Primary("Sa&ve", delegate { SaveOptions(edited); });
            Action changed = delegate { save.Enabled = !Same(edited, state.Options); };
            SetupCheck first = content.Put(new SetupCheck("Show in the &Start menu", "",
                edited.StartMenu, look, delegate(bool value) { edited.StartMenu = value; changed(); }), 8);
            content.Put(new SetupCheck("Show a &desktop shortcut", "",
                edited.Desktop, look, delegate(bool value) { edited.Desktop = value; changed(); }), 2);
            content.Put(new SetupCheck("&List Wayfinch as a browser in Windows",
                state.Options.Register
                    ? "Lets you pick it in Default apps. If it’s your default browser, choose another one before you turn this off."
                    : "Lets you pick it in Default apps. Your default browser won’t change.",
                edited.Register, look, delegate(bool value) { edited.Register = value; changed(); }), 2);
            content.Put(Note("Nothing changes until you choose Save. Your profile and features stay as they are."), 10);
            changed();
            SetupButton back = Secondary("Cancel", Manage);
            Compose("Shortcuts and browser listing", Full(state.Installed), content, PreviewNote, first, back, save, back);
        }

        private void SaveOptions(Choices edited)
        {
            if (!state.Options.Register || edited.Register) { ApplyOptions(edited); return; }
            // The default browser may have changed since this window last looked.
            Reload(delegate
            {
                if (state.Installed == null || state.InstalledError != null) Route();
                else if (state.Default) Show(delegate { ShowDefaultWarning(edited); });
                else ApplyOptions(edited);
            });
        }

        private void ShowDefaultWarning(Choices edited)
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("Wayfinch is your default browser",
                "If you remove it from the Windows browser list now, web links may stop opening until you choose another browser."), 8);
            content.Put(Row("Choose another browser first",
                "Pick one in Default apps, then come back here. Setup never changes your default for you.",
                Secondary("Open De&fault apps", OpenDefaults)), 6);
            SetupButton remove = Danger("&Remove from list", delegate { ApplyOptions(edited); });
            SetupButton back = Secondary("Back", delegate { EditOptions(edited); });
            Compose("Remove from the browser list?", "Nothing has changed yet", content, PreviewNote,
                back, back, remove, back);
        }

        private void ApplyOptions(Choices edited)
        {
            Choices chosen = Copy(edited);
            Operate("Saving your choices", "Your choices weren’t saved",
                delegate(Action<int, string> report) { actions.ChangeOptions(Copy(chosen), report); },
                delegate { Show(ShowOptionsSaved); });
        }

        private void ShowOptionsSaved()
        {
            if (state.Installed == null) { Route(); return; }
            Choices now = state.Options;
            SetupStack content = new SetupStack(look);
            content.Put(Row("Shortcuts", now.StartMenu && now.Desktop ? "In the Start menu and on the desktop." :
                now.StartMenu ? "In the Start menu." : now.Desktop ? "On the desktop." :
                "None. You can still open Wayfinch from Setup.", null), 6);
            if (now.Register)
                content.Put(Row("Listed as a browser in Windows",
                    state.Default ? "Wayfinch is your default browser." : "Your default browser is still your choice in Default apps.",
                    Secondary("Open &Default apps", OpenDefaults)), 0);
            else
                content.Put(Row("Not listed as a browser in Windows", "Default apps won’t offer Wayfinch.", null), 0);
            SetupButton back = Primary("&Back to Setup", Manage);
            SetupButton close = Secondary("Close", Close);
            Compose("Your choices are saved", Full(state.Installed), content, PreviewNote, back, close, back, close);
        }

        private static string Feature(string module, bool startsSentence)
        {
            return module == "recall" ? "Recall" : startsSentence ? "Request blocking" : "request blocking";
        }

        // Removing a feature in one profile keeps the shared copy, which can hold back a change of version.
        private void ShowModules()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("Remove the feature in Wayfinch first",
                "In each profile that uses it, open Manage features and choose Remove. The shared copy stays, " +
                "because other profiles may still need it."), 8);
            int gap = 6;
            foreach (string module in state.Modules)
            {
                string chosen = module;
                content.Put(Row(Feature(module, true), "Installed for every Wayfinch profile.",
                    Secondary(module == "recall" ? "Remove &Recall…" : "Remove &blocking…",
                        delegate { Show(delegate { ShowRemoveModule(chosen); }); })), gap);
                gap = 0;
            }
            content.Put(Note("You only need to remove a shared copy to use a Wayfinch version that doesn’t include " +
                "the feature, or if no profile uses it."), 10);
            SetupButton back = Secondary("Back", Manage);
            Compose("Shared feature files", Full(state.Installed), content, PreviewNote, back, back, back);
        }

        private void ShowRemoveModule(string module)
        {
            string name = Feature(module, false);
            SetupStack content = new SetupStack(look);
            content.Put(Box("This affects every Wayfinch profile",
                Feature(module, true) + " won’t work in any profile until someone installs it again."), 8);
            content.Put(Row("Before you continue",
                "In each profile that uses " + name + ", open Manage features and choose Remove. Then close every " +
                "Wayfinch window. Setup won’t close them for you.", null), 6);
            content.Put(Row("It could turn back on later",
                "A profile where " + name + " is still on keeps that setting. If anyone installs " + name +
                " again, it could start there without asking.", null), 0);
            content.Put(Row("Kept", "Your profiles, settings and feature data, and the offline package you can " +
                "install " + name + " from again.", null), 0);
            SetupButton remove = Danger("&Remove for all profiles", delegate
            {
                Operate("Removing " + name, Feature(module, true) + " wasn’t removed",
                    delegate(Action<int, string> report) { actions.RemoveModule(module, report); },
                    delegate { Show(delegate { ShowModuleRemoved(module); }); });
            });
            SetupButton back = Secondary("Cancel", delegate { Show(ShowModules); });
            Compose("Remove shared " + name + "?", "Nothing has changed yet", content, PreviewNote,
                back, back, remove, back);
        }

        private void ShowModuleRemoved(string module)
        {
            if (state.Installed == null) { Route(); return; }
            string name = Feature(module, false);
            SetupStack content = new SetupStack(look);
            content.Put(Row("Your profiles weren’t changed",
                "Their settings and feature data are still here. If " + name + " was left on in a profile, it could " +
                "start there again after anyone reinstalls it.", null), 6);
            content.Put(Row("If you want it back", "Open Manage features in Wayfinch and install it from the offline package.",
                null), 0);
            SetupButton back = Primary("&Back to Setup", Manage);
            SetupButton close = Secondary("Close", Close);
            Compose(Feature(module, true) + " is removed", "The shared copy is gone for every profile", content,
                PreviewNote, back, close, back, close);
        }

        private string RollbackTitle()
        {
            bool newer = state.Installed != null && state.Previous.Build > state.Installed.Build;
            return (newer ? "Return to " : "Go back to ") + Short(state.Previous);
        }

        private void ShowUpdate()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("New: " + Plain(state.Package), "Installed now: " + Plain(state.Installed) +
                "\r\nSigned with Wayfinch’s development key"), 8);
            content.Put(Row("Before you update", "Close every Wayfinch window. Setup won’t close them for you.", null), 6);
            content.Put(Row("What stays the same",
                "Your profile, shortcuts and Windows choices. Updating doesn’t turn on any features.", null), 0);
            content.Put(Row("If something goes wrong",
                "Setup keeps the version you have now, so you can go back to it from here.", null), 0);
            string package = packagePath;
            SetupButton update = Primary("&Update", delegate
            {
                Choices kept = state.Options;
                Operate("Updating Wayfinch", "Wayfinch wasn’t updated",
                    delegate(Action<int, string> report) { actions.Install(package, kept, report); },
                    delegate { Show(delegate { ShowDone(true); }); });
            });
            SetupButton back = Secondary("Not now", Manage);
            Compose("Update Wayfinch", "To version " + state.Package.Version, content, PreviewNote, update, back, update, back);
        }

        private void ShowRollback()
        {
            Release target = state.Previous;
            SetupStack content = new SetupStack(look);
            content.Put(Box(RollbackTitle(), (state.Installed == null ? "" : "Installed now: " + Plain(state.Installed) + "\r\n") +
                "Setup checks the saved copy’s signature and files before using it."), 8);
            content.Put(Row("Before you go back", "Close every Wayfinch window. Setup won’t close them for you.", null), 6);
            content.Put(Row("Your profile isn’t rolled back",
                "An older version may not understand everything a newer one saved. If your profile matters, copy it first.",
                null), 0);
            content.Put(Note("Profile folder: " + actions.ProfileLocation), 6);
            SetupButton go = Primary("&Use " + Short(target), delegate
            {
                Operate("Changing versions", "Wayfinch didn’t change versions", actions.Rollback,
                    delegate { Show(ShowRolledBack); });
            });
            SetupButton back = Secondary("Cancel", Manage);
            Compose("Change to the saved version?", "This replaces the installed browser", content, PreviewNote,
                back, back, go, back);
        }

        private void ShowUninstall()
        {
            SetupStack content = new SetupStack(look);
            if (state.InstalledError != null)
                content.Put(Box("This installation needs attention", Explain(state.InstalledError)), 8);
            content.Put(Row("Removed",
                "The browser, its saved previous version, installed feature packages, and the shortcuts and Windows " +
                "entries Setup created.", null), 6);
            content.Put(Row("Kept", "Your profile, including bookmarks, history and feature data, in " +
                actions.ProfileLocation, null), 0);
            content.Put(Row("Before you uninstall", "Close every Wayfinch window. Setup won’t close them for you.", null), 0);
            bool direct = uninstallRequested;
            SetupButton remove = Danger("&Uninstall", delegate
            {
                Operate("Uninstalling Wayfinch", "Wayfinch wasn’t uninstalled", actions.Uninstall,
                    delegate { Show(ShowUninstalled); }, "Uninstalling isn’t finished");
            });
            SetupButton back = Secondary("Cancel", direct ? (Action)Close : Manage);
            Compose("Uninstall Wayfinch?", state.Installed == null ? "Your profile stays on this PC" :
                Full(state.Installed), content, PreviewNote, back, back, remove, back);
        }

        // An uninstall stopped partway, or the browser's folder was removed by hand.
        private void ShowUnfinished()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("The browser is gone, but some of Wayfinch is still here",
                "An earlier uninstall may have stopped early, or the browser’s files were removed another way."), 8);
            content.Put(Row("Setup will remove",
                "Any remaining program files, including a saved previous version, and the shortcuts and Windows " +
                "entries Setup created. You can install Wayfinch again afterwards.", null), 6);
            content.Put(Row("Kept", "Your profile, including bookmarks, history and feature data, in " +
                actions.ProfileLocation, null), 0);
            SetupButton finish = Danger("&Finish uninstalling", delegate
            {
                Operate("Finishing the uninstall", "Uninstalling isn’t finished", actions.Uninstall,
                    delegate { Show(ShowUninstalled); });
            });
            SetupButton close = Secondary("Not now", Close);
            Compose("Finish uninstalling Wayfinch?", "Your profile stays on this PC", content, PreviewNote,
                close, close, finish, close);
        }

        private void ShowDamaged()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("What Setup found", Explain(state.InstalledError)), 8);
            if (state.Previous != null)
                content.Put(Row(RollbackTitle(), "Setup kept this copy when Wayfinch last changed.",
                    Secondary("&Go back…", delegate { Show(ShowRollback); })), 6);
            content.Put(Row("Uninstall", "Removes the browser and keeps your profile. You can then install again.",
                Secondary("&Uninstall…", delegate { Show(ShowUninstall); })), state.Previous == null ? 6 : 0);
            SetupButton again = Primary("&Check again", delegate { Reload(null); });
            SetupButton close = Secondary("Close", Close);
            Compose("Wayfinch needs attention", "Setup couldn’t verify the installed copy", content, PreviewNote,
                again, close, again, close);
        }

        // Offers nothing that the damaged receipt would stop.
        private void ShowReceiptDamage()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("What Setup found", Explain(state.Damage)), 8);
            SetupButton again = Primary("&Check again", delegate { Reload(null); });
            SetupButton close = Secondary("Close", Close);
            Compose("Wayfinch needs attention", state.Installed != null ? "You can keep using it, but you can’t uninstall it yet" :
                "Setup can’t change or uninstall it yet", content, PreviewNote, again, close, again, close);
        }

        private void ShowWorking(string heading)
        {
            SetupStack content = new SetupStack(look);
            progress = new SetupProgress(look);
            progress.AccessibleName = heading;
            progressText = Paragraph("");
            content.Put(progress, 20);
            content.Put(progressText, 8);
            Compose(heading, "Keep this window open", content, PreviewNote, progress, null);
            ShowProgress();
        }

        private void ShowDone(bool updated)
        {
            if (state.Installed == null) { Route(); return; }
            SetupStack content = new SetupStack(look);
            if (updated)
            {
                content.Put(Row("Your profile and choices are unchanged", "Any features you use keep their settings.", null), 6);
                if (state.Previous != null)
                    content.Put(Row("You can go back", "Setup kept " + Short(state.Previous) +
                        ". Open Setup again if you need it.", null), 0);
            }
            else
            {
                bool offline = Has(state.Installed, "packages/blocking.dll") || Has(state.Installed, "packages/recall.dll");
                content.Put(Row(offline ? "Add features when you want them" : "Just the browser",
                    offline ? "Nothing extra is installed or on. Choose Manage features on a new tab to see what each one does."
                        : "This package has no optional features in it.", null), 6);
                if (state.Options.Register)
                    content.Put(Row(state.Default ? "Wayfinch is your default browser" : "Default browser",
                        state.Default ? "You can change this in Windows at any time."
                            : "Your default hasn’t changed. Windows lets you choose it in Default apps.",
                        Secondary("Open &Default apps", OpenDefaults)), 0);
            }
            content.Put(Row("Update or uninstall later", "Run WayfinchSetup.exe in " + actions.Location, null), 0);
            SetupButton open = Primary("&Open Wayfinch", OpenBrowser);
            SetupButton close = Secondary("Close", Close);
            Compose(updated ? "Wayfinch is updated" : "Wayfinch is installed", Full(state.Installed), content,
                PreviewNote, open, close, open, close);
        }

        private void ShowRolledBack()
        {
            if (state.Installed == null) { Route(); return; }
            SetupStack content = new SetupStack(look);
            content.Put(Row("Your profile wasn’t changed",
                "If something looks wrong in Wayfinch, close it before you make more changes.", null), 6);
            SetupButton open = Primary("&Open Wayfinch", OpenBrowser);
            SetupButton close = Secondary("Close", Close);
            Compose("Wayfinch changed versions", Full(state.Installed), content, PreviewNote, open, close, open, close);
        }

        private void ShowUninstalled()
        {
            if (state.Present || state.InstalledError != null) { uninstallRequested = false; Route(); return; }
            SetupStack content = new SetupStack(look);
            content.Put(Row("Your profile is still here", actions.ProfileLocation +
                "\r\nInstalling Wayfinch again picks it up. Delete the folder yourself if you no longer want it.", null), 6);
            SetupButton close = Primary("Close", Close);
            Compose("Wayfinch is uninstalled", "The browser was removed from this PC", content, PreviewNote, close, close, close);
        }

        private void ShowNotInstalled()
        {
            SetupStack content = new SetupStack(look);
            content.Put(Paragraph("There’s nothing for Setup to remove. If you have a Wayfinch profile, it hasn’t been touched."), 14);
            SetupButton close = Primary("Close", Close);
            Compose("Wayfinch isn’t installed", "Nothing to uninstall", content, PreviewNote, close, close, close);
        }

        private void ShowProblem(string heading, Exception error, string outcome, Action retry)
        {
            SetupStack content = new SetupStack(look);
            content.Put(Box("What went wrong", Explain(error)), 8);
            if (outcome != null)
            {
                content.Put(Row("Where things stand", outcome + " Your profile wasn’t touched.", null), 6);
                content.Put(Row("What to try", "Close every Wayfinch window, then try again. If it keeps failing, copy the " +
                    "details for a bug report.", null), 0);
            }
            SetupButton again = Primary("&Try again", retry);
            SetupButton copy = null;
            copy = Secondary("Copy &details", delegate
            {
                bool copied = CopyDetails(heading, error);
                copy.Text = copied ? "Copied" : "Couldn’t copy";
                footer.PerformLayout();
                Announce(copy.Text);
            });
            SetupButton back = state == null ? Secondary("Close", Close) : Secondary("Back", delegate { Reload(null); });
            Compose(heading, "Setup stopped before finishing", content, PreviewNote, again, back, again, copy, back);
        }

        private static bool CopyDetails(string heading, Exception error)
        {
            List<string> lines = new List<string>();
            lines.Add("Wayfinch Setup: " + heading);
            for (Exception at = error; at != null; at = at.InnerException)
                lines.Add(at.GetType().Name + " 0x" + at.HResult.ToString("X8") + ": " + at.Message);
            try
            {
                Clipboard.SetText(String.Join("\r\n", lines.ToArray()));
                return true;
            }
            catch (ExternalException) { return false; }
        }

        // Explicit actions after setup

        private void OpenBrowser()
        {
            try { actions.OpenBrowser(); }
            catch (Exception error)
            {
                Show(delegate { ShowProblem("Wayfinch didn’t open", error, null, OpenBrowser); });
                return;
            }
            Close();
        }

        private void OpenDefaults()
        {
            try { actions.OpenDefaultApps(); }
            catch (Exception error)
            {
                Show(delegate { ShowProblem("Default apps didn’t open", error, null, OpenDefaults); });
            }
        }
    }
}
