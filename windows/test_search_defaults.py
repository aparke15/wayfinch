# SPDX-License-Identifier: MPL-2.0
"""Offline checks for the proposed search defaults."""

from pathlib import Path
import re
import tempfile
import unittest

import search_defaults as search


def fixture(name):
    """Build a source file holding exactly the text the hooks rely on."""
    parts = [old for old, _ in search.HOOKS[name]]
    for text, count in search.UPSTREAM[name]:
        parts.extend([text] * (count - sum(part.count(text) for part in parts)))
    return "// before\n" + "// between\n".join(parts) + "// after\n"


def windows(text):
    """Keep the Windows side of each Wayfinch guard, with other #if blocks."""
    lines, stack = [], []
    for line in text.splitlines(keepends=True):
        if line == search.GUARD:
            stack.append(["ours", True])
        elif line.startswith("#if"):
            stack.append(["upstream", True])
        elif line == "#else\n" and stack[-1][0] == "ours":
            stack[-1][1] = False
            continue
        elif line == "#endif\n" and stack.pop()[0] == "ours":
            continue
        if line != search.GUARD and all(keep for _, keep in stack):
            lines.append(line)
    assert not stack
    return "".join(lines)


class SearchDefaultTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.src = Path(temp.name)
        for name in search.HOOKS:
            path = self.src / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(fixture(name), encoding="utf-8", newline="\n")

    def test_preflight_is_pure_and_repeatable(self):
        result = search.changes(self.src)
        self.assertEqual(set(result), {self.src / name for name in search.HOOKS})
        for path, text in result.items():
            name = path.relative_to(self.src).as_posix()
            self.assertEqual(path.read_text(encoding="utf-8"), fixture(name))
            path.write_text(text, encoding="utf-8", newline="\n")
        self.assertEqual(search.changes(self.src), {})

    def test_other_platforms_keep_the_upstream_text(self):
        for name, hooks in search.HOOKS.items():
            text = search.integrate(name, fixture(name))
            for old, new in hooks:
                self.assertEqual(text.count(search.guarded(old, new)), 1)
                text = text.replace(search.guarded(old, new), old)
            self.assertEqual(text, fixture(name))

    def test_partner_codes_are_gone_on_windows(self):
        text = "".join(new for _, new in search.HOOKS[search.ENGINES])
        self.assertNotRegex(text.lower(), r"brave|clid=|addon=|segment=|client=|appid=|[?&](t|tt|fr)=")
        kept = windows(search.integrate(search.ENGINES, fixture(search.ENGINES)))
        for code in ("bravened", "braveed", "brz-brave", "startpage.brave", "e8eb07a6",
                     "2353835", "brave-desktop_ext", "dj00aiZp", "addon=brave"):
            self.assertIn(code, fixture(search.ENGINES))
            self.assertNotIn(code, kept)
        self.assertEqual(text.count("{searchTerms}"), 10)

    def test_older_profiles_do_not_reach_the_new_rule(self):
        version = search.HOOKS[search.VERSION][0][1]
        first = int(re.search(r"kWayfinchFirstDataVersion = (\d+)", version)[1])
        upstream = int(re.search(r"= (\d+);", search.HOOKS[search.VERSION][0][0])[1])
        self.assertLess(upstream, first)
        self.assertIn(f"kWayfinchFirstDataVersion + {upstream};", version)
        # Both decisions read the version saved in the profile.
        for name in (search.REGIONS, search.PRIVATE):
            self.assertIn("kWayfinchFirstDataVersion", search.HOOKS[name][0][1])
        self.assertIn("prefs::kBraveDefaultSearchVersion", search.HOOKS[search.PRIVATE][0][1])

    def test_changed_upstream_text_is_rejected(self):
        for name in search.HOOKS:
            source = fixture(name)
            texts = [*(old for old, _ in search.HOOKS[name]),
                     *(text for text, _ in search.UPSTREAM[name])]
            for text in texts:
                with self.subTest(name=name, text=text):
                    for changed in (source.replace(text, "", 1), source + text):
                        with self.assertRaises(ValueError):
                            search.integrate(name, changed)
        with self.assertRaises(ValueError):
            search.integrate(search.VERSION, fixture(search.VERSION).replace("= 35;", "= 36;"))

    def test_edited_or_repeated_hooks_are_rejected(self):
        for name, hooks in search.HOOKS.items():
            hooked = search.integrate(name, fixture(name))
            for old, new in hooks:
                block = search.guarded(old, new)
                for changed in (hooked + block, hooked.replace(search.GUARD, "#if 1  // Wayfinch\n", 1),
                                hooked.replace(block, block.replace("#else\n", "", 1))):
                    with self.subTest(name=name):
                        with self.assertRaises(ValueError):
                            search.integrate(name, changed)


if __name__ == "__main__":
    unittest.main()
