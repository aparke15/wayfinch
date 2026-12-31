// SPDX-License-Identifier: MPL-2.0
using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace Wayfinch.Setup
{
    // Everything the window can ask for. It has no other route to the system.
    internal interface ISetupActions
    {
        string Location { get; }
        string ProfileLocation { get; }

        // Also true when the browser is gone but Setup still has something to remove.
        bool HasInstallation();
        Release Installed();
        Release Previous();
        Choices Options();
        Release Inspect(string packagePath);
        void Install(string packagePath, Choices options, Action<int, string> report);
        void ChangeOptions(Choices options, Action<int, string> report);
        void Rollback(Action<int, string> report);

        // Feature copies that every profile shares: "blocking", "recall" or neither.
        string[] InstalledModules();
        void RemoveModule(string module, Action<int, string> report);
        void Uninstall(Action<int, string> report);
        bool IsDefault();
        void OpenDefaultApps();
        void OpenBrowser();
        string PickPackage(IWin32Window owner);
    }

    internal sealed class SetupActions : ISetupActions
    {
        private readonly InstallLayout layout;
        private readonly Deployment deployment;

        internal SetupActions(InstallLayout layout, Deployment deployment)
        {
            if (layout == null) throw new ArgumentNullException("layout");
            if (deployment == null) throw new ArgumentNullException("deployment");
            this.layout = layout;
            this.deployment = deployment;
        }

        public string Location { get { return layout.Root; } }

        public string ProfileLocation
        {
            get
            {
                return Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    @"Wayfinch\Development\User Data");
            }
        }

        public bool HasInstallation() { return deployment.HasInstallation(); }
        public Release Installed() { return deployment.Installed(); }
        public Release Previous() { return deployment.Previous(); }
        public Choices Options() { return deployment.Options(); }
        public Release Inspect(string packagePath) { return Payload.Inspect(packagePath); }

        public void Install(string packagePath, Choices options, Action<int, string> report)
        {
            deployment.Install(packagePath, options, report);
        }

        public void ChangeOptions(Choices options, Action<int, string> report)
        {
            deployment.ChangeOptions(options, report);
        }

        public void Rollback(Action<int, string> report) { deployment.Rollback(report); }
        public string[] InstalledModules() { return deployment.InstalledModules(); }
        public void RemoveModule(string module, Action<int, string> report) { deployment.RemoveModule(module, report); }

        public void Uninstall(Action<int, string> report)
        {
            Program.Uninstall(deployment, layout, report);
        }

        public bool IsDefault() { return WindowsShell.IsDefault(layout); }
        public void OpenDefaultApps() { WindowsShell.OpenDefaultApps(); }

        public void OpenBrowser()
        {
            ProcessStartInfo start = new ProcessStartInfo(layout.BrowserExe,
                "--no-first-run --no-default-browser-check");
            start.UseShellExecute = false;
            start.WorkingDirectory = layout.BrowserDir;
            using (Process.Start(start)) { }
        }

        public string PickPackage(IWin32Window owner)
        {
            using (OpenFileDialog dialog = new OpenFileDialog())
            {
                dialog.Title = "Choose a Wayfinch package";
                dialog.Filter = "Wayfinch package (*.wfu)|*.wfu";
                dialog.CheckFileExists = true;
                dialog.Multiselect = false;
                dialog.RestoreDirectory = true;
                return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.FileName : null;
            }
        }
    }
}
