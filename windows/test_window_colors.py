# SPDX-License-Identifier: MPL-2.0
"""Offline checks that every palette stays readable in the window and its menus."""

import json
import re
import unittest

import toolbar_art
from packages import ROOT
from window_colors import WindowColors, mix, window_colors

PALETTES = json.loads((ROOT / "brand/Colors.json").read_text(encoding="utf-8"))
NAMES = ["Harbor", "Bluejay", "Fern", "Bramble", "Iris", "Saffron", "Canyon", "Graphite"]
TEXT, FOCUS = 4.5, 3.0  # WCAG AA minimums for body text and focus indicators.
# Each foreground, its minimum ratio and every surface it is drawn on.
CONTRAST = [
    ("ink", TEXT, "tab tab_hover vertical_tab multi_select multi_hover toolbar field field_hover popup row_hover row_selected menu_selected"),
    ("tab_text", TEXT, "frame inactive_frame toolbar tab_hover multi_select multi_hover"),
    ("dimmed", TEXT, "toolbar field field_hover popup row_hover row_selected"),
    # Selected menu text turns to ink. Only default page icons stay dimmed there.
    ("dimmed", FOCUS, "menu_selected"),
    ("highlighted_text", TEXT, "highlight"),
    ("focus", FOCUS, "frame inactive_frame toolbar tab tab_hover vertical_tab multi_select multi_hover field field_hover popup row_hover row_selected"),
    # Bookmark bar instructions use the focus color for their link.
    ("focus", TEXT, "toolbar"),
    # Disabled items are exempt from WCAG but still have to be recognizable.
    ("menu_disabled", FOCUS, "popup"),
]
NATIVE = (ROOT / "windows/browser/toolbar_theme.cc").read_text(encoding="utf-8")


