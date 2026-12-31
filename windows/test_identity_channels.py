# SPDX-License-Identifier: MPL-2.0
"""Check the channel table against the shipped identity code.

Set WAYFINCH_ENGINE_SRC to a Chromium source root containing `brave` to also
check the values that come from the engine. That test only reads.
"""

import os
from pathlib import Path
import re
import unittest

import default_browser_identity
import identity_channels as channels
import profile_paths
import release_package
import shell_identity
import stability_identity
import version_identity

ROOT = channels.ROOT
WINDOWS = ROOT / "windows"
ENGINE = os.environ.get("WAYFINCH_ENGINE_SRC")
# Every spelling of the preview's channel name in Python, C#, C++, HTML and JS.
CHANNEL = re.compile(r"Wayfinch[ .]?Development|Wayfinch\\{1,2}Development")
CODE = {".py", ".cs", ".cc", ".h", ".gn", ".gni", ".js", ".html", ".css", ".manifest", ".cmd"}
# Folders that hold test tools and design prototypes. None of them ship.
UNSHIPPED = {"tests", "lab", "bench", "daily-use", "prototypes"}
GUID = re.compile(r"\{[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}\}")


def guid_source(guid):
    """The start of a GUID as the engine's C++ initializers spell it."""
    first, second, third = guid.strip("{}").split("-")[:3]
    return tuple(int(part, 16) for part in (first, second, third))


