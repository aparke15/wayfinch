# SPDX-License-Identifier: MPL-2.0
"""Derive opaque window and menu colors from the same artwork as the new tab."""

from typing import NamedTuple


def mix(foreground, background, percent):
    """Blend two opaque sRGB colors, keeping the generated header deterministic."""
    def channel(offset):
        a = int(foreground[offset:offset + 2], 16)
        b = int(background[offset:offset + 2], 16)
        return (a * percent + b * (100 - percent) + 50) // 100
    return "#" + "".join(f"{channel(i):02X}" for i in (1, 3, 5))


class WindowColors(NamedTuple):
    ink: str
    frame: str
    inactive_frame: str
    toolbar: str
    tab: str
    tab_text: str
    tab_hover: str
    vertical_tab: str
    multi_select: str
    multi_hover: str
    divider: str
    field: str
    field_hover: str
    popup: str
    row_hover: str
    row_selected: str
    menu_selected: str
    menu_disabled: str
    menu_border: str
    dimmed: str
    focus: str
    highlight: str
    highlighted_text: str

    def cpp(self):
        return "{" + ", ".join("0xFF" + color[1:] for color in self) + "}"


def window_colors(palette, dark):
    colors = palette["dark" if dark else "light"]
    ink, paper = colors["Lettering"], colors["Background"]
    head, wing = colors["Head"], colors["Wing"]
    # Keep a stable silhouette for the focused tab and a cooler tone for
    # unselected tabs. Every surface uses its own opaque color so it doesn't
    # depend on the desktop wallpaper or the previous browser theme.
    frame = mix("#000000", paper, 38) if dark else mix(wing, paper, 29)
    toolbar = mix(ink, paper, 7) if dark else mix("#FFFFFF", paper, 64)
    field = mix("#000000", paper, 27) if dark else mix(ink, paper, 4)
    popup = mix("#000000", paper, 17) if dark else mix("#FFFFFF", paper, 80)
    row_selected = mix(wing, popup, 20)
    focus = mix(wing, head, 65) if dark else head
    return WindowColors(
        ink=ink,
        frame=frame,
        inactive_frame=mix(toolbar, frame, 30),
        toolbar=toolbar,
        tab=mix(wing, toolbar, 18 if dark else 4),
        tab_text=mix(ink, frame, 85),
        tab_hover=mix(toolbar, frame, 58),
        vertical_tab=mix(wing, toolbar, 36 if dark else 56),
        multi_select=mix(wing, toolbar, 26 if dark else 32),
        multi_hover=mix(wing, toolbar, 28 if dark else 44),
        divider=mix(ink, frame, 25),
        field=field,
        field_hover=mix(ink, field, 4),
        popup=popup,
        row_hover=mix(ink, popup, 7),
        row_selected=row_selected,
        # A menu has no focus ring. Its keyboard position is only this fill, so
        # it needs more separation than a suggestion with its own indicator.
        menu_selected=mix(ink, row_selected, 8),
        menu_disabled=mix(ink, popup, 55),
        menu_border=mix(ink, popup, 20),
        dimmed=mix(ink, field, 74),
        focus=focus,
        highlight=focus,
        highlighted_text=paper,
    )
