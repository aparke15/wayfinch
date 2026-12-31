# SPDX-License-Identifier: MPL-2.0
"""Reference checks for optional modules. See docs/module-contract.md.

Without arguments, check the examples. With a release description, apply the
stricter publication checks. This is not shipped and changes no installation.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
SCHEMA = json.loads((HERE / "schema.json").read_text("utf-8"))["$defs"]
MAX_JSON = 4 << 20
INCLUDED = "packages/{}.dll"
SHARED = "browser/wayfinch-modules/{}.dll"

# The modules this host offers, and exactly what each is trusted with. The
# profile registry knows more IDs, but nothing is packaged for those.
PRIVILEGES = {
    "blocking": {"network-filter"},
    "recall": {"page-read", "profile-storage"},
}


class Refused(ValueError):
    """One thing that cannot be used. Codes shared with contracts/releases have the same name."""

    def __init__(self, scope, code, reason, module=None):
        super().__init__(f"{code}: {reason}")
        self.scope, self.code, self.module = scope, code, module

    def record(self):
        result = {"scope": self.scope, "code": self.code}
        return {**result, "id": self.module} if self.module else result


# --- Strict JSON and the JSON Schema keywords that schema.json uses ---


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate name")
    return result


def _refuse(_):
    raise ValueError("only whole numbers are allowed")


def load(path):
    with Path(path).open("rb") as file:
        data = file.read(MAX_JSON + 1)
    if len(data) > MAX_JSON:
        raise ValueError(f"{path} is too large")
    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=_unique,
                          parse_float=_refuse, parse_constant=_refuse)
    except (ValueError, RecursionError) as exc:
        raise ValueError(f"{path} is not strict JSON: {exc}") from exc


_TYPES = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}
_KEYWORDS = {"$ref", "type", "const", "enum", "pattern", "maxLength", "minimum", "maximum", "minItems", "maxItems",
             "uniqueItems", "items", "required", "properties", "additionalProperties", "description"}


def conforms(value, rule, where):
    """Raise ValueError unless value matches a schema rule."""
    def need(condition, problem):
        if not condition:
            raise ValueError(f"{where} {problem}")

    if set(rule) - _KEYWORDS:
        raise TypeError(f"Unsupported schema keywords {set(rule) - _KEYWORDS}")
    if "$ref" in rule:
        conforms(value, SCHEMA[rule["$ref"].removeprefix("#/$defs/")], where)
    # Exact types, because Python counts True as 1.
    need("type" not in rule or type(value) is _TYPES[rule["type"]], f"is not of type {rule.get('type')}")
    need("const" not in rule or (type(value), value) == (type(rule["const"]), rule["const"]), "has another value")
    need("enum" not in rule or value in rule["enum"], "has an unknown value")
    if isinstance(value, str):
        need(len(value) <= rule.get("maxLength", len(value)), "is too long")
        # Python's $ would also match before a final newline.
        need("pattern" not in rule or re.fullmatch(rule["pattern"], value), "has invalid text")
    elif type(value) is int:
        need(rule.get("minimum", value) <= value <= rule.get("maximum", value), "is out of range")
    elif isinstance(value, list):
        need(rule.get("minItems", 0) <= len(value) <= rule.get("maxItems", len(value)), "has too few or too many items")
        for index, item in enumerate(value):
            conforms(item, rule["items"], f"{where}[{index}]")
        need(not rule.get("uniqueItems") or len(set(value)) == len(value), "repeats an item")
    elif isinstance(value, dict):
        need(set(value) == set(rule["required"]), "has missing or unknown fields")
        for name, item in value.items():
            conforms(item, rule["properties"][name], f"{where}.{name}")


# --- What the host supports ---


def _entry(item, build):
    """Return a usable entry, or raise Refused for this module only."""
    entry = item.get("entry") if isinstance(item, dict) else None
    name = entry.get("id") if isinstance(entry, dict) else None
    name = name if isinstance(name, str) and re.fullmatch(SCHEMA["module_entry"]["properties"]["id"]["pattern"], name) else None
    try:
        conforms(entry, SCHEMA["module_entry"], name or "entry")
    except ValueError as exc:
        raise Refused("module", "module-invalid", str(exc), name) from exc
    host = entry["host"]
    if host["min_build"] > host["max_build"]:
        raise Refused("module", "module-invalid", f"the host range of {name} is reversed", name)
    if name not in PRIVILEGES:
        raise Refused("module", "module-unknown", f"{name} is not offered by this host", name)
    if set(entry["privileges"]) != PRIVILEGES[name]:
        raise Refused("module", "module-privileges", f"{name} does not list exactly its reviewed privileges", name)
    if not host["min_build"] <= build <= host["max_build"]:
        raise Refused("module", "module-host", f"{name} is not made for build {build}", name)
    return entry


def supported(release):
    """Return ({id: item} this build may use, refusals). Read only build and modules."""
    try:
        conforms(release.get("build"), SCHEMA["build"], "build")
        items = release.get("modules")
        if not isinstance(items, list) or len(items) > 16:
            raise ValueError("no usable module list")
    except ValueError as exc:
        # The update policy refuses this whole description.
        raise Refused("release", "release-invalid", str(exc)) from exc
    names = [item["entry"].get("id") for item in items
             if isinstance(item, dict) and isinstance(item.get("entry"), dict)]
    usable, refused = {}, []
    for item in items:
        try:
            entry = _entry(item, release["build"])
            if names.count(entry["id"]) > 1:
                raise Refused("module", "module-invalid", f"{entry['id']} is listed twice", entry["id"])
            usable[entry["id"]] = item
        except Refused as exc:
            if exc.record() not in [other.record() for other in refused]:
                refused.append(exc)
    return usable, refused


# --- What was supplied ---


def _same(file, entry):
    return file is not None and all(file[key] == entry[key] for key in ("size", "sha256"))


def included(files, release):
    """Return the IDs a package carries for this build, and refusals for single files."""
    usable, refusals = supported(release)
    known = {item.module for item in refusals}
    found, refused = set(), []
    for file in files:
        conforms(file, SCHEMA["file"], "file")
        path = file["path"]
        if not path.lower().startswith("packages/"):
            continue  # The browser's own files are for Setup to check.
        name = path.removeprefix("packages/").removesuffix(".dll")
        if path != INCLUDED.format(name) or name not in usable:
            # A refused entry is reported once, for the module.
            if path != INCLUDED.format(name) or name not in known:
                refused.append(Refused("file", "module-unlisted", f"{path} is not a listed module"))
        elif not _same(file, usable[name]["entry"]):
            refused.append(Refused("file", "module-mismatch", f"{path} does not match its entry", name))
        else:
            found.add(name)
    return found, refused


def check_file(path, entry):
    """Check the bytes on disk. A real caller must keep writers out until it is done with them."""
    with Path(path).open("rb") as file:
        data = file.read(entry["size"] + 1)
    if len(data) != entry["size"] or hashlib.sha256(data).hexdigest() != entry["sha256"]:
        raise Refused("file", "module-mismatch", f"{path} does not match its entry", entry["id"])


# --- What one profile chose ---


def _saved(value, kind, items, field):
    """Return {id: field}. None means the file does not exist."""
    if value is None:
        return {}
    try:
        conforms(value, SCHEMA[kind], kind)
        found = {item["id"]: item[field] for item in value[items]}
        if len(found) != len(value[items]):
            raise ValueError("a module is saved twice")
        return found
    except ValueError as exc:
        raise Refused("profile", f"{kind}-unreadable", str(exc)) from exc


def resolve(case):
    """Work out the facts for one profile, using the names in docs/feature-manager.md."""
    usable, carried, refused = {}, set(), []
    try:
        usable, refused = supported(case["release"])
        carried, wrong = included(case["files"], case["release"])
        refused = refused + wrong
    except Refused as exc:
        refused.append(exc)
    try:
        choices = _saved(case["profile"], "profile", "installed", "enabled")
        pauses = _saved(case["pauses"], "pauses", "paused", "reason")
    except Refused as exc:
        refused.append(exc)
        choices = pauses = None

    shared = {file["path"]: file for file in case["shared"]}
    modules = {}
    for name in sorted({*PRIVILEGES, *(choices or {})}):
        item = usable.get(name)
        entry = item and item["entry"]
        withdrawn = bool(entry) and entry["sha256"] in case["withdrawn"]
        found = shared.get(SHARED.format(name))
        file = "none" if not entry or not found else "ready" if _same(found, entry) else "damaged"
        supply = ("withdrawn" if withdrawn else "included" if name in carried
                  else "download" if entry and "target" in item else "none")
        if choices is None:
            profile, pause = "unreadable", None
        else:
            profile = {None: "absent", False: "off", True: "on"}[choices.get(name)]
            pause = pauses.get(name) if profile != "absent" else None
            if pause == "withdrawn" and not withdrawn:
                pause = "incompatible"
            if withdrawn and (pause or profile == "on"):
                pause = "withdrawn"
            elif profile == "on" and not pause and file == "none":
                pause = "missing" if entry else "incompatible"
        # A pause is saved as off with a record beside it.
        start = profile == "on" and not pause and file == "ready"
        modules[name] = {"profile": "off" if pause else profile, "pause": pause,
                         "file": file, "supply": supply, "start": start}
    return {"refused": [item.record() for item in refused], "modules": modules}


# --- Moving between releases ---


def plan(release, files, installed, withdrawn=()):
    """Say what happens to each shared file. Match plan_modules in contracts/releases."""
    try:
        usable = supported(release)[0]
        carried = included(files, release)[0]
    except Refused:
        usable, carried = {}, set()
    result = {}
    for name, current in installed.items():
        item = usable.get(name)
        if item is None or item["entry"]["sha256"] in withdrawn:
            result[name] = "pause"
        elif item["entry"]["sha256"] == current:
            result[name] = "keep"
        else:
            result[name] = "update" if "target" in item or name in carried else "pause"
    return result


def check_versions(previous, following):
    """Return publication refusals. Clients do not make this check."""
    def entries(release):
        found = {}
        for item in release["modules"]:
            conforms(item.get("entry"), SCHEMA["module_entry"], "entry")
            found[item["entry"]["id"]] = item["entry"]
        return found

    def number(entry):
        return tuple(map(int, entry["version"].split(".")))

    old, new, refused = entries(previous), entries(following), []
    for name in sorted(set(old) & set(new)):
        if _same(old[name], new[name]):
            problem = "changed its version but not its file" if number(old[name]) != number(new[name]) else None
        elif number(old[name]) == number(new[name]):
            problem = "changed without a new version"
        else:
            newer = number(new[name]) > number(old[name])
            problem = None if newer == (following["build"] > previous["build"]) else "went back a version"
        if problem:
            refused.append(Refused("publication", "module-version", f"{name} {problem}", name))
    return refused


def check_change(case):
    return {"refused": [item.record() for item in check_versions(case["previous"], case["release"])],
            "plan": plan(case["release"], case["files"], case["installed"], case["withdrawn"])}


def check_release(path, previous=(), files=()):
    """Refuse to publish for any single problem. Return the entries."""
    release = load(path)
    if not isinstance(release, dict):
        raise ValueError(f"{path} is not a release description")
    usable, refused = supported(release)
    for other in previous:
        refused += check_versions(load(other), release)
    if refused:
        raise refused[0]
    for name, file in files:
        if name not in usable:
            raise ValueError(f"{path} does not list {name}")
        check_file(file, usable[name]["entry"])
    return {name: item["entry"] for name, item in usable.items()}


# --- Command line ---


def check_examples():
    """Return the number of examples. Raise ValueError if one behaves differently."""
    paths = sorted((HERE / "examples").glob("*/*.json"))
    for path in paths:
        case = load(path)
        actual = check_change(case) if path.parent.name == "changes" else resolve(case)
        if actual != case["expect"]:
            raise ValueError(f"{path.name} gave {json.dumps(actual)}")
    if not paths:
        raise ValueError("No examples found")
    return len(paths)


def _module_file(text):
    name, separator, path = text.partition("=")
    if not separator or not path:
        raise argparse.ArgumentTypeError("use ID=FILE")
    return name, path


def main(arguments=None):
    parser = argparse.ArgumentParser(description="Check the module examples, or a release before publication.")
    parser.add_argument("release", nargs="?", help="release description to check")
    parser.add_argument("--previous", action="append", default=[], metavar="RELEASE",
                        help="an earlier release to compare. Repeat for each one published")
    parser.add_argument("--file", action="append", default=[], type=_module_file, metavar="ID=FILE",
                        help="a module file to compare with its entry")
    args = parser.parse_args(arguments)
    if not args.release and (args.previous or args.file):
        parser.error("--previous and --file need a release")
    try:
        if args.release:
            entries = check_release(args.release, args.previous, args.file)
            print("Accepted: " + (", ".join(f"{name} {entries[name]['version']}" for name in sorted(entries))
                                  or "no optional modules"))
        else:
            print(f"{check_examples()} examples behave as described")
    except (OSError, ValueError) as exc:
        print(f"Refused: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
