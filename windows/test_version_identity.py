# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the development executable's version resource hook."""

from pathlib import Path
import tempfile
import unittest

import identity
import version_identity as version

OTHER = ('  process_version_rc_template("chrome_dll_version") {\n'
         '    sources = [ "app/chrome_dll.ver" ]\n'
         '    output = "$target_gen_dir/chrome_dll_version.rc"\n'
         "  }\n")
BUILD_TEXT = "if (is_win) {\n" + version.ANCHOR + version.CLOSE + "\n" + OTHER + "}\n"
KEPT = ("// Copyright 2011 The Chromium Authors\n"
        " FILEVERSION @MAJOR@,@MINOR@,@BUILD@,@PATCH@\n"
        '            VALUE "CompanyName", "@COMPANY_FULLNAME@"\n'
        '            VALUE "LegalCopyright", "@COPYRIGHT@"\n'
        '            VALUE "ProductVersion", "@MAJOR@.@MINOR@.@BUILD@.@PATCH@"\n'
        '            VALUE "ProductShortName", "@PRODUCT_SHORTNAME@"\n')
NAMES_TEXT = ('            VALUE "FileDescription", "@PRODUCT_FULLNAME@"\n'
              '            VALUE "InternalName", "@INTERNAL_NAME@"\n'
              '            VALUE "OriginalFilename", "@ORIGINAL_FILENAME@"\n'
              '            VALUE "ProductName", "@PRODUCT_FULLNAME@"\n')


class VersionIdentityTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        self.write(version.BUILD, BUILD_TEXT)
        self.write(version.UPSTREAM_TEMPLATE, KEPT + NAMES_TEXT)

    def write(self, name, text):
        path = self.src / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def apply(self):
        result = version.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = version.changes(self.src)
        self.assertEqual(set(result), {self.src / version.BUILD, self.src / version.TEMPLATE})
        self.assertFalse((self.src / version.TEMPLATE).exists())
        self.assertEqual((self.src / version.BUILD).read_text(encoding="utf-8"), BUILD_TEXT)
        self.assertEqual(self.apply(), result)
        self.assertEqual(version.changes(self.src), {})

    def test_only_executable_names_change(self):
        text = self.apply()[self.src / version.TEMPLATE]
        self.assertEqual(text, version.OWNER + KEPT
                         + '            VALUE "FileDescription", "Wayfinch"\n'
                           '            VALUE "InternalName", "wayfinch_exe"\n'
                           '            VALUE "OriginalFilename", "wayfinch.exe"\n'
                           '            VALUE "ProductName", "Wayfinch Development"\n')
        self.assertEqual((self.src / version.UPSTREAM_TEMPLATE).read_text(encoding="utf-8"),
                         KEPT + NAMES_TEXT)

    def test_only_the_development_executable_uses_the_template(self):
        text = self.apply()[self.src / version.BUILD]
        self.assertEqual(text.replace(version.HOOK, ""), BUILD_TEXT)
        self.assertIn(version.ANCHOR + version.HOOK + version.CLOSE, text)
        self.assertIn(OTHER, text)
        for guard in ('brave_channel == "development"', "!is_official_build",
                      "!is_brave_origin_branded"):
            self.assertIn(guard, version.HOOK)

    def test_outdated_hook_and_template_are_refreshed(self):
        expected = self.apply()
        self.write(version.BUILD, expected[self.src / version.BUILD].replace(
            version.TEMPLATE, "wayfinch/old.rc.version"))
        self.write(version.TEMPLATE, version.OWNER + "old\n")
        self.assertEqual(version.changes(self.src), expected)

    def test_upstream_template_updates_are_picked_up(self):
        self.apply()
        self.write(version.UPSTREAM_TEMPLATE, KEPT + "// new upstream line\n" + NAMES_TEXT)
        result = version.changes(self.src)
        self.assertEqual(set(result), {self.src / version.TEMPLATE})
        self.assertIn("// new upstream line\n", result[self.src / version.TEMPLATE])

    def test_changed_upstream_text_is_rejected(self):
        cases = [
            (version.BUILD, BUILD_TEXT.replace("brave_exe.ver", "other.ver")),
            (version.BUILD, BUILD_TEXT + BUILD_TEXT),
            (version.BUILD, BUILD_TEXT.replace(version.CLOSE, "    extra_args = []\n  }\n", 1)),
            (version.UPSTREAM_TEMPLATE, KEPT),
            (version.UPSTREAM_TEMPLATE, KEPT + NAMES_TEXT + NAMES_TEXT),
            (version.UPSTREAM_TEMPLATE,
             KEPT + NAMES_TEXT.replace("@PRODUCT_FULLNAME@", "@OTHER@", 1)),
        ]
        originals = {version.BUILD: BUILD_TEXT, version.UPSTREAM_TEMPLATE: KEPT + NAMES_TEXT}
        for name, text in cases:
            with self.subTest(name=name, text=text):
                self.write(name, text)
                with self.assertRaises(ValueError):
                    version.changes(self.src)
                self.write(name, originals[name])

    def test_damaged_hook_and_unrelated_template_are_rejected(self):
        hooked = self.apply()[self.src / version.BUILD]
        for text in (hooked.replace(version.END, ""), hooked.replace(version.BEGIN, ""),
                     hooked.replace(version.HOOK, version.HOOK * 2),
                     hooked.replace(version.HOOK, version.END + version.BEGIN)):
            with self.subTest(text=text):
                self.write(version.BUILD, text)
                with self.assertRaises(ValueError):
                    version.changes(self.src)
        self.write(version.BUILD, hooked)
        self.write(version.TEMPLATE, "someone else's file\n")
        with self.assertRaises(ValueError):
            version.changes(self.src)

    def test_no_file_is_shared_with_the_identity_hooks(self):
        theirs = {identity.MENU, identity.WINDOW_TITLE, identity.BROWSER_VIEW,
                  identity.MENU_BUTTON, *identity.ICON_SCRIPTS,
                  *(identity.OVERRIDES + name for name in identity.UPSTREAM)}
        self.assertTrue(theirs.isdisjoint({version.BUILD, version.TEMPLATE}))


if __name__ == "__main__":
    unittest.main()
