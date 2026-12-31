// SPDX-License-Identifier: MPL-2.0
using System;
using System.IO;

namespace Wayfinch.Setup
{
    // Owns the per-user install directory. The state file is the only commit
    // point. Until an operation commits, recovery returns to the old release.
    //
    // Root holds Current, Previous, the maintenance copy and the state file.
    // Next, Old and the two spare maintenance copies exist only while an
    // operation is pending. Anything else in Root belongs to someone else and
    // is left alone.
    internal sealed partial class Deployment
    {
        private static readonly string[] Modules = { "blocking", "recall" };

        private readonly InstallLayout layout;
        private readonly IShellIntegration shell;
        private readonly string sourceExe;
        private readonly string next;
        private readonly string old;
        private readonly string statePath;
        private readonly string stateTemp;
        private readonly string setupTemp;
        private readonly string setupOld;
        private readonly string lockPath;

        internal Deployment(InstallLayout layout, IShellIntegration shell, string sourceExe)
        {
            if (layout == null) throw new ArgumentNullException("layout");
            if (shell == null) throw new ArgumentNullException("shell");
            if (string.IsNullOrEmpty(sourceExe)) throw new ArgumentNullException("sourceExe");
            this.layout = layout;
            this.shell = shell;
            this.sourceExe = Path.GetFullPath(sourceExe);
            next = Path.Combine(layout.Root, "Next");
            old = Path.Combine(layout.Root, "Old");
            statePath = Path.Combine(layout.Root, "state.txt");
            stateTemp = Path.Combine(layout.Root, "state.new");
            setupTemp = Path.Combine(layout.Root, "WayfinchSetup.new");
            setupOld = Path.Combine(layout.Root, "WayfinchSetup.old");
            lockPath = Path.Combine(layout.Root, "setup.lock");
        }

        // Compiled away unless a test supplies the other half.
        partial void Checkpoint(string name);

        // Reads the signed receipt. Every operation that relies on the files
        // also hashes them. An interrupted operation is recovered first.
        internal Release Installed()
        {
            Read();
            return Receipt(layout.Current);
        }

        // Also true when Current is missing or an uninstall still has files to
        // remove. Uninstall can finish the job in both cases.
        internal bool HasInstallation()
        {
            return Read() != null;
        }

        internal Release Previous()
        {
            DeploymentState state = Read();
            if (state != null && state.Operation == Operation.Uninstall) return null;
            return Receipt(layout.Previous);
        }

        internal Choices Options()
        {
            DeploymentState state = Read();
            return state == null ? new Choices() : state.CopyChoices();
        }

