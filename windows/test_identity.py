# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the app menu, menu button and window title hooks."""

from pathlib import Path
import re
import tempfile
import unittest

import identity

VIEW = identity.OVERRIDES + identity.BROWSER_VIEW
TITLE = identity.OVERRIDES + identity.WINDOW_TITLE
BUTTON = identity.OVERRIDES + identity.MENU_BUTTON
VIEW_TEXT = ("}  // namespace sidebar\n\n"
             f"#include <{identity.BROWSER_VIEW}>\n")


class IdentityTests(unittest.TestCase):
    def test_development_icon_only_and_repeated_application(self):
        for name, source in identity.ICON_SCRIPTS.items():
            self.write(name, f'IDR_MAINFRAME ICON "{source}"\nIDR_OTHER ICON "other.ico"\n')
        changes = identity.icon_changes(self.src)
        self.assertEqual(len(changes), 2)
        for path, text in changes.items():
            self.assertEqual(text, 'IDR_MAINFRAME ICON "wayfinch/wayfinch.ico"\nIDR_OTHER ICON "other.ico"\n')
            path.write_text(text, encoding="utf-8")
        self.assertEqual(identity.icon_changes(self.src), {})
        for replacement in ["", text + text]:
            path.write_text(replacement, encoding="utf-8")
            with self.assertRaises(ValueError):
                identity.icon_changes(self.src)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        self.files = {
            identity.COMMANDS: "#define IDC_BRAVE_COMMANDS_LAST 57000\n",
            VIEW: VIEW_TEXT,
            **{name: "\n".join(anchors) for name, anchors in identity.UPSTREAM.items()},
        }
        self.files[identity.MENU] += "\n" + "\n".join(a for a, _ in identity.MENU_HOOKS)
        for name, text in self.files.items():
            self.write(name, text)

    def write(self, name, text):
        path = self.src / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def apply(self):
        result = identity.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = identity.changes(self.src)
        self.assertEqual(set(result), {self.src / n for n in (identity.MENU, VIEW, TITLE, BUTTON)})
        for name in (TITLE, BUTTON):
            self.assertFalse((self.src / name).exists())
        for name, text in self.files.items():
            self.assertEqual((self.src / name).read_text(encoding="utf-8"), text)
        self.assertEqual(self.apply(), result)
        self.assertEqual(identity.changes(self.src), {})

    def test_menu_visibility_and_commands_require_a_user_profile(self):
        current = self.apply()[self.src / identity.MENU]
        guard = "wayfinch::IsUserProfile(browser()->GetProfile())"
        self.assertEqual(current.count(guard), 9)
        self.write(identity.MENU, current.replace(guard, "browser()->GetProfile()->IsRegularProfile()"))
        self.assertEqual(identity.changes(self.src)[self.src / identity.MENU], current)

    def menu_block(self, anchor):
        """Return the generated block that directly follows an upstream anchor."""
        text = identity.changes(self.src)[self.src / identity.MENU]
        found = identity.BLOCK.match(text, text.index(anchor) + len(anchor))
        self.assertIsNotNone(found)
        return found.group()

    def help_block(self):
        return self.menu_block(next(a for a, _ in identity.MENU_HOOKS
                                    if "BraveHelpMenuModel>(this)" in a))

    def test_about_is_first_in_help_for_user_profiles_only(self):
        text = self.help_block()
        guard = "  if (wayfinch::IsUserProfile(browser()->GetProfile())) {\n"
        self.assertTrue(text.startswith(identity.BEGIN + "#if defined(_WIN32)\n" + guard))
        self.assertIn("GetIndexOfCommandId(kHelpMenuPlaceholder)", text)
        about = text.index('help->InsertItemAt(0, kWayfinchAboutCommandId, u"About Wayfinch");')
        self.assertLess(text.index("help->RemoveItemAt("), about)
        self.assertIn("kWayfinchFeaturesCommandId", text)
        self.assertIn("kWayfinchStopRecallCommandId", text)

    def test_help_keeps_attributed_engine_info_and_drops_only_brave_support_rows(self):
        text = self.help_block()
        self.assertIn("help->GetIndexOfCommandId(IDC_ABOUT)) {\n"
                      '        help->SetLabel(*about, u"Brave engine info");\n', text)
        self.assertIn("{IDC_HELP_PAGE_VIA_MENU, IDC_SHOW_BRAVE_WEBCOMPAT_REPORTER}) {\n"
                      "        if (const auto row = help->GetIndexOfCommandId(command)) {\n"
                      "          help->RemoveItemAt(*row);\n", text)
        # Nothing else is removed, from this menu or the main one.
        current = identity.changes(self.src)[self.src / identity.MENU]
        self.assertEqual(current.count("RemoveItemAt("), 1)
        self.assertNotIn("http", current)

    def test_advanced_settings_follows_settings_and_uses_the_upstream_command(self):
        text = self.help_block()
        advanced = text.index("InsertItemAt(*index + 1, kWayfinchAdvancedCommandId,\n"
                              '                   u"Advanced browser settings");')
        # The offset is only right before the other rows move Settings down.
        self.assertLess(advanced, text.index("InsertItemAt(*index, kWayfinchFeaturesCommandId"))
        self.assertLess(advanced, text.index("InsertItemAt(*index, kWayfinchStopRecallCommandId"))
        guard = "wayfinch::IsUserProfile(browser()->GetProfile())"
        execute = self.menu_block("void BraveAppMenuModel::ExecuteCommand(int id, int event_flags) {\n")
        self.assertIn("  if (id == kWayfinchAdvancedCommandId) {\n"
                      f"    if ({guard}) {{\n"
                      "      // The upstream Settings command opens chrome://settings/.\n"
                      "      AppMenuModel::ExecuteCommand(IDC_OPTIONS, event_flags);\n"
                      "    }\n    return;\n  }\n", execute)
        enabled = self.menu_block("bool BraveAppMenuModel::IsCommandIdEnabled(int id) const {\n")
        self.assertIn(f"    return {guard} &&\n"
                      "           AppMenuModel::IsCommandIdEnabled(IDC_OPTIONS);\n", enabled)

    def test_quick_setup_opens_the_welcome_route_for_user_profiles_only(self):
        # Each row is inserted at the index of Settings, so later ones go above.
        text = self.help_block()
        rows = [text.index(f"InsertItemAt(*index, {name}") for name in
                ("kWayfinchFeaturesCommandId", "kWayfinchSetupCommandId",
                 "kWayfinchStopRecallCommandId")]
        self.assertEqual(rows, sorted(rows))
        self.assertIn('kWayfinchSetupCommandId, u"Quick setup");', text)
        guard = "wayfinch::IsUserProfile(browser()->GetProfile())"
        execute = self.menu_block("void BraveAppMenuModel::ExecuteCommand(int id, int event_flags) {\n")
        setup = execute[execute.index("if (id == kWayfinchSetupCommandId)"):
                        execute.index("if (id == kWayfinchStopRecallCommandId)")]
        steps = [guard, 'ShowSingletonTab(browser(), GURL("chrome://welcome/"));', "return;"]
        positions = [setup.index(step) for step in steps]
        self.assertEqual(positions, sorted(positions))
        enabled = self.menu_block("bool BraveAppMenuModel::IsCommandIdEnabled(int id) const {\n")
        self.assertIn("      id == kWayfinchSetupCommandId) {\n"
                      f"    return {guard};\n", enabled)

    def test_about_reuses_settings_and_navigates_to_its_section(self):
        text = self.menu_block("void BraveAppMenuModel::ExecuteCommand(int id, int event_flags) {\n")
        about = text[text.index("if (id == kWayfinchAboutCommandId)"):
                     text.index("if (id == kWayfinchStopRecallCommandId)")]
        steps = ["wayfinch::IsUserProfile(browser()->GetProfile())",
                 "GetSingletonTabNavigateParams(",
                 'GURL("chrome://wayfinch-settings/#about")',
                 "params.user_gesture = true;",
                 "params.path_behavior = NavigateParams::IGNORE_AND_NAVIGATE;",
                 "Navigate(&params);",
                 "return;"]
        positions = [about.index(step) for step in steps]
        self.assertEqual(positions, sorted(positions))
        for kept in ("id == IDC_OPTIONS", "wayfinch::StopRecording(", "wayfinch::kFeaturesURL"):
            self.assertIn(kept, text)
        self.assertNotIn("IDC_ABOUT", text)

    def test_sidebar_row_is_skipped_only_when_alone_and_in_user_profiles(self):
        text = self.menu_block("  if (sidebar::CanUseSidebar(browser())) {\n")
        self.assertIn("    if (!need_separator && wayfinch::IsUserProfile(browser()->GetProfile())) {\n"
                      "      return;\n    }\n", text)
        self.assertEqual(text.count("return;"), 1)
        current = identity.changes(self.src)[self.src / identity.MENU]
        self.assertNotIn("IDC_SIDEBAR", current)
        self.assertNotIn("UpdateCommandEnabled", current)

    def test_command_ids_are_distinct_and_in_the_asserted_order(self):
        self.assertLess(identity.SETUP_ID, identity.ADVANCED_ID)
        self.assertLess(identity.ADVANCED_ID, identity.ABOUT_ID)
        self.assertLess(identity.ABOUT_ID, identity.STOP_ID)
        self.assertLess(identity.STOP_ID, identity.COMMAND_ID)

    def test_blocks_are_windows_only_and_leave_brave_text_intact(self):
        result = self.apply()
        for name in (identity.MENU, VIEW):
            text = result[self.src / name]
            self.assertEqual(identity.BLOCK.sub("", text), self.files[name])
        for text in result.values():
            for found in identity.BLOCK.findall(text):
                self.assertTrue(found.startswith(identity.BEGIN + "#if defined(_WIN32)\n"))
                self.assertTrue(found.endswith("#endif\n" + identity.END))

    def test_outdated_blocks_and_override_are_refreshed(self):
        expected = self.apply()
        for path, text in expected.items():
            self.write(path.relative_to(self.src), text.replace("Wayfinch", "Oldname"))
        self.assertEqual(identity.changes(self.src), expected)

    def test_rename_surrounds_the_upstream_include(self):
        for path, text in identity.changes(self.src).items():
            if path != self.src / identity.MENU:
                macro = "GetStringUTF16" if path == self.src / BUTTON else "GetStringFUTF16"
                positions = [text.index(part) for part in
                             (f"#define {macro} ", "#include <chrome/", f"#undef {macro}\n")]
                self.assertEqual(positions, sorted(positions))

    def test_menu_button_changes_only_its_plain_name_and_tooltip(self):
        text = identity.changes(self.src)[self.src / BUTTON]
        self.assertEqual(set(re.findall(r"\bIDS_\w+", text)),
                         {"IDS_ACCNAME_APP", "IDS_APPMENU_TOOLTIP"})
        self.assertEqual(text.count('return u"Wayfinch menu";'), 1)
        # Every other string still comes from the browser's resources.
        self.assertIn("  }\n  return GetStringUTF16(message_id);\n", text)

    def test_changed_or_ambiguous_anchors_are_rejected(self):
        anchors = {VIEW: [f"#include <{identity.BROWSER_VIEW}>\n", "}  // namespace sidebar\n\n"],
                   **identity.UPSTREAM,
                   identity.MENU: [*identity.UPSTREAM[identity.MENU],
                                   *(a for a, _ in identity.MENU_HOOKS)]}
        for name, items in anchors.items():
            for anchor in items:
                text = self.files[name]
                for bad in (text.replace(anchor, ""), text + "\n" + anchor):
                    with self.subTest(name=name, anchor=anchor):
                        self.write(name, bad)
                        with self.assertRaises(ValueError):
                            identity.changes(self.src)
                self.write(name, text)

    def test_unknown_override_hook_and_command_are_rejected(self):
        for command in (identity.COMMAND_ID, identity.STOP_ID, identity.ABOUT_ID,
                        identity.ADVANCED_ID, identity.SETUP_ID):
            self.write(identity.COMMANDS, f"#define IDC_NEW {command}\n")
            with self.assertRaises(ValueError):
                identity.changes(self.src)
        self.write(identity.COMMANDS, self.files[identity.COMMANDS])
        for name, text in {
            TITLE: "// Brave's own override\n",
            BUTTON: "// Brave's own override\n",
            identity.MENU: self.files[identity.MENU] + "// wayfinch\n",
            VIEW: VIEW_TEXT + identity.BEGIN,
        }.items():
            with self.subTest(name=name):
                self.write(name, text)
                with self.assertRaises(ValueError):
                    identity.changes(self.src)
                if name in self.files:
                    self.write(name, self.files[name])
                else:
                    (self.src / name).unlink()


if __name__ == "__main__":
    unittest.main()
