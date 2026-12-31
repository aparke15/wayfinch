// SPDX-License-Identifier: MPL-2.0
using System;
using System.IO;

namespace Wayfinch.Setup
{
    // Keeps Root\WayfinchSetup.exe trusted. Its hash is in the state file, and
    // a file with any other hash is never registered, replaced or deleted.
    //
    // An update stages the signed copy as WayfinchSetup.new. The swap keeps the
    // displaced file as WayfinchSetup.old until the state file commits.
    internal sealed partial class Deployment
    {
        private const string SetupPath = "setup/WayfinchSetup.exe";
        private const long MaximumSetupSize = 8 * 1024 * 1024;

        private static ReleaseFile SetupEntry(Release release)
        {
            foreach (ReleaseFile file in release.Files)
            {
                if (file.Path != SetupPath) continue;
                if (file.Size < 1 || file.Size > MaximumSetupSize)
                    throw new InvalidDataException("The setup program in this release has an unexpected size.");
                return file;
            }
            return null;
        }

        private static string SetupIn(string directory)
        {
            return Path.Combine(directory, "setup", "WayfinchSetup.exe");
        }

        // A setup inside a release folder would block the moves of that folder.
        private void RequireOutside()
        {
            foreach (string directory in new[] { layout.Current, layout.Previous, next, old })
                if (sourceExe.StartsWith(directory + "\\", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidOperationException("This copy of setup is part of an installed version and cannot " +
                        "change it. Open " + layout.SetupExe + " instead.");
        }

        private void RequireSetup(string hash)
        {
            if (!HasFile(layout.SetupExe) || DeploymentFiles.Hash(layout.SetupExe) != hash)
                throw new IOException("The Wayfinch maintenance program was changed or replaced, so setup left it " +
                    "alone. Move " + layout.SetupExe + " somewhere else and try again. Setup will restore its own copy.");
        }

        // Call after all other checks and before the operation is journaled.
        private void PrepareSetup(DeploymentState state)
        {
            if (HasFile(layout.SetupExe))
            {
                RequireSetup(state.SetupHash);
                return;
            }
            state.Operation = Operation.Options;
            state.Phase = Phase.Stage;
            try
            {
                RepairSetup(state);
            }
            catch (Exception error)
            {
                Restore(error);
                throw;
            }
        }

        // Replaces a missing copy. The caller has set a pending operation, so
        // recovery removes a partial file. The new hash is saved first because
        // it is harmless while no file is there.
        private void RepairSetup(DeploymentState state)
        {
            string source = SetupSource(state.SetupHash);
            state.SetupHash = DeploymentFiles.Hash(source);
            Save(state);
            Checkpoint("setup-repairing");
            DeploymentFiles.CopyVerified(source, setupTemp, state.SetupHash);
            Checkpoint("setup-copied");
            DeploymentFiles.Move(setupTemp, layout.SetupExe);
            Checkpoint("setup-repaired");
        }

        // Prefers the recorded copy, then the newest signed one. The running
        // setup is the last resort, for releases that carry none.
        private string SetupSource(string recorded)
        {
            string best = sourceExe;
            int build = 0;
            foreach (string directory in new[] { layout.Current, layout.Previous })
            {
                try
                {
                    Release release = Receipt(directory);
                    ReleaseFile entry = release == null ? null : SetupEntry(release);
                    if (entry == null) continue;
                    string path = SetupIn(directory);
                    HasDirectory(Path.GetDirectoryName(path));
                    if (!HasFile(path) || !Matches(path, entry)) continue;
                    if (entry.Sha256 == recorded) return path;
                    if (release.Build <= build) continue;
                    best = path;
                    build = release.Build;
                }
                catch (InvalidDataException) { }
                catch (IOException) { }
            }
            return best;
        }

        private void SwapSetup(DeploymentState state)
        {
            if (state.OtherSetup.Length == 0) return;
            if (DeploymentFiles.Hash(setupTemp) != state.OtherSetup) throw Unrecognized(setupTemp);
            if (state.Fresh)
            {
                DeploymentFiles.Move(setupTemp, layout.SetupExe);
            }
            else
            {
                RequireSetup(state.SetupHash);
                DeploymentFiles.Exchange(setupTemp, layout.SetupExe, setupOld);
                // Someone may have replaced it since the check. Undo puts the
                // displaced file back, whatever it is.
                if (DeploymentFiles.Hash(setupOld) != state.SetupHash)
                    throw new IOException("The Wayfinch maintenance program changed during the update.");
            }
            Checkpoint("setup-moved");
        }

        // Returns the displaced copy and removes the staged one. Windows can
        // also stop a replacement with only WayfinchSetup.old and .new present.
        private void UndoSetup(DeploymentState state)
        {
            if (state.OtherSetup.Length != 0)
            {
                // It was complete before the swap began. A different one is not ours.
                if (HasFile(setupTemp) && DeploymentFiles.Hash(setupTemp) != state.OtherSetup)
                    throw Unrecognized(setupTemp);
                bool replaced = HasFile(layout.SetupExe) &&
                    DeploymentFiles.Hash(layout.SetupExe) == state.OtherSetup;
                if (HasFile(setupOld))
                {
                    if (!HasFile(layout.SetupExe))
                    {
                        DeploymentFiles.Move(setupOld, layout.SetupExe);
                    }
                    else
                    {
                        if (!replaced) throw Unrecognized(layout.SetupExe);
                        if (HasFile(setupTemp)) DeploymentFiles.Delete(setupTemp);
                        DeploymentFiles.Exchange(setupOld, layout.SetupExe, setupTemp);
                        Checkpoint("setup-returned");
                        if (DeploymentFiles.Hash(setupTemp) != state.OtherSetup) throw Unrecognized(setupTemp);
                    }
                }
                else if (state.Fresh)
                {
                    RemoveSetup(state.OtherSetup);
                }
                else if (replaced)
                {
                    // The old copy is gone. This one is signed too, so keep it.
                    state.SetupHash = state.OtherSetup;
                }
            }
            if (HasFile(setupTemp)) DeploymentFiles.Delete(setupTemp);
            Checkpoint("setup-undone");
            state.OtherSetup = "";
            Save(state);
        }

        // A maintenance copy that someone replaced is no longer ours.
        private void RemoveSetup(string hash)
        {
            if (HasFile(layout.SetupExe) && DeploymentFiles.Hash(layout.SetupExe) == hash)
                DeploymentFiles.Delete(layout.SetupExe);
        }
    }
}