        internal void Install(string packagePath, Choices options, Action<int, string> report)
        {
            if (string.IsNullOrEmpty(packagePath)) throw new ArgumentNullException("packagePath");
            CheckLinks();
            Report(report, 0, "Checking the package");
            Release release = Payload.Inspect(packagePath);
            CheckPathLengths(release);
            using (Lock())
            {
                DeploymentState saved = Ready();
                Release current = Receipt(layout.Current);
                DeploymentState state = saved == null ? new DeploymentState() : saved.Copy();
                Choices choices = options == null ? state.CopyChoices() : DeploymentState.CopyOf(options);
                if (current != null && Fingerprint(current) == Fingerprint(release))
                {
                    Reapply(state, current, choices, report);
                    Report(report, 100, "This version is already installed. Your choices are saved.");
                    return;
                }
                RefuseDowngrade(state, current, release);
                ReleaseFile setup = SetupEntry(release);

                string[] enabled = new string[0];
                if (current != null)
                {
                    Report(report, 5, "Checking the installed files");
                    Payload.VerifyInstalled(layout.Current, null);
                    enabled = Enabled(layout.Current, current);
                    RequireSources(release, enabled, "This package");
                    Release previous = Receipt(layout.Previous);
                    if (previous != null) RequireKnown(layout.Previous, previous);
                    RequireIdle(layout.Current);
                    RequireIdle(layout.Previous);
                }

                if (saved != null) PrepareSetup(state);
                // A package without its own setup keeps the installed copy.
                string setupHash = setup != null ? setup.Sha256 :
                    saved == null ? DeploymentFiles.Hash(sourceExe) : state.SetupHash;
                state.OtherSetup = setupHash == state.SetupHash ? "" : setupHash;
                state.Operation = Operation.Install;
                state.Phase = Phase.Stage;
                state.Fresh = saved == null;
                state.HadCurrent = current != null;
                try
                {
                    Save(state);
                    Checkpoint("staging");
                    Release extracted = Payload.Extract(packagePath, next, Scale(report, 10, 70));
                    if (Fingerprint(extracted) != Fingerprint(release))
                        throw new InvalidDataException("The package changed while it was being installed.");
                    SyncModules(next, release, enabled);
                    Report(report, 72, "Verifying the new files");
                    Payload.VerifyInstalled(next, null);
                    RuntimeAccess.Verify(Path.Combine(next, "browser"));
                    if (state.OtherSetup.Length != 0)
                    {
                        DeploymentFiles.CopyVerified(setup == null ? sourceExe : SetupIn(next), setupTemp,
                            state.OtherSetup);
                        Checkpoint("setup-copied");
                    }
                    Checkpoint("staged");

                    Report(report, 88, "Switching to the new version");
                    RequireIdle(layout.Current);
                    state.Phase = Phase.Swap;
                    Save(state);
                    Checkpoint("swap");
                    if (current != null)
                    {
                        if (HasDirectory(layout.Previous)) DeploymentFiles.Move(layout.Previous, old);
                        Checkpoint("previous-moved");
                        DeploymentFiles.Move(layout.Current, layout.Previous);
                        Checkpoint("current-moved");
                        // The browser may have started since the last check.
                        RequireIdle(layout.Previous);
                    }
                    DeploymentFiles.Move(next, layout.Current);
                    Checkpoint("swapped");
                    SwapSetup(state);
                    ApplyShell(state, release, choices);
                    DeploymentState done = state.Copy();
                    if (state.OtherSetup.Length != 0)
                    {
                        done.SetupHash = state.OtherSetup;
                        done.OtherSetup = state.SetupHash;
                    }
                    done.SetChoices(choices);
                    done.HighWater = release.Build;
                    done.HighMark = Fingerprint(release);
                    done.Phase = Phase.Clean;
                    Save(done);
                    Checkpoint("committed");
                }
                catch (Exception error)
                {
                    Restore(error);
                    throw;
                }
                Report(report, 95, "Removing the oldest version");
                CleanLater();
                Report(report, 100, "Wayfinch is installed");
            }
        }

        // Swaps Current and Previous. The high-water mark stays put, so an old
        // package remains refused and only the newest accepted one can return.
        // The maintenance copy stays too, since it is the newest trusted one.
        internal void Rollback(Action<int, string> report)
        {
            CheckLinks();
            if (!Directory.Exists(layout.Root)) throw new InvalidOperationException("Wayfinch is not installed.");
            using (Lock())
            {
                DeploymentState state = Ready();
                Release current = Receipt(layout.Current);
                Release previous = Receipt(layout.Previous);
                if (state == null || current == null) throw new InvalidOperationException("Wayfinch is not installed.");
                if (previous == null) throw new InvalidOperationException("There is no previous version to restore.");
                Report(report, 5, "Verifying the previous version");
                Payload.VerifyInstalled(layout.Previous, Scale(report, 5, 70));
                RuntimeAccess.Verify(Path.Combine(layout.Previous, "browser"));
                // Damage to signed files in Current is a reason to roll back.
                // Unrecognized files still stop here.
                RequireKnown(layout.Current, current);
                string[] enabled = Enabled(layout.Current, current);
                RequireSources(previous, enabled, "The previous version");
                RequireIdle(layout.Current);
                RequireIdle(layout.Previous);
                PrepareSetup(state);

                state.Operation = Operation.Rollback;
                state.Phase = Phase.Stage;
                state.Fresh = false;
                state.HadCurrent = true;
                state.From = Fingerprint(current);
                try
                {
                    Save(state);
                    Checkpoint("staging");
                    SyncModules(layout.Previous, previous, enabled);
                    Checkpoint("staged");
                    Report(report, 80, "Switching versions");
                    state.Phase = Phase.Swap;
                    Save(state);
                    Checkpoint("swap");
                    DeploymentFiles.Move(layout.Current, next);
                    Checkpoint("current-moved");
                    RequireIdle(next);
                    DeploymentFiles.Move(layout.Previous, layout.Current);
                    Checkpoint("previous-moved");
                    DeploymentFiles.Move(next, layout.Previous);
                    Checkpoint("swapped");
                    ApplyShell(state, previous, state.CopyChoices());
                    DeploymentState done = state.Copy();
                    done.Finish();
                    Save(done);
                    Checkpoint("committed");
                }
                catch (Exception error)
                {
                    Restore(error);
                    throw;
                }
                Report(report, 100, "The previous version is restored");
            }
        }