def luminance(color):
    channels = [int(color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    red, green, blue = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
                        for c in channels]
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue


def contrast(first, second):
    dark, light = sorted((luminance(first), luminance(second)))
    return (light + 0.05) / (dark + 0.05)


class WindowColorTests(unittest.TestCase):
    def test_contrast_formula_and_mix(self):
        self.assertAlmostEqual(contrast("#000000", "#FFFFFF"), 21)
        self.assertAlmostEqual(contrast("#777777", "#FFFFFF"), 4.48, places=2)
        self.assertEqual(mix("#FF0000", "#0000FF", 100), "#FF0000")
        self.assertEqual(mix("#FF0000", "#0000FF", 0), "#0000FF")
        self.assertEqual(mix("#FFFFFF", "#000000", 50), "#808080")

    def test_every_palette_is_readable_in_both_modes(self):
        self.assertEqual(list(PALETTES), NAMES)
        for name, palette in PALETTES.items():
            for dark in (False, True):
                colors = window_colors(palette, dark)._asdict()
                for foreground, minimum, surfaces in CONTRAST:
                    for surface in surfaces.split():
                        with self.subTest(palette=name, dark=dark, foreground=foreground, surface=surface):
                            ratio = contrast(colors[foreground], colors[surface])
                            self.assertGreaterEqual(ratio, minimum)

    def test_active_tab_has_its_own_fill_in_both_layouts(self):
        for name, palette in PALETTES.items():
            for dark in (False, True):
                with self.subTest(palette=name, dark=dark):
                    c = window_colors(palette, dark)
                    for active in [c.tab, c.vertical_tab]:
                        self.assertNotIn(active, [c.multi_select, c.multi_hover, c.tab_hover,
                                                  c.frame, c.inactive_frame, c.toolbar])

    def test_menu_states_are_distinct(self):
        for name, palette in PALETTES.items():
            for dark in (False, True):
                with self.subTest(palette=name, dark=dark):
                    c = window_colors(palette, dark)
                    # The selected fill alone shows the keyboard position. The
                    # native one is about 1.13 against its menu.
                    self.assertGreaterEqual(contrast(c.menu_selected, c.popup), 1.25)
                    for fill in (c.row_hover, c.row_selected):
                        self.assertGreaterEqual(contrast(c.menu_selected, fill), 1.08)
                    self.assertGreaterEqual(contrast(c.menu_border, c.popup), 1.35)
                    self.assertGreaterEqual(contrast(c.divider, c.toolbar), 1.35)
                    # Disabled, secondary and normal text stay in that order.
                    ratios = [contrast(color, c.popup) for color in (c.menu_disabled, c.dimmed, c.ink)]
                    self.assertGreaterEqual(ratios[1], ratios[0] * 1.25)
                    self.assertGreaterEqual(ratios[2], ratios[1] * 1.25)

    def test_toolbar_and_bookmark_tints_are_readable(self):
        alphas = [int(re.search(rf"{name} = 0x([0-9A-F]{{2}});", NATIVE)[1], 16)
                  for name in ("kHoverAlpha", "kPressedAlpha")]
        self.assertLess(*alphas)
        for name, palette in PALETTES.items():
            for dark in (False, True):
                c = window_colors(palette, dark)
                previous = c.toolbar
                for alpha in alphas:
                    with self.subTest(palette=name, dark=dark, alpha=alpha):
                        fill = mix(c.ink, c.toolbar, round(alpha / 2.55))
                        self.assertGreaterEqual(contrast(c.ink, fill), TEXT)
                        self.assertGreaterEqual(contrast(c.focus, fill), FOCUS)
                        self.assertGreaterEqual(contrast(fill, previous), 1.08)
                        previous = fill

    def test_native_overrides_stay_scoped(self):
        assigned = re.findall(r"^  m\[(?:ui::)?(kColor\w+)\] =", NATIVE, re.MULTILINE)
        palette = NATIVE.split("void MixTabs(")[1].split("class PaletteMixer")[0]
        ids = re.findall(r"^  m\[((?:ui::)?kColor\w+)\] =", palette, re.MULTILINE)
        self.assertTrue(assigned)
        self.assertEqual(len(ids), len(set(ids)), "A later line would replace an earlier one")
        # The general ui colors also paint dialogs, form controls and pages.
        # Only the frame and menus may be recolored there.
        for color in ids:
            if color.startswith("ui::"):
                self.assertRegex(color, r"^ui::kColor(Frame(Active|Inactive)|Menu\w+|AppMenu\w+)$")
        # Security, error and update severity keep their meaning.
        self.assertFalse([color for color in ids if re.search(
            r"Security|Severity|Alert(High|Low|Medium)|Dangerous|Invalid", color)])

    def test_generated_header_matches_the_source_palettes(self):
        header = toolbar_art.generate()
        fields = re.search(r"struct WindowColors \{ SkColor ([^;]+);", header)[1]
        self.assertEqual(tuple(fields.split(", ")), WindowColors._fields)

        # Chromium rejects runtime indexing into a raw C array in toolbar_theme.cc.
        self.assertIn("#include <array>", header)
        self.assertNotIn("UNSAFE_BUFFERS", NATIVE)
        declaration = "inline constexpr auto kToolbarPalettes = std::to_array<ToolbarPalette>({"
        self.assertIn(declaration, header)
        table = header.split(declaration, 1)[1].split("});", 1)[0]
        entries = re.findall(r'\{"(\w+)",(.*?)\}\}?,(?=\s*(?:\{"|$))', table, re.DOTALL)
        # Saffron is the native fallback; the rest keep their source order.
        self.assertEqual([name for name, _ in entries],
                         ["Saffron"] + [name for name in NAMES if name != "Saffron"])
        for name, body in entries:
            with self.subTest(palette=name):
                literals = [re.findall(r"\w+", group) for group in re.findall(r"\{([^{}]*)", body)]
                self.assertEqual([len(group) for group in literals],
                                 [4, 4, len(WindowColors._fields), len(WindowColors._fields)])
                for literal in sum(literals, []):
                    self.assertRegex(literal, r"^0xFF[0-9A-F]{6}$")
                for group, dark in zip(literals[2:], (False, True)):
                    expected = window_colors(PALETTES[name], dark)
                    self.assertEqual(["#" + literal[4:] for literal in group], list(expected))


if __name__ == "__main__":
    unittest.main()
