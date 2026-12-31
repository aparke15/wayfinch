# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the development browser's default profile directory hooks."""

from pathlib import Path
import tempfile
import unittest

import identity
import profile_paths as paths
import shell_identity
import version_identity

POLICY = ('  if (!include_suffix && path->starts_with(L"SOFTWARE\\\\Policies\\\\")) {\n'
          '    path->append(L"Brave");\n'
          "  }\n"
          "  return *path;\n"
          "}\n")
FILES = {
    paths.EARLY: paths.UPSTREAM[paths.EARLY][0][0] + "\n" + paths.EARLY_ANCHOR + POLICY,
    paths.COMMON: "\n".join(old for old, _ in paths.HOOKS[paths.COMMON]),
    paths.UPSTREAM_EARLY: "\n".join(text for text, _ in paths.UPSTREAM[paths.UPSTREAM_EARLY][1:]),
}


def preprocess(text, official):
    """Resolve this module's guards the way the compiler would."""
    lines, keep, inside = [], True, False
    for line in text.splitlines(keepends=True):
        if line == paths.GUARD:
            inside, keep = True, not official
        elif inside and line == "#else\n":
            keep = not keep
        elif inside and line == "#endif\n":
            inside, keep = False, True
        elif keep and line not in (paths.BEGIN, paths.END):
            lines.append(line)
    return "".join(lines)


class ProfilePathTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        for name, text in FILES.items():
            self.write(name, text)

    def write(self, name, text):
        path = self.src / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def apply(self):
        result = paths.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = paths.changes(self.src)
        self.assertEqual(set(result), {self.src / paths.EARLY, self.src / paths.COMMON})
        for name, text in FILES.items():
            self.assertEqual((self.src / name).read_text(encoding="utf-8"), text)
        self.assertEqual(self.apply(), result)
        self.assertEqual(paths.changes(self.src), {})

    def test_a_partly_applied_tree_is_completed(self):
        result = paths.changes(self.src)
        self.write(paths.EARLY, result[self.src / paths.EARLY])
        self.assertEqual(paths.changes(self.src),
                         {self.src / paths.COMMON: result[self.src / paths.COMMON]})

    def test_official_builds_compile_the_upstream_text(self):
        result = self.apply()
        for name in (paths.EARLY, paths.COMMON):
            self.assertEqual(preprocess(result[self.src / name], official=True), FILES[name])

    def test_development_builds_use_one_directory_everywhere(self):
        result = self.apply()
        early = preprocess(result[self.src / paths.EARLY], official=False)
        common = preprocess(result[self.src / paths.COMMON], official=False)
        self.assertEqual(paths.SUBDIRECTORY, 'L"Wayfinch\\\\Development"')
        self.assertEqual(early.count(paths.SUBDIRECTORY), 1)
        self.assertEqual(common, FILES[paths.COMMON].replace(
            "install_static::GetChromeInstallSubDirectory()", paths.SUBDIRECTORY))
        self.assertEqual(common.count(paths.SUBDIRECTORY), 2)

    def test_policy_lookup_keeps_the_upstream_code(self):
        early = preprocess(self.apply()[self.src / paths.EARLY], official=False)
        branch = early.index("  if (include_suffix) {\n")
        self.assertLess(branch, early.index(paths.APPEND))
        self.assertTrue(early.endswith("  }\n" + paths.APPEND + POLICY))

    def test_changed_upstream_text_is_rejected(self):
        cases = [
            (paths.EARLY, "#undef AppendChromeInstallSubDirectory\n", ""),
            (paths.EARLY, paths.APPEND, ""),
            (paths.EARLY, paths.EARLY_ANCHOR, paths.EARLY_ANCHOR * 2),
            (paths.COMMON, "DIR_ROAMING_APP_DATA", "DIR_LOCAL_APP_DATA"),
            (paths.COMMON, "chrome::kUserDataDirname", 'L"Other"'),
            (paths.COMMON, "bool GetDefaultUserDataDirectory",
             "// install_static::GetChromeInstallSubDirectory()\nbool GetDefaultUserDataDirectory"),
            (paths.UPSTREAM_EARLY, "false /* !include_suffix */", "true"),
            (paths.UPSTREAM_EARLY, 'L"User Data"', 'L"Other"'),
            (paths.UPSTREAM_EARLY, "  std::wstring policies_path",
             "  AppendChromeInstallSubDirectory(mode, true, &other);\n  std::wstring policies_path"),
        ]
        for name, old, new in cases:
            with self.subTest(name=name, old=old):
                self.assertIn(old, FILES[name])
                self.write(name, FILES[name].replace(old, new))
                with self.assertRaises(ValueError):
                    paths.changes(self.src)
                self.write(name, FILES[name])

    def test_edited_or_foreign_hooks_are_rejected(self):
        hooked = {name: text for name, text in
                  ((p.relative_to(self.src).as_posix(), t) for p, t in self.apply().items())}
        for name, text in hooked.items():
            for old, new in [(paths.BEGIN, ""), (paths.END, ""),
                             ("!defined(OFFICIAL_BUILD)", "1"),
                             ("Development", "Other"),
                             (paths.BEGIN, paths.BEGIN * 2)]:
                with self.subTest(name=name, old=old, new=new):
                    self.write(name, text.replace(old, new, 1))
                    with self.assertRaises(ValueError):
                        paths.changes(self.src)
                    self.write(name, text)
        self.write(paths.UPSTREAM_EARLY, FILES[paths.UPSTREAM_EARLY] + "// Wayfinch\n")
        with self.assertRaises(ValueError):
            paths.changes(self.src)

    def test_no_file_is_shared_with_the_other_hooks(self):
        theirs = {identity.MENU, *identity.ICON_SCRIPTS,
                  *(identity.OVERRIDES + name for name in identity.UPSTREAM),
                  version_identity.BUILD, version_identity.TEMPLATE,
                  *shell_identity.HOOKS}
        self.assertTrue(theirs.isdisjoint(paths.HOOKS))


if __name__ == "__main__":
    unittest.main()
