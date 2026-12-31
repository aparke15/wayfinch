# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the hooks that leave the default browser to Windows."""

from pathlib import Path
import re
import tempfile
import unittest

import default_browser_identity as default

SETUP = Path(__file__).resolve().parent / "setup"


def sample(name):
    """Reduced upstream text with every anchor and reviewed count."""
    hooks = [old for old, _ in default.INSERTIONS.get(name, []) + default.REPLACEMENTS.get(name, [])]
    text = "".join(old + "// next\n" for old in hooks)
    for needed, count in default.UPSTREAM[name]:
        missing = count - text.count(needed)
        assert missing >= 0, needed
        text += (needed if needed.endswith("\n") else needed + "\n") * missing
    return text


SOURCES = {name: sample(name) for name in default.FILES}


def compiled(text, development):
    """Resolve only this module's guards, as the preprocessor would."""
    lines, state = [], None
    for line in text.splitlines(keepends=True):
        if line == default.GUARD:
            state = True
        elif state is not None and line == "#else\n":
            state = False
        elif state is not None and line == "#endif\n":
            state = None
        elif line not in (default.BEGIN, default.END) and state in (None, development):
            lines.append(line)
    return "".join(lines)


def hooked(name, development=True):
    return compiled(default.integrate(name, SOURCES[name]), development)


