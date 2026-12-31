// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;

namespace Wayfinch.Setup
{
    internal enum Operation { None, Install, Rollback, Options, Uninstall }

    // Stage: Current is untouched. Swap: folders may have moved. Shell:
    // registration may also have changed. Clean: committed, leftovers remain.
    internal enum Phase { None, Stage, Swap, Shell, Clean }

    // The install record and the journal share one file, so one atomic
    // replacement commits both. Choices and HighWater change only on commit.
    internal sealed class DeploymentState
    {
        private const int MaximumSize = 4096;
        // Written only while it has a value, so an idle record never has it.
        private const string OtherKey = "other-setup";
        private static readonly string[] Keys =
        {
            "schema", "high-water", "high-mark", "start-menu", "desktop", "register", "setup",
            "operation", "phase", "fresh", "had-current", "from"
        };

        internal int HighWater;
        internal string HighMark = "";
        internal string SetupHash = "";
        // Before the commit, the setup that is replacing SetupHash. After it,
        // the replaced one, which cleanup may delete.
        internal string OtherSetup = "";
        internal Operation Operation;
        internal Phase Phase;
        internal bool Fresh;
        internal bool HadCurrent;
        internal string From = "";
        private Choices choices = new Choices();

        internal Choices CopyChoices()
        {
            return CopyOf(choices);
        }

        internal void SetChoices(Choices value)
        {
            choices = CopyOf(value);
        }

        internal DeploymentState Copy()
        {
            DeploymentState copy = (DeploymentState)MemberwiseClone();
            copy.choices = CopyOf(choices);
            return copy;
        }

        internal void Finish()
        {
            Operation = Operation.None;
            Phase = Phase.None;
            Fresh = false;
            HadCurrent = false;
            From = "";
            OtherSetup = "";
        }

        internal byte[] Serialize()
        {
            string[] values =
            {
                "1", HighWater.ToString(CultureInfo.InvariantCulture), HighMark, Flag(choices.StartMenu),
                Flag(choices.Desktop), Flag(choices.Register), SetupHash, Operation.ToString(), Phase.ToString(),
                Flag(Fresh), Flag(HadCurrent), From
            };
            StringBuilder text = new StringBuilder();
            for (int i = 0; i < Keys.Length; i++) text.Append(Keys[i]).Append('=').Append(values[i]).Append('\n');
            if (OtherSetup.Length != 0) text.Append(OtherKey).Append('=').Append(OtherSetup).Append('\n');
            return Encoding.ASCII.GetBytes(text.ToString());
        }

        internal static DeploymentState Parse(byte[] bytes)
        {
            if (bytes.Length > MaximumSize) throw Damaged();
            string[] lines = Encoding.ASCII.GetString(bytes).Split('\n');
            bool other = lines.Length == Keys.Length + 2;
            if ((!other && lines.Length != Keys.Length + 1) || lines[lines.Length - 1].Length != 0 ||
                (other && !lines[Keys.Length].StartsWith(OtherKey + "=", StringComparison.Ordinal))) throw Damaged();
            Dictionary<string, string> values = new Dictionary<string, string>();
            for (int i = 0; i < Keys.Length; i++)
            {
                string prefix = Keys[i] + "=";
                if (!lines[i].StartsWith(prefix, StringComparison.Ordinal)) throw Damaged();
                values[Keys[i]] = lines[i].Substring(prefix.Length);
            }
            DeploymentState state = new DeploymentState();
            if (values["schema"] != "1" ||
                !int.TryParse(values["high-water"], NumberStyles.None, CultureInfo.InvariantCulture,
                    out state.HighWater) ||
                !Enum.TryParse(values["operation"], out state.Operation) ||
                !Enum.TryParse(values["phase"], out state.Phase)) throw Damaged();
            state.HighMark = Digest(values["high-mark"]);
            state.SetupHash = Digest(values["setup"]);
            state.From = Digest(values["from"]);
            if (other) state.OtherSetup = Digest(lines[Keys.Length].Substring(OtherKey.Length + 1));
            state.choices.StartMenu = Flag(values["start-menu"]);
            state.choices.Desktop = Flag(values["desktop"]);
            state.choices.Register = Flag(values["register"]);
            state.Fresh = Flag(values["fresh"]);
            state.HadCurrent = Flag(values["had-current"]);
            bool idle = state.Operation == Operation.None;
            if (idle != (state.Phase == Phase.None) || (idle && state.HighWater == 0) ||
                (state.HighWater == 0) != (state.HighMark.Length == 0) ||
                (state.Operation == Operation.Rollback && state.From.Length == 0) ||
                (state.Operation != Operation.Install && state.OtherSetup.Length != 0)) throw Damaged();
            // Rejects numeric enum values and every other noncanonical form.
            if (Encoding.ASCII.GetString(state.Serialize()) != Encoding.ASCII.GetString(bytes)) throw Damaged();
            return state;
        }

        internal static Choices CopyOf(Choices value)
        {
            Choices copy = new Choices();
            copy.StartMenu = value.StartMenu;
            copy.Desktop = value.Desktop;
            copy.Register = value.Register;
            return copy;
        }

        private static string Flag(bool value)
        {
            return value ? "1" : "0";
        }

        private static bool Flag(string value)
        {
            if (value != "0" && value != "1") throw Damaged();
            return value == "1";
        }

        private static string Digest(string value)
        {
            if (value.Length != 0 && value.Length != 64) throw Damaged();
            foreach (char c in value)
                if ((c < '0' || c > '9') && (c < 'a' || c > 'f')) throw Damaged();
            return value;
        }

        private static InvalidDataException Damaged()
        {
            return new InvalidDataException("The Wayfinch install record is damaged. Nothing was changed.");
        }
    }
}