        internal void Uninstall(Action<int, string> report)
        {
            RequireSeparateSetup();
            CheckLinks();
            if (!Directory.Exists(layout.Root)) return;
            using (Lock())
            {
                RequireOutside();
                DeploymentState state = Load();
                if (state != null && state.Operation == Operation.Uninstall && state.Phase == Phase.Clean)
                {
                    FinishUninstall(state, report);
                    return;
                }
                state = Ready();
                if (state == null) return;
                Report(report, 5, "Checking the installed files");
                foreach (string directory in new[] { layout.Current, layout.Previous })
                {
                    Release release = Receipt(directory);
                    if (release == null) continue;
                    RequireKnown(directory, release);
                    RequireIdle(directory);
                }
                state.Operation = Operation.Uninstall;
                state.Phase = Phase.Swap;
                state.Fresh = false;
                state.HadCurrent = HasDirectory(layout.Current);
                try
                {
                    Save(state);
                    Checkpoint("swap");
                    if (state.HadCurrent)
                    {
                        DeploymentFiles.Move(layout.Current, next);
                        Checkpoint("current-moved");
                        RequireIdle(next);
                    }
                    Report(report, 30, "Removing shortcuts and registration");
                    state.Phase = Phase.Shell;
                    Save(state);
                    Checkpoint("shell");
                    try
                    {
                        shell.Remove(layout);
                    }
                    catch (ShellRollbackException)
                    {
                        throw;
                    }
                    catch
                    {
                        MarkShellUntouched(state);
                        throw;
                    }
                    Checkpoint("applied");
                    DeploymentState done = state.Copy();
                    done.Phase = Phase.Clean;
                    Save(done);
                    Checkpoint("committed");
                }
                catch (Exception error)
                {
                    Restore(error);
                    throw;
                }
                FinishUninstall(Load(), report);
            }
        }

        private void FinishUninstall(DeploymentState state, Action<int, string> report)
        {
            Report(report, 50, "Removing program files");
            try
            {
                Clean(state);
            }
            catch (Exception error)
            {
                throw new IOException("Wayfinch was removed from Windows, but some program files remain in " +
                    layout.Root + ". Run uninstall again from the downloaded setup. " + error.Message, error);
            }
            Report(report, 100, "Wayfinch is uninstalled");
        }

        // Changes shortcuts and registration only. The browser may be running.
        internal void ChangeOptions(Choices choices, Action<int, string> report)
        {
            if (choices == null) throw new ArgumentNullException("choices");
            CheckLinks();
            if (!Directory.Exists(layout.Root)) throw new InvalidOperationException("Wayfinch is not installed.");
            using (Lock())
            {
                DeploymentState state = Ready();
                Release current = Receipt(layout.Current);
                if (state == null || current == null) throw new InvalidOperationException("Wayfinch is not installed.");
                Reapply(state, current, DeploymentState.CopyOf(choices), report);
                Report(report, 100, "Your choices are saved.");
            }
        }

        // Same release: no program files change, only the user's choices.
        private void Reapply(DeploymentState state, Release current, Choices choices, Action<int, string> report)
        {
            Report(report, 10, "Checking the installed files");
            Payload.VerifyInstalled(layout.Current, Scale(report, 10, 85));
            PrepareSetup(state);
            state.Operation = Operation.Options;
            state.Fresh = false;
            state.HadCurrent = true;
            try
            {
                ApplyShell(state, current, choices);
                DeploymentState done = state.Copy();
                done.SetChoices(choices);
                done.Finish();
                Save(done);
                Checkpoint("committed");
            }
            catch (Exception error)
            {
                Restore(error);
                throw;
            }
        }

