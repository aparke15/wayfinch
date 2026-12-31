# SPDX-License-Identifier: MPL-2.0
"""The agreed names of each Windows channel, read from identity_channels.json.

Nothing shipped imports this yet. Beta values are proposals. With no arguments
this checks the table and the copy of it in docs/windows-identity.md. --write
refreshes that copy.
"""

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / "windows" / "identity_channels.json"
DOCUMENT = ROOT / "docs" / "windows-identity.md"

CHANNELS = ("preview", "beta", "brave", "brave_development")
GROUPS = ("names", "install", "windows", "engine")
CHOICES = {"offer": "Offer", "later": "Not yet", "never": "No"}


def load():
    return json.loads(TABLE.read_text(encoding="utf-8"))


def values(table, channel):
    """Return {row id: value} for one channel."""
    return {row["id"]: row[channel] for row in table["rows"]}


def expand(template, names):
    """Fill {row_id} references. Other braces, such as GUIDs, stay."""
    for name, value in names.items():
        if value is not None:
            template = template.replace("{" + name + "}", value)
    return template


def _code(value):
    if value is None:
        return "—"
    return "`" + value.replace("|", "\\|") + "`" if value else "empty"


def _lines(header, rows):
    return ["| " + " | ".join(header) + " |", "| " + " | ".join("---" for _ in header) + " |",
            *("| " + " | ".join(row) + " |" for row in rows)]


def render(table, block):
    """Return the Markdown for one generated block of the document."""
    if block in GROUPS:
        rows = []
        for row in table["rows"]:
            if row["group"] == block:
                beta = "pending" if row["beta"] is None else _code(row["beta"])
                rows.append([f"`{row['id']}`", _code(row["preview"]) + (" †" if row.get("inherited") else ""), beta,
                             _code(row["brave"]), "Yes" if row["separate"] else "Shared", row["removed_by"]])
        lines = _lines(["Row", "Preview today", "Beta proposal", "Brave release", "Must differ", "Removed by"], rows)
        notes = [f"- `{row['id']}`: {row['note']}" for row in table["rows"]
                 if row["group"] == block and "note" in row]
        return "\n".join(lines + [""] + notes) + "\n"
    if block == "import":
        return "\n".join(_lines(["Item", "Import", "Selected at first", "How"], [
            [f"`{item['id']}`", CHOICES[item["choice"]],
             ("Yes" if item["preselected"] else "No") if item["choice"] == "offer" else "—", item["how"]]
            for item in table["preview_import"]])) + "\n"
    if block == "update":
        return "\n".join(_lines(["Field", "Today", "Needed from E1"], [
            [f"`{field['id']}`", field["have"] or "—", field["need"]] for field in table["update_contract"]])) + "\n"
    raise ValueError(f"Unknown block {block}")


def document(table, text):
    """Return the document with every generated block refreshed."""
    for block in (*GROUPS, "import", "update"):
        begin, end = f"<!-- table: {block} -->\n", f"<!-- end: {block} -->\n"
        if text.count(begin) != 1 or text.count(end) != 1 or text.index(begin) > text.index(end):
            raise ValueError(f"Expected one {block} block in {DOCUMENT.name}")
        before, rest = text.split(begin)
        text = before + begin + "\n" + render(table, block) + "\n" + end + rest.split(end)[1]
    return text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="Refresh the tables in the document")
    write = parser.parse_args().write
    current = DOCUMENT.read_text(encoding="utf-8")
    updated = document(load(), current)
    if write:
        DOCUMENT.write_text(updated, encoding="utf-8", newline="\n")
    elif updated != current:
        parser.exit(1, "The document is out of date. Run python windows/identity_channels.py --write\n")


if __name__ == "__main__":
    main()