class DefaultBrowserTests(unittest.TestCase):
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
        result = default.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = default.changes(self.src)
        self.assertEqual(set(result), {self.src / name for name in SOURCES})
        for name, text in SOURCES.items():
            self.assertEqual((self.src / name).read_text(encoding="utf-8"), text)
        self.assertEqual(self.apply(), result)
        self.assertEqual(default.changes(self.src), {})

    def test_official_builds_compile_the_upstream_text(self):
        for name, text in SOURCES.items():
            self.assertEqual(hooked(name, False), text)

    def test_identity_matches_windows_setup(self):
        shell = (SETUP / "WindowsShell.cs").read_text(encoding="utf-8")
        contracts = (SETUP / "Contracts.cs").read_text(encoding="utf-8")

        def constant(source, name):
            return re.search(rf'const string {name} = @?"([^"]*)";', source)[1]

        self.assertEqual(constant(contracts, "DisplayName"), default.DISPLAY_NAME)
        self.assertEqual(constant(contracts, "Product"), default.APP_ID)
        self.assertEqual(constant(shell, "ProgId"), default.PROG_ID)
        self.assertEqual(constant(shell, "Clients") + "\\" + default.DISPLAY_NAME + "\\Capabilities",
                         default.CAPABILITIES)
        self.assertEqual(constant(shell, "Classes") + default.PROG_ID + "\\shell\\open\\command",
                         default.COMMAND)
        for line in ("internal const string AppId = InstallLayout.Product;",
                     "private const string Name = InstallLayout.DisplayName;",
                     'internal const string ClientKey = Clients + @"\\" + Name;',
                     "internal const string ClassKey = Classes + ProgId;",
                     'new Entry(Registered, Name, ShellValue.Text(ClientKey + @"\\Capabilities"))',
                     '.Add(@"shell\\open\\command", "", OpenCommand(layout))',
                     "return ShellValue.Text(Quote(layout.BrowserExe) + "):
            self.assertIn(line, shell)
        self.assertEqual(constant(shell, "Registered"), "Software\\RegisteredApplications")
        self.assertLessEqual(len(default.PROG_ID), 39)

    def test_registration_check_only_reads(self):
        code = default.REGISTRATION
        self.assertEqual(code.count("KEY_QUERY_VALUE"), 2)
        self.assertEqual(code.count("HKEY_CURRENT_USER"), 2)
        self.assertIn('L"Software\\\\Classes\\\\WayfinchDevelopmentHTML\\\\shell\\\\open\\\\command"', code)
        self.assertNotRegex(code, "Write|Create|Delete|KEY_SET|KEY_ALL|HKEY_LOCAL")

    def test_writers_return_before_the_upstream_code(self):
        text = hooked(default.SHELL_UTIL)
        for start, result in [("RegisterChromeBrowserImpl(const", "IsWayfinchRegistered(chrome_exe)"),
                              ("RegisterChromeAsDefaultXPStyle(int", "true"),
                              ("ShellUtil::RegisterChromeForProtocols(\n", "false"),
                              ("GetApplicationName(const", 'L"Wayfinch Development"'),
                              ("ShellUtil::GetBrowserModelId(bool", 'L"Wayfinch.Development"')]:
            body = text.split(start, 1)[1].split(" {\n", 1)[1]
            self.assertTrue(body.startswith(default.owned(result)), start)
        self.assertIn("      success = false;\n\n    if (kWayfinchSetupOwnsRegistration) {\n"
                      "      continue;\n", text)

    def test_default_state_uses_only_this_registration(self):
        text = hooked(default.SHELL_UTIL)
        self.assertIn('IsWayfinchRegistered(chrome_exe) ? L"WayfinchDevelopmentHTML" : L"";', text)
        for upstream in ("GetBrowserProgIdPrefix", "GetPDFProgIdPrefix", "UpdateDefaultBrowserBeacon"):
            self.assertNotIn(upstream, text)

    def test_no_direct_change_or_startup_prompt(self):
        self.assertNotIn("SetDefaultProtocolHandlerFor", hooked(default.BRAVE_WORKER))
        self.assertIn("DefaultBrowserWorker::SetAsDefaultImpl(", hooked(default.BRAVE_WORKER))
        body = hooked(default.PROMPT).split("done_callback) {\n", 1)[1]
        self.assertTrue(body.startswith("  if (kWayfinchSkipsDefaultPrompt) {\n    return;\n"))

    def test_only_a_registered_browser_may_ask_windows(self):
        text = hooked(default.SHELL)
        steps = ["#include \"base/path_service.h\"", "kDefaultSchemeHandler ||", "!ShellUtil::RegisterChromeBrowser(",
                 "return SET_DEFAULT_NOT_ALLOWED;", "GetPlatformSpecificDefaultWebClientSetPermission(method)"]
        positions = [text.index(step) for step in steps]
        self.assertEqual(positions, sorted(positions))

    def test_outdated_blocks_are_refreshed(self):
        expected = self.apply()
        for path, text in expected.items():
            old = text.replace(default.PROG_ID, "OldHTML").replace("kWayfinch", "kOldWayfinch")
            old = old.replace("base/path_service.h", "old.h").replace("// Only the user", "// Nobody")
            self.assertNotEqual(old, text)
            self.write(path.relative_to(self.src), old)
        self.assertEqual(self.apply(), expected)

    def test_changed_or_ambiguous_upstream_text_is_rejected(self):
        for name, source in SOURCES.items():
            hooks = default.INSERTIONS.get(name, []) + default.REPLACEMENTS.get(name, [])
            for text in [old for old, _ in hooks] + [text for text, _ in default.UPSTREAM[name]]:
                for bad in {source.replace(text, ""), source + text} - {source}:
                    with self.subTest(name=name, text=text), self.assertRaises(ValueError):
                        default.integrate(name, bad)

    def test_damaged_blocks_and_unknown_hooks_are_rejected(self):
        for name, source in SOURCES.items():
            text = default.integrate(name, source)
            damaged = [text.replace(default.END, "", 1), text.replace(default.BEGIN, "", 1),
                       text.replace(default.GUARD, "#if 1\n", 1), text + "// wayfinch\n",
                       text.replace("#endif\n" + default.END, default.END, 1),
                       text + default.BEGIN]
            for old, _ in default.REPLACEMENTS.get(name, []):
                damaged.append(text.replace("#else\n" + old, "#else\n"))
            for bad in damaged:
                with self.subTest(name=name), self.assertRaises(ValueError):
                    default.integrate(name, bad)

    def test_no_other_module_hooks_these_files(self):
        folder = Path(__file__).resolve().parent
        for module in folder.glob("*.py"):
            if "default_browser_identity" in module.name:
                continue
            text = module.read_text(encoding="utf-8")
            for name in default.FILES:
                self.assertNotIn(name, text, module.name)
                self.assertNotIn('"' + name.removeprefix("brave/") + '"', text, module.name)


if __name__ == "__main__":
    unittest.main()