        private void ApplyShell(DeploymentState state, Release release, Choices choices)
        {
            RequireSetup(state.OtherSetup.Length != 0 ? state.OtherSetup : state.SetupHash);
            state.Phase = Phase.Shell;
            Save(state);
            Checkpoint("shell");
            try
            {
                shell.Apply(layout, release, choices);
            }
            catch (ShellRollbackException)
            {
                throw;
            }
            catch
            {
                MarkShellUntouched(state);
                throw;
            }
            Checkpoint("applied");
        }

        // A failed Apply or Remove has already restored itself, unless it threw
        // ShellRollbackException. In that case, or if this save fails too, the
        // phase stays at Shell and recovery applies the old registration again.
        private void MarkShellUntouched(DeploymentState state)
        {
            try
            {
                state.Phase = Phase.Swap;
                Save(state);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private static void RefuseDowngrade(DeploymentState state, Release current, Release release)
        {
            if (release.Build < state.HighWater || (current != null && release.Build < current.Build))
                throw new InvalidOperationException("This package is older than a version already installed here. " +
                    "In Manage Wayfinch, choose Go back if a saved version is available.");
            if ((release.Build == state.HighWater && Fingerprint(release) != state.HighMark) ||
                (current != null && release.Build == current.Build))
                throw new InvalidOperationException("This package has the same build number as an installed version " +
                    "but different contents. Nothing was changed.");
        }

        private DeploymentState Read()
        {
            CheckLinks();
            DeploymentState state = Load();
            if (state == null)
            {
                if (Directory.Exists(layout.Root)) RequireVacant();
                return null;
            }
            // Leftover files do not affect which release is active.
            if (state.Operation == Operation.None || state.Phase == Phase.Clean) return state;
            using (Lock()) return Ready();
        }

        // Call with the lock held.
        private DeploymentState Ready()
        {
            CheckLinks();
            RequireOutside();
            DeploymentState state = Load();
            if (state != null && state.Operation != Operation.None)
            {
                Recover(state);
                state = Load();
            }
            if (state == null)
            {
                RequireVacant();
                return null;
            }
            foreach (string path in new[] { next, old })
                if (HasDirectory(path)) throw Unrecognized(path);
            foreach (string path in new[] { setupTemp, setupOld })
                if (HasFile(path)) throw Unrecognized(path);
            return state;
        }

        private void RequireVacant()
        {
            foreach (string path in new[] { layout.Current, layout.Previous, next, old })
                if (HasDirectory(path)) throw Unrecognized(path);
            foreach (string path in new[] { layout.SetupExe, setupTemp, setupOld })
                if (HasFile(path)) throw Unrecognized(path);
        }

        private void Restore(Exception error)
        {
            try
            {
                DeploymentState state = Load();
                if (state != null) Recover(state);
            }
            catch (Exception second)
            {
                throw new IOException(error.Message + " Setup could not finish restoring the earlier state. " +
                    "Close Wayfinch and open setup again to retry. " + second.Message, error);
            }
        }

        private void Recover(DeploymentState state)
        {
            if (state.Operation == Operation.None) return;
            if (state.Phase == Phase.Clean)
            {
                Clean(state);
                return;
            }
            if (state.Phase != Phase.Stage)
            {
                if (state.Operation == Operation.Install) UndoInstall(state);
                else if (state.Operation == Operation.Rollback) UndoRollback(state);
                else if (state.Operation == Operation.Uninstall && state.HadCurrent && !HasDirectory(layout.Current))
                    DeploymentFiles.Move(next, layout.Current);
                UndoSetup(state);
                if (state.Phase == Phase.Shell)
                {
                    if (state.HadCurrent)
                    {
                        if (!HasFile(layout.SetupExe)) RepairSetup(state);
                        RequireSetup(state.SetupHash);
                        shell.Apply(layout, Payload.Receipt(layout.Current), state.CopyChoices());
                    }
                    else shell.Remove(layout);
                }
                // Next is about to go. Never read its absence as a finished swap.
                state.Phase = Phase.Stage;
                Save(state);
                Checkpoint("undone");
            }
            // The journal existed before these copies, so all of them are ours.
            if (HasFile(setupTemp)) DeploymentFiles.Delete(setupTemp);
            if (state.Operation == Operation.Install)
            {
                if (HasDirectory(next)) DeploymentFiles.DeleteStaging(next);
                if (state.Fresh)
                {
                    DeploymentFiles.Delete(statePath);
                    return;
                }
            }
            else if (state.Operation == Operation.Rollback)
            {
                RemovePartialModules(layout.Previous);
            }
            state.Finish();
            Save(state);
        }

        // Next is missing only after the final move, and Current only between
        // the last two. Each step leaves a layout this method can resume from.
        private void UndoInstall(DeploymentState state)
        {
            if (!HasDirectory(next) && HasDirectory(layout.Current))
            {
                RequireIdle(layout.Current);
                DeploymentFiles.Move(layout.Current, next);
            }
            if (state.HadCurrent && !HasDirectory(layout.Current))
                DeploymentFiles.Move(layout.Previous, layout.Current);
            if (HasDirectory(old) && !HasDirectory(layout.Previous))
                DeploymentFiles.Move(old, layout.Previous);
        }

        // A finished swap looks like an untouched one, so compare the receipt.
        private void UndoRollback(DeploymentState state)
        {
            if (!HasDirectory(next))
            {
                if (Fingerprint(Payload.Receipt(layout.Current)) == state.From) return;
                RequireIdle(layout.Current);
                DeploymentFiles.Move(layout.Previous, next);
            }
            if (HasDirectory(layout.Current))
            {
                RequireIdle(layout.Current);
                DeploymentFiles.Move(layout.Current, layout.Previous);
            }
            DeploymentFiles.Move(next, layout.Current);
        }

        private void CleanLater()
        {
            // The update is complete. The next operation retries a cleanup
            // that failed, for example because a scanner held a file open.
            try
            {
                Clean(Load());
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (InvalidDataException) { }
        }

        private void Clean(DeploymentState state)
        {
            if (state.Operation == Operation.Install)
            {
                DeletePackage(old);
                Checkpoint("old-deleted");
                if (state.OtherSetup.Length != 0 && HasFile(setupOld))
                {
                    if (DeploymentFiles.Hash(setupOld) != state.OtherSetup) throw Unrecognized(setupOld);
                    DeploymentFiles.Delete(setupOld);
                    Checkpoint("setup-cleaned");
                }
                state.Finish();
                Save(state);
                return;
            }
            RequireSeparateSetup();
            DeletePackage(next);
            Checkpoint("current-deleted");
            DeletePackage(layout.Previous);
            Checkpoint("previous-deleted");
            RemoveSetup(state.SetupHash);
            Checkpoint("setup-deleted");
            DeploymentFiles.Delete(statePath);
        }

        private void RequireSeparateSetup()
        {
            if (string.Equals(sourceExe, Path.GetFullPath(layout.SetupExe), StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Uninstall must run from a copy of setup outside the install folder.");
        }

        private Release Receipt(string directory)
        {
            if (!HasDirectory(directory)) return null;
            try
            {
                return Payload.Receipt(directory);
            }
            catch (Exception error)
            {
                // Other errors, such as a busy file, say nothing about the receipt.
                bool damaged = error is InvalidDataException || error is FileNotFoundException;
                if (!damaged || !HasDirectory(directory)) throw;
                throw new ReceiptException(ReceiptAdvice(directory), error);
            }
        }

        // A setup built with another key sees the same thing, so the installed
        // one comes first. Setup never moves or deletes the folder itself.
        private string ReceiptAdvice(string directory)
        {
            bool current = SamePath(directory, layout.Current);
            return "The signed record for the " + (current ? "installed version" : "saved previous version") + " in " +
                directory + " is missing or not valid. Setup can't tell which files there are its own, so it left them alone.\r\n" +
                "First, close this window, open " + layout.SetupExe + " and check again.\r\n" +
                "If that Setup shows this too, close Wayfinch and move only the " + Path.GetFileName(directory) +
                " folder to a safe place outside " + layout.Root + ". Keep it, in case you need its files. Then open Setup again to " +
                (current ? "finish uninstalling. After that, you can install Wayfinch again." : "update or uninstall Wayfinch.");
        }

        private DeploymentState Load()
        {
            return HasFile(statePath) ? DeploymentState.Parse(File.ReadAllBytes(statePath)) : null;
        }

        private void Save(DeploymentState state)
        {
            DeploymentFiles.Replace(statePath, stateTemp, state.Serialize());
        }
    }
}
