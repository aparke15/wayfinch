# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the development taskbar identity hooks."""

from pathlib import Path
import tempfile
import unittest

import shell_identity as shell

# Reduced upstream text around each hook, in source order.
SOURCES = {
    shell.NAMES: "".join(anchor for anchor, _ in shell.UPSTREAM[shell.NAMES]),
    shell.RELAUNCH: shell.RELAUNCH_NAME + "#undef kChromeExe\n",
    shell.SHELL: (
        "  } else {\n" + shell.HOOKS[shell.SHELL][0][0] + "  }\n"
        "  return GetAppUserModelIdImpl(prefix, app_name, profile_path);\n}\n"
        "  return GetAppUserModelIdImpl(install_static::GetBaseAppId(), app_name,\n"
        "                               profile_path);\n}\n"
        + shell.HOOKS[shell.SHELL][1][0] + "}\n"),
    shell.WINDOW: (
        shell.INCLUDE + shell.REQUIRES_SHORTCUT +
        "      profile_manager->GetProfileAttributesStorage()\n"
        "          .GetProfileAttributesWithPath(profile->GetPath())) {\n"
        "    base::CommandLine command_line(base::CommandLine::NO_PROGRAM);\n"
        + shell.PROPERTIES +
        "    command_line_string = command_line.GetCommandLineString();\n  }\n"
        "  ui::win::SetAppDetailsForWindow(app_id, icon_path, 0, command_line_string,\n"
        "                                  pinned_name, hwnd_);\n"),
}


def compiled(text, development):
    """Resolve only this module's guards, as the preprocessor would."""
    lines, state = [], None
    for line in text.splitlines(keepends=True):
        if line == shell.GUARD:
            state = True
        elif state is not None and line == "#else\n":
            state = False
        elif state is not None and line == "#endif\n":
            state = None
        elif line not in (shell.BEGIN, shell.END) and state in (None, development):
            lines.append(line)
    return "".join(lines)


class ShellIdentityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        for name, text in SOURCES.items():
            self.write(name, text)

    def write(self, name, text):
        path = self.src / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def apply(self):
        result = shell.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = shell.changes(self.src)
        self.assertEqual(set(result), {self.src / name for name in SOURCES})
        for name, text in SOURCES.items():
            self.assertEqual((self.src / name).read_text(encoding="utf-8"), text)
        self.assertEqual(self.apply(), result)
        self.assertEqual(shell.changes(self.src), {})

    def test_official_builds_compile_the_upstream_text(self):
        for name, text in SOURCES.items():
            self.assertEqual(compiled(shell.integrate(name, text), False), text)

    def test_windows_and_pins_share_one_id_and_apps_keep_theirs(self):
        text = compiled(shell.integrate(shell.SHELL, SOURCES[shell.SHELL]), True)
        self.assertEqual(text.count('L"Wayfinch.Development"'), 2)
        self.assertNotIn("GetBrowserModelId", text)
        self.assertIn('GetAppUserModelIdImpl(std::wstring(), L"Wayfinch.Development", profile_path)', text)
        self.assertIn("GetAppUserModelIdImpl(install_static::GetBaseAppId(), app_name,", text)

    def test_restart_and_browser_use_the_staged_name(self):
        for name, count in [(shell.RELAUNCH, 1), (shell.NAMES, 4)]:
            text = compiled(shell.integrate(name, SOURCES[name]), True)
            self.assertEqual(text.count('"wayfinch.exe"'), count)
            self.assertNotIn('"brave.exe"', text)

    def test_id_fits_the_component_limit_and_has_no_spaces(self):
        # BuildAppUserModelId allows (64 - 1) // 2 characters beside a profile.
        self.assertLessEqual(len(shell.APP_ID), 31)
        self.assertRegex(shell.APP_ID, r"\A[A-Za-z0-9.]+\Z")

    def test_relaunch_details_are_complete_before_they_are_used(self):
        text = compiled(shell.integrate(shell.WINDOW, SOURCES[shell.WINDOW]), True)
        steps = ["shortcut_manager->GetShortcutProperties(",
                 "base::PathService::CheckedGet(base::FILE_EXE)",
                 "switches::kProfileDirectory",
                 "current.HasSwitch(switches::kUserDataDir)",
                 "profile->GetPath().DirName()",
                 "command_line.CopySwitchesFrom(current, kLaunchSwitches);",
                 'L"Wayfinch Development"',
                 "GetNumberOfProfiles() == 1u",
                 "icon_path = command_line.GetProgram();",
                 "command_line.GetCommandLineString()",
                 "SetAppDetailsForWindow("]
        positions = [text.index(step) for step in steps]
        self.assertEqual(positions, sorted(positions))

    def test_only_reviewed_switches_are_carried_into_a_pin(self):
        new = shell.HOOKS[shell.WINDOW][-1][1]
        names = {word.strip("(){},;") for word in new.replace("switches::", " switches::").split()
                 if word.startswith("switches::")}
        self.assertEqual({name.split(")")[0] for name in names},
                         {"switches::kUserDataDir", "switches::kProfileDirectory", "switches::kNoFirstRun",
                          "switches::kNoDefaultBrowserCheck"})

    def test_outdated_blocks_are_refreshed(self):
        expected = self.apply()
        for path, text in expected.items():
            self.write(path.relative_to(self.src),
                       text.replace(shell.APP_ID, "Old.Id").replace(shell.DISPLAY_NAME, "Old"))
        self.assertTrue(shell.changes(self.src))
        self.apply()
        for path, text in expected.items():
            self.assertEqual(path.read_text(encoding="utf-8"), text)

    def test_changed_or_ambiguous_upstream_text_is_rejected(self):
        for name, source in SOURCES.items():
            anchors = [old for old, _ in shell.HOOKS[name]]
            for text in anchors + [text for text, _ in shell.UPSTREAM[name]]:
                for bad in (source.replace(text, ""), source + text):
                    with self.subTest(name=name, text=text), self.assertRaises(ValueError):
                        shell.integrate(name, bad)

    def test_damaged_blocks_and_unknown_hooks_are_rejected(self):
        for name, source in SOURCES.items():
            hooked = shell.integrate(name, source)
            old = shell.HOOKS[name][0][0]
            for bad in (hooked.replace(shell.END, "", 1), hooked.replace(shell.BEGIN, "", 1),
                        hooked.replace("#else\n" + old, "#else\n"),
                        hooked.replace(shell.GUARD, "#if 1\n", 1),
                        source + "// wayfinch\n"):
                with self.subTest(name=name), self.assertRaises(ValueError):
                    shell.integrate(name, bad)


if __name__ == "__main__":
    unittest.main()
