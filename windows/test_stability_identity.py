# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the development browser's clean exit backup hook."""

from pathlib import Path
import tempfile
import unittest

import default_browser_identity
import identity
import prepare
import product_strings
import profile_paths
import shell_identity
import stability_identity as stability
import version_identity

CALL = ("    metrics_state_manager_ = metrics::MetricsStateManager::Create(\n"
        "        local_state_, enabled_state_provider_.get(), GetRegistryBackupKey(),\n"
        "        user_data_dir, startup_visibility);\n")
FUNCTION = r'''std::wstring GetRegistryBackupKey() {
#if BUILDFLAG(IS_WIN)
  return install_static::GetRegistryPath().append(L"\\StabilityMetrics");
#else
  return std::wstring();
#endif
}
'''
SOURCE = "namespace {\n\n" + FUNCTION + "\n}  // namespace\n\n" + CALL


def preprocess(text, windows, official):
    """Resolve the function's guards the way the compiler would."""
    values = {"#if BUILDFLAG(IS_WIN)\n": windows,
              stability.GUARD: windows and not official}
    lines, stack = [], []
    for line in text.splitlines(keepends=True):
        if line.startswith("#if"):
            stack.append(values[line])
        elif line == "#else\n":
            stack[-1] = not stack[-1]
        elif line == "#endif\n":
            stack.pop()
        elif all(stack) and line not in (stability.BEGIN, stability.END):
            lines.append(line)
    assert not stack
    return "".join(lines)


class StabilityIdentityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        self.path = self.src / stability.CLIENT
        self.path.parent.mkdir(parents=True)
        self.write(SOURCE)

    def write(self, text):
        self.path.write_text(text, encoding="utf-8", newline="\n")

    def hooked(self):
        return stability.changes(self.src)[self.path]

    def assert_rejected(self, text):
        self.write(text)
        with self.assertRaises(ValueError):
            stability.changes(self.src)
        self.assertEqual(self.path.read_text(encoding="utf-8"), text)

    def test_preflight_is_pure_and_repeatable(self):
        result = stability.changes(self.src)
        self.assertEqual(set(result), {self.path})
        self.assertEqual(self.path.read_text(encoding="utf-8"), SOURCE)
        self.write(result[self.path])
        self.assertEqual(stability.changes(self.src), {})

    def test_removing_the_hook_restores_upstream(self):
        self.assertEqual(self.hooked().replace(stability.HOOK, stability.RETURN), SOURCE)

    def test_only_windows_development_builds_change(self):
        hooked = self.hooked()
        for windows, official in [(True, True), (False, True), (False, False)]:
            with self.subTest(windows=windows, official=official):
                self.assertEqual(preprocess(hooked, windows, official),
                                 preprocess(SOURCE, windows, official))
        self.assertEqual(
            preprocess(hooked, windows=True, official=False),
            preprocess(SOURCE, windows=True, official=False).replace(
                r'install_static::GetRegistryPath().append(L"\\StabilityMetrics")',
                r'L"Software\\Wayfinch\\Development\\StabilityMetrics"'))

    def test_changed_upstream_text_is_rejected(self):
        for old, new in [
            (FUNCTION, ""),
            (FUNCTION, FUNCTION * 2),
            (r'L"\\StabilityMetrics"', r'L"\\Other"'),
            ("GetRegistryPath()", "GetClientStateKeyPath()"),
            ("BUILDFLAG(IS_WIN)", "BUILDFLAG(IS_MAC)"),
            ("  return std::wstring();\n", ""),
            ("#endif\n}\n", "}\n"),
            (CALL, ""),
            (CALL, CALL * 2),
            (CALL, CALL + "  Use(GetRegistryBackupKey());\n"),
            (CALL, CALL + "  Use(install_static::GetRegistryPath());\n"),
            ("GetRegistryBackupKey(),", "std::wstring(),"),
        ]:
            with self.subTest(old=old, new=new):
                self.assertIn(old, SOURCE)
                self.assert_rejected(SOURCE.replace(old, new))
        self.assert_rejected("")

    def test_edited_or_partly_applied_hooks_are_rejected(self):
        hooked = self.hooked()
        cases = [(line, "") for line in stability.HOOK.splitlines(keepends=True)]
        cases += [
            (stability.BEGIN, stability.BEGIN * 2),
            (stability.HOOK, stability.HOOK * 2),
            (stability.HOOK, stability.HOOK + stability.RETURN),
            (stability.key_function(stability.HOOK),
             stability.key_function(stability.HOOK) * 2),
            (stability.key_function(stability.HOOK),
             stability.key_function(stability.HOOK) + FUNCTION),
            ("!defined(OFFICIAL_BUILD)", "1"),
            ("Development", "Other"),
        ]
        for old, new in cases:
            with self.subTest(old=old, new=new):
                self.assertIn(old, hooked)
                self.assert_rejected(hooked.replace(old, new, 1))
        self.assert_rejected(SOURCE + "// Wayfinch\n")
        self.assert_rejected(SOURCE + stability.HOOK)

    def test_missing_source_is_rejected(self):
        self.path.unlink()
        with self.assertRaises(FileNotFoundError):
            stability.changes(self.src)

    def test_no_file_is_shared_with_the_other_hooks(self):
        theirs = {*prepare.CHROMIUM_FILES, *prepare.WINDOW_DEPS,
                  *("brave/" + name for name in prepare.HOOKS),
                  identity.MENU, *identity.ICON_SCRIPTS,
                  *(identity.OVERRIDES + name for name in identity.UPSTREAM),
                  version_identity.BUILD, version_identity.TEMPLATE,
                  *profile_paths.HOOKS, *shell_identity.HOOKS}
        self.assertTrue(theirs.isdisjoint(stability.HOOKS))
        # These two modules name their files in different ways.
        for module in (default_browser_identity, product_strings):
            self.assertNotIn(Path(stability.CLIENT).name,
                             Path(module.__file__).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