class ChannelTableTests(unittest.TestCase):
    def setUp(self):
        self.table = channels.load()
        self.rows = {row["id"]: row for row in self.table["rows"]}
        self.preview = channels.values(self.table, "preview")
        self.beta = channels.values(self.table, "beta")

    def test_shape(self):
        self.assertEqual(self.table["schema"], 1)
        self.assertEqual(self.table["beta_status"], "proposed")
        self.assertEqual(len(self.rows), len(self.table["rows"]))
        for row in self.table["rows"]:
            with self.subTest(row["id"]):
                self.assertIn(row["group"], channels.GROUPS)
                self.assertTrue(set(channels.CHANNELS) <= set(row))
                self.assertIsInstance(row["preview"], str)
                self.assertTrue(row["written_by"] and row["removed_by"])
                # Each preview value names the code it comes from, or the engine.
                self.assertNotEqual("source" in row, "inherited" in row)
                self.assertTrue(row["beta"] is not None or "note" in row)

    def test_preview_column_matches_the_shipped_source(self):
        for row in self.table["rows"]:
            for source in row.get("source", ()):
                with self.subTest(row["id"], file=source["file"]):
                    self.assertIn(source["text"], (ROOT / source["file"]).read_text(encoding="utf-8"))

    def test_preview_values_match_the_python_constants(self):
        def unescape(literal):
            return literal.removeprefix('L"').removesuffix('"').replace("\\\\", "\\")

        for name, actual in {
            "product_id": release_package.PRODUCT,
            "display_name": shell_identity.DISPLAY_NAME,
            "executable": shell_identity.EXECUTABLE,
            "app_user_model_id": default_browser_identity.APP_ID,
            "html_prog_id": default_browser_identity.PROG_ID,
            "class_key": "HKCU\\" + default_browser_identity.COMMAND.removesuffix("\\shell\\open\\command"),
            "client_key": "HKCU\\" + default_browser_identity.CAPABILITIES.removesuffix("\\Capabilities"),
            "user_data_dir": "%LOCALAPPDATA%\\" + unescape(profile_paths.SUBDIRECTORY) + "\\User Data",
            "stability_key": "HKCU\\" + unescape(stability_identity.KEY),
            "file_description": version_identity.NAMES["FileDescription"][1],
            "version_product_name": version_identity.NAMES["ProductName"][1],
            "version_internal_name": version_identity.NAMES["InternalName"][1],
        }.items():
            self.assertEqual(self.preview[name], actual, name)

    def test_preview_values_match_setup(self):
        """Resolve Setup's own string constants, including the ones it joins."""
        constants = {}
        for name in ("Contracts.cs", "Program.cs", "WindowsShell.cs"):
            for key, expression in re.findall(r"const string (\w+) = ([^;]+);",
                                              (WINDOWS / "setup" / name).read_text(encoding="utf-8")):
                parts = []
                for part in expression.split(" + "):
                    part = part.strip()
                    if part.startswith('@"'):
                        parts.append(part[2:-1])
                    elif part.startswith('"'):
                        parts.append(part[1:-1].replace("\\\\", "\\"))
                    else:
                        parts.append(constants[part.removeprefix("InstallLayout.")])
                constants[key] = "".join(parts)
        for name, key in {"product_id": "Product", "display_name": "DisplayName", "app_user_model_id": "AppId",
                          "setup_app_user_model_id": "SetupAppId", "setup_mutex": "InstanceName",
                          "setup_temp_prefix": "CopyPrefix", "setup_executable": "CopyName",
                          "package_file": "PackageName", "html_prog_id": "ProgId"}.items():
            self.assertEqual(self.preview[name], constants[key], name)
        for name, key in {"class_key": "ClassKey", "client_key": "ClientKey", "app_paths_key": "AppPathKey",
                          "uninstall_key": "UninstallKey"}.items():
            self.assertEqual(self.preview[name], "HKCU\\" + constants[key], name)
        self.assertEqual(self.preview["registered_application"],
                         f"HKCU\\{constants['Registered']} : {constants['Name']}")
        self.assertTrue(self.preview["ownership_marker"].startswith(constants["Marker"] + " = "))

    def test_composed_values_follow_their_template(self):
        for row in self.table["rows"]:
            if "template" in row:
                for channel in ("preview", "beta"):
                    self.assertEqual(row[channel], channels.expand(row["template"], channels.values(self.table, channel)),
                                     f"{row['id']} {channel}")

    def test_inherited_values_are_the_engine_development_ones(self):
        for row in self.table["rows"]:
            if row.get("inherited"):
                self.assertEqual(row["preview"], row["brave_development"], row["id"])

    def test_every_place_that_names_the_channel_is_listed(self):
        found = set()
        for path in WINDOWS.rglob("*"):
            relative = path.relative_to(WINDOWS)
            if (path.suffix in CODE and not UNSHIPPED & set(relative.parts) and not path.name.startswith("test")
                    and path.name != "identity_channels.py"
                    and CHANNEL.search(path.read_text(encoding="utf-8"))):
                found.add("windows/" + relative.as_posix())
        self.assertEqual(sorted(found), self.table["places"],
                         "Add the new use of the channel name to places, and to a row if it is a new identifier")

    def test_beta_is_separate_from_every_other_channel(self):
        for row in self.table["rows"]:
            if row["separate"]:
                with self.subTest(row["id"]):
                    self.assertIsNotNone(row["beta"])
                    others = {row[name].lower() for name in channels.CHANNELS if name != "beta" and row[name]}
                    self.assertNotIn(row["beta"].lower(), others)
                    self.assertNotRegex(row["beta"].lower(), "brave|development")
        guids = {value for name, value in self.beta.items() if value and GUID.fullmatch(value)
                 and name != "active_setup_guid"}
        self.assertEqual(len(guids), 4)

    def test_beta_folders_do_not_contain_each_other(self):
        for name in ("user_data_dir", "install_root", "engine_registry_key"):
            ours = self.beta[name].lower() + "\\"
            for channel in ("preview", "brave", "brave_development"):
                if self.rows[name][channel]:
                    other = self.rows[name][channel].lower() + "\\"
                    self.assertFalse(ours.startswith(other) or other.startswith(ours), f"{name} {channel}")

    def test_beta_values_fit_windows_and_engine_limits(self):
        self.assertRegex(self.beta["html_prog_id"], r"\A[A-Za-z][A-Za-z0-9]{0,38}\Z")
        for name in ("engine_html_prog_id", "engine_pdf_prog_id"):
            self.assertRegex(self.beta[name], r"\A[A-Za-z][A-Za-z0-9]{0,10}\Z")
        self.assertRegex(self.beta["base_app_id"], r"\A[A-Za-z0-9][A-Za-z0-9.]*\Z")
        # A web app ProgID adds a period and up to ten digits.
        self.assertLessEqual(len(self.beta["base_app_id"]) + 11, 39)
        for name in ("app_user_model_id", "setup_app_user_model_id"):
            self.assertRegex(self.beta[name], r"\A[A-Za-z0-9.]{1,64}\Z")
        for name in ("toast_activator_clsid", "elevator_clsid", "elevator_iid", "engine_app_guid", "active_setup_guid"):
            self.assertRegex(self.beta[name], rf"\A{GUID.pattern}\Z")
        parts = self.beta["sandbox_sid_prefix"].split("-")
        self.assertEqual((parts[:4], len(parts), parts[-1]), (["S", "1", "15", "2"], 11, ""))
        self.assertTrue(all(0 < int(part) < 1 << 32 for part in parts[4:-1]))

    def test_import_never_activates_or_takes_over(self):
        items = {item["id"]: item for item in self.table["preview_import"]}
        self.assertEqual(len(items), len(self.table["preview_import"]))
        self.assertEqual({name for name, item in items.items() if item["choice"] == "offer"},
                         {"bookmarks", "appearance", "blocking_rules", "history"})
        for name, item in items.items():
            self.assertIn(item["choice"], channels.CHOICES)
            self.assertFalse(item["preselected"] and item["choice"] != "offer", name)

    def test_document_shows_this_table(self):
        text = channels.DOCUMENT.read_text(encoding="utf-8")
        self.assertEqual(channels.document(self.table, text), text,
                         "Run python windows/identity_channels.py --write")

    @unittest.skipUnless(ENGINE, "Set WAYFINCH_ENGINE_SRC to check the engine values")
    def test_engine_values(self):
        src = Path(ENGINE)
        for row in self.table["rows"]:
            for source in row.get("engine", ()):
                with self.subTest(row["id"], file=source["file"]):
                    self.assertIn(source["text"], (src / source["file"]).read_text(encoding="utf-8"))
        # No Brave channel uses a value proposed for the beta.
        modes = (src / "brave/chromium_src/chrome/install_static/chromium_install_modes.h").read_text(encoding="utf-8")
        for name, value in self.beta.items():
            if self.rows[name]["group"] == "engine" and value and self.rows[name]["separate"]:
                self.assertNotIn(value, modes, name)
        numbers = {tuple(int(part, 16) for part in found) for found in
                   re.findall(r"_(?:clsid|iid) = \{0x([0-9a-f]+),\s*0x([0-9a-f]+),\s*0x([0-9a-f]+),", modes)}
        for name in ("toast_activator_clsid", "elevator_clsid", "elevator_iid"):
            for channel in ("preview", "brave"):
                self.assertIn(guid_source(self.rows[name][channel]), numbers, f"{name} {channel}")
            self.assertNotIn(guid_source(self.beta[name]), numbers, name)


if __name__ == "__main__":
    unittest.main()
