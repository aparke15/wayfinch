// SPDX-License-Identifier: MPL-2.0
using System;
using System.IO;

namespace Wayfinch.Setup
{
    // The active module files that every profile shares. Removing a feature in
    // a profile leaves them in place. Only the user removes one here.
    internal sealed partial class Deployment
    {
        // Throws when a copy is not the signed one.
        internal string[] InstalledModules()
        {
            Read();
            Release current = Receipt(layout.Current);
            if (current == null) return new string[0];
            HasDirectory(layout.BrowserDir);
            return Enabled(layout.Current, current);
        }

        // One verified deletion, so there is nothing to journal or undo. The
        // offline copy stays in packages, and Previous keeps its own files.
        internal void RemoveModule(string module, Action<int, string> report)
        {
            if (Array.IndexOf(Modules, module) < 0) throw new ArgumentException("Setup does not know this feature.");
            CheckLinks();
            if (!Directory.Exists(layout.Root)) throw new InvalidOperationException("Wayfinch is not installed.");
            using (Lock())
            {
                DeploymentState state = Ready();
                Release current = Receipt(layout.Current);
                if (state == null || current == null) throw new InvalidOperationException("Wayfinch is not installed.");
                Report(report, 10, "Checking the installed files");
                HasDirectory(layout.BrowserDir);
                string path = ModulePath(layout.Current, module);
                if (!HasFile(path))
                    throw new InvalidOperationException("The shared files for " + FeatureName(module) + " are not installed.");
                RequireIdle(layout.Current);
                Report(report, 60, "Removing " + FeatureName(module));
                // Check last, right before the deletion.
                if (!HasFile(path) || !Matches(path, Source(current, module))) throw Unrecognized(path);
                DeploymentFiles.Delete(path);
                Report(report, 100, FeatureName(module) + " is removed");
            }
        }

        private static string FeatureName(string module)
        {
            return module == "recall" ? "Recall" : "Request blocking";
        }
    }
}
