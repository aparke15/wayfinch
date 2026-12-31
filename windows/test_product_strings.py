# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the product name hooks."""

from pathlib import Path
import re
import tempfile
import unittest
from unittest import mock

import product_strings as product

HELPER = ("#define LoadLocalState LoadLocalState_ChromiumImpl\n"
          + product.INCLUDE + "\nstd::string LoadLocalState() {\n"
          + product.CALL + "  return ret;\n}\n")


def grd(ids):
    text = {product.ENGINE_NAME: "Brave", product.SECONDARY: product.SECONDARY_ENGLISH}
    return "".join(f'<message name="{name}" desc="Text">\n  {text.get(name, "Open Brave")}\n'
                   "</message>\n" for name in ids)


class ProductStringTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        self.files = {
            product.BUNDLE: "".join(product.UPSTREAM_API),
            product.HELPER: HELPER,
            **{name: "before\n" + line + "after\n" for name, line in product.ENGINE.items()},
            **{name: grd(ids) for name, ids in product.RENAMED.items()},
        }
        self.files[product.BRANDED] += grd([*product.REPLACED, product.ENGINE_NAME])
        for name, text in self.files.items():
            self.write(name, text)
        digests = {name: product.reviewed(name, self.files[name]) for name in product.RENAMED}
        patch = mock.patch.object(product, "REVIEWED", digests)
        patch.start()
        self.addCleanup(patch.stop)

    def write(self, name, text):
        path = self.src / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="\n")

    def apply(self):
        result = product.changes(self.src)
        for path, text in result.items():
            self.write(path.relative_to(self.src), text)
        return result

    def test_preflight_is_pure_and_repeatable(self):
        result = product.changes(self.src)
        self.assertEqual(set(result), {self.src / name for name in (product.HELPER, *product.ENGINE)})
        for name, text in self.files.items():
            self.assertEqual((self.src / name).read_text(encoding="utf-8"), text)
        self.assertEqual(self.apply(), result)
        self.assertEqual(product.changes(self.src), {})

    def test_every_hook_is_for_the_windows_development_build(self):
        for path, text in product.changes(self.src).items():
            blocks = product.BLOCK.findall(text)
            self.assertEqual(len(blocks), 2 if path == self.src / product.HELPER else 1)
            for found in blocks:
                self.assertTrue(found.startswith(product.BEGIN + product.GUARD))
                self.assertTrue(found.endswith("#endif\n" + product.END))

    def test_other_builds_keep_the_upstream_text(self):
        for path, text in product.changes(self.src).items():
            name = path.relative_to(self.src).as_posix()
            other = re.sub(re.escape(product.BEGIN + product.GUARD)
                           + r"(?:.*?#else\n(.*?)|.*?)#endif\n" + re.escape(product.END),
                           lambda found: found[1] or "", text, flags=re.DOTALL)
            self.assertEqual(other, self.files[name])

    def test_names_are_set_after_the_resources_load(self):
        text = product.changes(self.src)[self.src / product.HELPER]
        self.assertIn(product.CALL + product.block("  NameWayfinchStrings();\n"), text)
        self.assertLess(text.index("void NameWayfinchStrings()"), text.index(product.CALL))
        # Reading through these would stop field trials from overriding text.
        self.assertNotRegex(text, r"GetLocalizedString\(|GetStringUTF")

    def test_messages_are_listed_once_and_in_one_table(self):
        names = [name for ids in product.RENAMED.values() for name in ids]
        self.assertEqual(len(names), len(set(names)))
        self.assertFalse(set(names) & set(product.REPLACED))
        self.assertLessEqual(set(product.REPLACED.values()), set(names))
        rows = re.findall(r"\{(IDS_\w+),\s+(IDS_\w+)\}", product.table())
        self.assertEqual(dict(rows), {name: name for name in names} | product.REPLACED)
        self.assertEqual(len(rows), len(names) + len(product.REPLACED))

    def test_services_updates_and_legal_text_are_not_listed(self):
        listed = set(re.findall(r"IDS_\w+", product.table()))
        for kept in (product.ENGINE_NAME, "IDS_ABOUT", "IDS_SETTINGS_ABOUT_PROGRAM",
                     "IDS_ABOUT_VERSION_COMPANY_NAME", "IDS_ABOUT_VERSION_COPYRIGHT",
                     "IDS_SESSION_CRASHED_VIEW_UMA_OPTIN", "IDS_SETTINGS_ENABLE_LOGGING_PREF_DESC"):
            self.assertNotIn(kept, listed)
        for name in listed:
            self.assertNotRegex(name, "SIGN_?IN|SYNC|GOOGLE|GLIC|UPDATE_REC|UPGRADE|SAFE_?BROWSING|"
                                      "RELAUNCH_RE|BLOCK_DOWNLOAD|INSTALL_FAILED|PRIVACY")

    def test_portable_kit_has_its_own_default_browser_text(self):
        text = product.helper()
        joined = re.sub(r'"\s+u"', "", text)
        self.assertIn(f'text == u"{product.SECONDARY_ENGLISH}"', joined)
        self.assertIn(f'text = u"{product.SECONDARY_TEXT}";', text)

    def test_engine_versions_keep_brave(self):
        result = product.changes(self.src)
        for name, line in product.ENGINE.items():
            wayfinch, upstream = product.BLOCK.search(result[self.src / name]).group().split("#else\n")
            self.assertIn(product.ENGINE_NAME, wayfinch)
            self.assertNotIn("PRODUCT_NAME", wayfinch)
            self.assertIn(line, upstream)

    def test_outdated_table_is_refreshed(self):
        expected = self.apply()[self.src / product.HELPER]
        self.write(product.HELPER, expected.replace("IDS_TASK_MANAGER_TITLE", "IDS_OLD"))
        self.assertEqual(product.changes(self.src), {self.src / product.HELPER: expected})

    def test_missing_or_repeated_anchors_stop_without_writing(self):
        anchors = [(product.HELPER, product.INCLUDE), (product.HELPER, product.CALL),
                   *((product.BUNDLE, anchor) for anchor in product.UPSTREAM_API),
                   *product.ENGINE.items()]
        for name, anchor in anchors:
            for replacement in ("", anchor + anchor):
                with self.subTest(name=name, anchor=anchor, replacement=replacement):
                    self.write(name, self.files[name].replace(anchor, replacement))
                    with self.assertRaisesRegex(ValueError, "Review upstream"):
                        product.changes(self.src)
                    self.write(name, self.files[name])

    def test_damaged_or_foreign_hooks_are_refused(self):
        for path, text in self.apply().items():
            name = path.relative_to(self.src).as_posix()
            for damaged in (text.replace(product.END, "", 1), text.replace(product.BEGIN, "", 1)):
                self.write(name, damaged)
                with self.assertRaises(ValueError):
                    product.changes(self.src)
            self.write(name, text)
        self.write(product.HELPER, HELPER + "// wayfinch: another hook\n")
        with self.assertRaisesRegex(ValueError, "Unexpected existing"):
            product.changes(self.src)

    def test_changed_messages_need_review(self):
        first = product.RENAMED[product.GENERATED][0]
        for name, old, new in [
            (product.GENERATED, first, first + "_V2"),
            (product.GENERATED, "Open Brave", "Open Brave Sync"),
            (product.SETTINGS, product.SECONDARY_ENGLISH, "Brave cannot be the default."),
            (product.BRANDED, f'name="{product.ENGINE_NAME}" desc="Text">\n  Brave',
             f'name="{product.ENGINE_NAME}" desc="Text">\n  Brave Software'),
        ]:
            with self.subTest(old=old):
                self.assertIn(old, self.files[name])
                self.write(name, self.files[name].replace(old, new, 1))
                with self.assertRaisesRegex(ValueError, "Review"):
                    product.changes(self.src)
                self.write(name, self.files[name])

    def test_whitespace_and_descriptions_are_not_wording(self):
        text = self.files[product.SETTINGS].replace('desc="Text"', 'desc="Other"')
        self.write(product.SETTINGS, text.replace("\n  ", "\n      "))
        self.assertEqual(len(product.changes(self.src)), 1 + len(product.ENGINE))


if __name__ == "__main__":
    unittest.main()
