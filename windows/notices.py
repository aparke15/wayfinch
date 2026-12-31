# SPDX-License-Identifier: MPL-2.0
"""Inventory the Rust crates and notices behind each Windows package, offline.

A developer aid for a later license review. It publishes nothing, makes no
legal judgment and never touches the product build or the kit.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import tomllib

import packages

ROOT = packages.ROOT
OUTPUT = ROOT / "target" / "phase-notices"
TARGET = "x86_64-pc-windows-msvc"
MANIFEST = "manifest.json"
# One Cargo selection for each DLL in the kit. Never request two together:
# Cargo would merge their features and describe a build that nobody ships.
ARTIFACTS = {"base": (), **{name: ("--features", name) for name in packages.MODULES}}
DLLS = {"base": "wayfinch.dll", **{name: f"packages/{name}.dll" for name in packages.MODULES}}

LICENSE_FILE = re.compile(r"licen[sc]e|copying|copyright|notice|unlicense|^authors|^patents", re.I)
SOURCE_SUFFIXES = {".rs", ".py", ".c", ".h"}
NATIVE_SUFFIXES = {".c", ".cc", ".cpp", ".s", ".asm", ".o", ".obj", ".a", ".lib", ".so", ".dll", ".dylib"}
# Distinctive wording identifies a text. It does not prove the text is complete.
TEXTS = {
    "Apache-2.0": "apache license version 2.0, january 2004",
    "BSD-3-Clause": "neither the name of",
    "CC0-1.0": "creative commons legal code cc0 1.0 universal",
    "MIT": "permission is hereby granted, free of charge, to any person obtaining a copy of this software",
    "MPL-2.0": "mozilla public license version 2.0",
    "Unicode-3.0": "unicode license v3",
    "Unicode-DFS-2016": "unicode, inc. license agreement - data files and software",
    "Unlicense": "this is free and unencumbered software released into the public domain",
    "Zlib": "this software is provided 'as-is', without any express or implied",
}
COMMENT = re.compile(r"^[ \t]*(?://[/!]?|/?\*)[ \t]*(.*(?:copyright|public domain|adapted|ported|taken|derived).*)$", re.I | re.M)
ATTRIBUTION = re.compile(
    r"^\W*(?:copyright|public domain)\b|\b(?:adapted|ported) from\b|\b(?:taken|derived) from:? .*https?://|"
    r"\bcode in this (?:file|module) (?:is|was) (?:adapted|derived)\b", re.I)

# Findings from reading the exact versions below. A new version, build script
# or source digest turns them into an open gap until somebody reads it again.
CORE_BUILD_SHA256 = "a98dff2de94d0bebcefe07e13559a27e308f621d1cd14348b64809b9b64f059f"
SQLITE_VERSION = "207.1.0+sqlite3mc-2.7.1-sqlite-3.54.1"
SQLITE_SHA256 = "065561274c387230cb32443e830b2da0bb91f3c92f495b39308e416464488a4d"
SQLITE_FILE = "sqlite3mc/sqlite3mc_amalgamation.c"
# (component, text marking its notice, compiled here, what the notice says)
SQLITE_PARTS = (
    ("SQLite", "The author disclaims copyright to this source code", True,
     "Public domain dedication, repeated in most SQLite files"),
    ("SQLite3 Multiple Ciphers", "** Name:        sqlite3mc.c", True,
     "MIT, Ulrich Telle. Full text in sqlite3mc/LICENSE"),
    ("MD5", "This software was written by Alexander Peslyak in 2001", True,
     "Public domain, with a short permissive fallback license"),
    ("SHA-1", "By Steve Reid <sreid@sea-to-sky.net>", True, "Public domain statement"),
    ("SHA-2", "Copyright (C) 2005, 2007 Olivier Gay", True,
     "Three-clause BSD-style terms. They name binary redistributions, and the crate's declared "
     "expression and license files leave them out"),
    ("ChaCha20 reference code", "/* libsodium reference implementation */", True,
     "Labelled as libsodium. The nearest notice puts D. J. Bernstein's original in the public domain. "
     "The source has no libsodium license text, so the kit notices add that project's own"),
    ("fastpbkdf2", "* fast-pbkdf2 - Optimal PBKDF2-HMAC calculation", True,
     "CC0-1.0 dedication. No full CC0 text in the crate"),
    ("ChaCha20 and Poly1305", "of the sqleet project (https://github.com/resilar/sqleet)", True,
     "Described as public domain code from sqleet"),
    ("Rijndael", "/// \\file rijndael.cpp Implementation of the Rijndael cipher", True,
     "Public domain original, MIT adaptation"),
    ("AEGIS", "** Copyright:   (c) 2023-2024 Frank Denis", True,
     "MIT by SPDX tag. sqlite3mc/LICENSE does not name this copyright holder"),
    ("Argon2 and BLAKE2", "* Argon2 reference source code package - reference C implementations", True,
     "CC0-1.0 or Apache-2.0. Neither full text is in the crate"),
    ("Argon2 encoding", "* Copyright (c) 2015 Thomas Pornin", True, "CC0-1.0 dedication"),
    ("Ascon", "** Based on:    Public domain Ascon reference implementation", True,
     "Public domain original, MIT adaptation"),
    ("miniz", "/* miniz.c 2.2.0 - public domain deflate/inflate", False,
     "Unlicense and MIT notices. Needs SQLITE_ENABLE_COMPRESS, SQLAR or ZIPFILE, which core/build.rs leaves unset"),
)
NATIVE = {
    ("sqlite3mc-src", SQLITE_VERSION): (
        "shipped", "core/build.rs compiles the C amalgamation into recall.dll, although Cargo lists the crate "
                   "only as a build dependency."),
    ("libsqlite3-sys", "0.41.0"): (
        "not compiled", "With in_gecko, build.rs copies generated Rust bindings and returns before it can "
                        "compile or link its own SQLite copy. The Rust bindings ship."),
    ("cc", "1.16.0"): ("not compiled", "Its C and C++ files only probe the installed compiler."),
    ("vcpkg", "0.2.15"): ("not compiled", "Its library files are test fixtures."),
}
# Texts a crate declares but leaves out, copied from their publishers. Each entry
# is for one exact version: {declared id: (file in LICENSES, where it came from)}.
LICENSES = ROOT / "windows" / "licenses"
UPSTREAM = {
    ("flatbuffers", "25.12.19"): {
        "Apache-2.0": ("apache-2.0.txt", "The LICENSE file at the FlatBuffers commit that the crate records. It has no "
                                         "copyright line. The crate's source files name Google Inc.")},
    ("seahash", "4.1.0"): {
        "MIT": ("seahash.txt", "The LICENSE file that SeaHash's repository gained in October 2023, after this version. "
                               "It names no copyright holder.")},
    ("sqlite3mc-src", SQLITE_VERSION): {
        "Apache-2.0": ("apache-2.0.txt", "Standard text. Argon2 and BLAKE2 offer it as an alternative to CC0-1.0."),
        "CC0-1.0": ("cc0-1.0.txt", "Standard text from Creative Commons."),
        "Unlicense": ("unlicense.txt", "Standard text.")},
}
# License files that are in a crate, are printed in full and were read against
# the crate's shorter declared expression.
EXTRA_TERMS = {
    ("regex-syntax", "0.8.12"): {
        "Unicode-DFS-2016": "The crate's Unicode tables come with their own license file, which its declared expression "
                            "leaves out."},
}
# Embedded third-party data that crate metadata does not describe.
DATA = {
    "psl": "Embeds rules generated from the Public Suffix List, which is under the Mozilla Public License 2.0. The crate "
           "carries no notice for the list, so the kit notices add the list's own.",
}


class NoticeError(Exception):
    """A problem the developer must resolve before there is a report."""


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def run(*command):
    env = {**os.environ, "CARGO_NET_OFFLINE": "true", "CARGO_TERM_COLOR": "never"}
    result = subprocess.run(command, cwd=ROOT, env=env, capture_output=True, encoding="utf-8")
    if result.returncode:
        raise NoticeError(f"{' '.join(command[:2])} failed:\n{result.stderr.strip()}")
    return result.stdout


def tree(artifact, edges):
    """Return one artifact's crates and resolved features as {(name, version): features}."""
    return parse_tree(run(
        "cargo", "tree", "--locked", "--offline", "-p", "wayfinch-ffi", "--no-default-features",
        *ARTIFACTS[artifact], "--target", TARGET, "-e", edges, "--prefix", "none", "-f", "{p}|{f}"))


def parse_tree(text):
    found = {}
    for line in filter(None, text.splitlines()):
        match = re.match(r"(\S+) v(\S+)[^|]*\|([^ ]*)(?: \(\*\))?$", line)
        if not match:
            raise NoticeError("Could not read cargo tree output")
        name, version, features = match.groups()
        found.setdefault((name, version), set()).update(filter(None, features.split(",")))
    return found


def metadata(artifact):
    """Look up manifests. Selection comes from cargo tree, as metadata includes dev features."""
    data = json.loads(run(
        "cargo", "metadata", "--locked", "--offline", "--format-version", "1",
        "--manifest-path", str(ROOT / "bindings" / "Cargo.toml"), "--no-default-features",
        *ARTIFACTS[artifact], "--filter-platform", TARGET))
    return {(package["name"], package["version"]): package for package in data["packages"]}


def coverage(expression, texts):
    """Return (satisfied, ids without a text) for a declared SPDX-style expression."""
    tokens = re.findall(r"[()]|[^\s()]+", (expression or "").replace("/", " OR "))
    missing = []

    def term():
        if not tokens or tokens[0] in (")", "AND", "OR", "WITH"):
            raise ValueError
        token = tokens.pop(0)
        if token == "(":
            value = either()
            if not tokens or tokens.pop(0) != ")":
                raise ValueError
            return value
        if tokens[:1] == ["WITH"]:
            tokens.pop(0)
            token += " WITH " + tokens.pop(0)
        if token not in texts and token not in missing:
            missing.append(token)
        return token in texts

    def both():
        value = term()
        while tokens[:1] == ["AND"]:
            tokens.pop(0)
            value = term() and value
        return value

    def either():
        value = both()
        while tokens[:1] == ["OR"]:
            tokens.pop(0)
            value = both() or value
        return value

    try:
        value = either()
        if tokens:
            raise ValueError
    except (ValueError, IndexError):
        return False, ["unreadable expression"]
    return value, missing


def identify(data):
    text = " ".join(re.sub(r"[*#/>]", " ", data.decode("utf-8", "replace")).lower().split())
    return sorted(name for name, phrase in TEXTS.items() if phrase in text)


def walk(directory):
    for parent, folders, names in os.walk(directory):
        folders[:] = sorted(name for name in folders if name not in ("target", ".git"))
        for name in sorted(names):
            yield Path(parent) / name


def inspect(package, checksums):
    """Describe one crate using only its manifest and local source."""
    name, version = package["name"], package["version"]
    external = package["source"] is not None
    directory = Path(package["manifest_path"]).parent
    texts, native, attributions = [], [], {}
    declared_file = package["license_file"] and (directory / package["license_file"]).resolve()
    # First-party crates share the repository license.
    for path in walk(directory) if external else [ROOT / "LICENSE"]:
        relative = path.relative_to(directory if external else ROOT).as_posix()
        suffix = path.suffix.lower()
        if (LICENSE_FILE.search(path.name) and suffix not in SOURCE_SUFFIXES) or (
                declared_file and path.resolve() == declared_file):
            data = path.read_bytes()
            texts.append({"file": relative, "sha256": sha256(data), "identified": identify(data)})
        if external and suffix in NATIVE_SUFFIXES:
            native.append(relative)
        if external and suffix == ".rs" and relative.split("/")[0] in ("src", "build.rs"):
            for comment in COMMENT.findall(path.read_text(encoding="utf-8", errors="replace")):
                if ATTRIBUTION.search(comment):
                    attributions.setdefault(comment.strip(), relative)
    identified = {item for text in texts for item in text["identified"]}
    supplied = {license: {"file": file, "sha256": sha256((LICENSES / file).read_bytes()), "origin": origin}
                for license, (file, origin) in UPSTREAM.get((name, version), {}).items() if license not in identified}
    satisfied, missing = coverage(package["license"], identified | supplied.keys())
    kinds = {kind for target in package["targets"] for kind in target["kind"]}
    declared = set(re.findall(r"[^\s()/]+", package["license"] or ""))
    return {
        "name": name, "version": version, "license": package["license"],
        "source": "crates.io" if (package["source"] or "").endswith("crates.io-index")
                  else "other" if external else "this repository",
        "checksum": checksums.get((name, version)), "links": package["links"],
        "proc_macro": "proc-macro" in kinds, "build_script": "custom-build" in kinds,
        "texts": texts, "texts_cover_license": satisfied, "texts_missing": missing,
        "texts_supplied": supplied,
        "texts_undeclared": sorted(identified - declared), "native_files": native,
        "attributions": [{"text": text, "file": file} for text, file in sorted(attributions.items())],
    }


def sqlite_parts(directory):
    data = (directory / SQLITE_FILE).read_bytes()
    if sha256(data) != SQLITE_SHA256:
        return None
    lines = data.decode("utf-8").splitlines()
    parts = []
    for component, marker, compiled, note in SQLITE_PARTS:
        line = next((number for number, text in enumerate(lines, 1) if marker in text), None)
        if line is None:
            return None
        parts.append({"component": component, "line": line, "compiled": compiled, "note": note})
    return parts


def gaps(crate, build_reviewed):
    """List what a reviewer still has to resolve for one crate."""
    found = []
    shipped = crate["role"] != "build"
    if shipped and not crate["license"]:
        found.append("The manifest declares no license expression.")
    elif shipped and not crate["texts_cover_license"]:
        state = "No license or notice file is in the crate" if not crate["texts"] else "Declared terms lack a text in the crate"
        found.append(f"{state}. Missing: {', '.join(crate['texts_missing'])}.")
    undeclared = [name for name in crate["texts_undeclared"]
                  if name not in EXTRA_TERMS.get((crate["name"], crate["version"]), ())] if shipped else []
    if undeclared:
        found.append("Its files also contain terms absent from the declared expression: " + ", ".join(undeclared) + ".")
    if shipped and crate["source"] == "other":
        found.append("It comes from a source other than crates.io.")
    if crate["links"] or crate["native_files"]:
        review = NATIVE.get((crate["name"], crate["version"]))
        if not review or not build_reviewed:
            found.append("Unreviewed native code or link declaration. Check what its build adds to the DLL.")
        elif crate["name"] == "libsqlite3-sys" and "in_gecko" not in crate["features"]:
            found.append("The reviewed in_gecko setting is off, so its own SQLite may be linked.")
        elif review[0] == "shipped":
            found.append("Bundled native library. The component notices come from reading this exact source, and that "
                         "reading may have missed some." if crate.get("components") else
                         "Its C source changed since the recorded component review.")
    return found


def notes(crate):
    """List the points somebody already settled for this exact version, and how."""
    if crate["role"] == "build":
        return []
    key = crate["name"], crate["version"]
    return [f"{license} text added from windows/licenses/{text['file']}. {text['origin']}"
            for license, text in crate["texts_supplied"].items()] + [
        f"{license} text included. {EXTRA_TERMS[key][license]}" for license in crate["texts_undeclared"]
        if license in EXTRA_TERMS.get(key, ())] + ([DATA[key[0]]] if key[0] in DATA else [])


def inventory(artifact, checksums, build_reviewed, inspected):
    # Separate read-only Cargo processes. Results never share a feature set.
    with ThreadPoolExecutor() as pool:
        trees = [pool.submit(tree, artifact, edges)
                 for edges in ("normal,no-proc-macro", "normal,build", "normal,build,dev")]
        manifests = pool.submit(metadata, artifact).result()
        runtime, built, developer = (job.result() for job in trees)
    if not runtime.keys() <= built.keys():
        raise NoticeError("Cargo returned inconsistent dependency selections")
    crates = []
    for key in sorted(built):
        if key not in manifests:
            raise NoticeError(f"Cargo metadata has no entry for {key[0]} {key[1]}")
        # Files and declared terms do not depend on features, so read each crate once.
        if key not in inspected:
            inspected[key] = inspect(manifests[key], checksums)
        crate = dict(inspected[key])
        crate["features"] = sorted(runtime.get(key, built[key]))
        crate["role"] = "runtime" if key in runtime else "build"
        if NATIVE.get(key, ("",))[0] == "shipped":
            crate["role"] = "native"
            crate["components"] = sqlite_parts(Path(manifests[key]["manifest_path"]).parent)
        crate["gaps"], crate["notes"] = gaps(crate, build_reviewed), notes(crate)
        crates.append(crate)
    return {"artifact": artifact, "dll": DLLS[artifact], "features": list(ARTIFACTS[artifact][1:]),
            "crates": crates, "dev_only": [f"{name} {version}" for name, version in sorted(developer.keys() - built.keys())]}


def toolchain():
    version = run("rustc", "-vV")
    fields = dict(line.split(": ", 1) for line in version.splitlines() if ": " in line)
    if fields["host"] != TARGET:
        raise NoticeError(f"The kit builds with a {TARGET} toolchain, but rustc reports {fields['host']}")
    notice = Path(run("rustc", "--print", "sysroot").strip()) / "share/doc/rust/COPYRIGHT-library.html"
    return {"rustc": version.splitlines()[0], "cargo": run("cargo", "--version").strip(),
            "library_notice": sha256(notice.read_bytes()) if notice.is_file() else None}


def cell(text):
    return str(text).replace("|", "\\|").replace("\n", " ")


def table(headings, rows):
    return ["| " + " | ".join(headings) + " |", "| " + " | ".join("---" for _ in headings) + " |",
            *("| " + " | ".join(map(cell, row)) + " |" for row in rows), ""]


def crate_rows(crates):
    for crate in crates:
        files = "<br>".join(f"`{text['file']}`" for text in crate["texts"]) or "**None found**"
        yield crate["name"], crate["version"], crate["license"] or "**None declared**", files


def render(report, tools, lock):
    roles = {role: [crate for crate in report["crates"] if crate["role"] == role]
             for role in ("runtime", "native", "build")}
    shipped = roles["runtime"] + roles["native"]
    lines = [
        f"# Rust notice inventory: {report['dll']}", "",
        "This is input for a license review, not a notice file or legal clearance. A declared expression "
        "is the crate author’s metadata.", "",
        f"- Cargo selection: `wayfinch-ffi`, no default features, "
        f"{'feature `' + report['features'][0] + '`' if report['features'] else 'no features'}, `{TARGET}`",
        f"- Toolchain: `{tools['rustc']}`, `{tools['cargo']}`",
        f"- `Cargo.lock` SHA-256: `{lock}`",
        f"- Crates: {len(roles['runtime'])} selected for linking (including 2 from this repository), "
        f"{len(roles['native'])} native source, {len(roles['build'])} build-only, {len(report['dev_only'])} dev-only", "",
        "File names below are relative to each crate’s source folder, `<Cargo home>/registry/src/<registry>/"
        "<name>-<version>/`. First-party crates use the repository’s `LICENSE`.", "",
        "## Open gaps", "",
    ]
    for crate in report["crates"]:
        lines.extend(f"- **{crate['name']} {crate['version']}**: {gap}" for gap in crate["gaps"])
    lines.append("- **Rust standard library**: Linked into the DLL but absent from Cargo’s graph. " + (
        f"Review `share/doc/rust/COPYRIGHT-library.html` in the toolchain (SHA-256 `{tools['library_notice']}`)."
        if tools["library_notice"] else "This toolchain has no `COPYRIGHT-library.html`. Install or obtain its notices."))
    lines.append("- **Microsoft C runtime**: Cargo cannot show which runtime files a release carries or their terms. "
                 "Check the final DLL imports and the installer.")
    settled = [f"- **{crate['name']} {crate['version']}**: {note}" for crate in report["crates"] for note in crate["notes"]]
    if settled:
        lines += ["", "## Notices added or checked", "", "Each entry applies to this exact version.", "", *settled]
    lines += ["", "## Shipped Rust crates", "",
              "Cargo selects these for linking. The linker may discard unused code.", ""]
    lines += table(("Crate", "Version", "Declared license", "License or notice files"), crate_rows(roles["runtime"]))
    lines += ["## Bundled native code", ""]
    if not roles["native"]:
        lines += ["No reviewed native source is compiled into this DLL.", ""]
    for crate in roles["native"]:
        lines += [NATIVE[crate["name"], crate["version"]][1], ""]
        lines += table(("Crate", "Version", "Declared license", "License or notice files"), crate_rows([crate]))
        if crate["components"]:
            lines += [f"Notices inside `{SQLITE_FILE}`:", ""]
            lines += table(("Component", "Line", "In this build", "Recorded terms"),
                           ((part["component"], part["line"], "Yes" if part["compiled"] else "No", part["note"])
                            for part in crate["components"]))
    for crate in report["crates"]:
        review = NATIVE.get((crate["name"], crate["version"]))
        if review and review[0] != "shipped":
            lines += [f"**{crate['name']} {crate['version']}**: {review[1]}", ""]
    lines += ["## Source attributions to check", "",
              "Comments in shipped crates that name a copyright holder or origin. They may be in code this build "
              "leaves out, and the search is not exhaustive.", ""]
    rows = [(crate["name"], f"`{item['file']}`", item["text"]) for crate in shipped for item in crate["attributions"]]
    lines += table(("Crate", "First file", "Comment"), rows) if rows else ["None found.", ""]
    lines += ["## Build-only crates", "",
              "Build scripts, procedural macros and their dependencies are not linked. Macros can still emit code "
              "into the DLL.", ""]
    lines += table(("Crate", "Version", "Declared license", "License or notice files"), crate_rows(roles["build"]))
    lines += ["## Dev-only crates", "", ", ".join(report["dev_only"]) or "None beyond the crates above.", ""]
    return "\n".join(lines)


def summary(reports):
    lines = ["# Windows Rust notice inventories", "",
             "Each DLL has its own Cargo selection. Review them separately, and see docs/notices.md for the limits.", ""]
    lines += table(("Report", "DLL", "Runtime crates", "Native source", "Build-only", "Crates with gaps"),
                   ((f"[{report['artifact']}]({report['artifact']}.md)", report["dll"],
                     *(sum(crate["role"] == role for crate in report["crates"]) for role in ("runtime", "native", "build")),
                     sum(bool(crate["gaps"]) for crate in report["crates"])) for report in reports))
    return "\n".join(lines)


def check_private(files, private):
    """Refuse to write local paths into a report that people may share."""
    for name, data in files.items():
        text = re.sub(r"[\\/]+", "/", data.decode("utf-8")).lower()
        for path in private:
            if re.sub(r"[\\/]+", "/", str(path)).rstrip("/").lower() in text:
                raise NoticeError(f"Refusing to write a local path to {name}")


def collect():
    lock = (ROOT / "Cargo.lock").read_bytes()
    checksums = {(package["name"], package["version"]): package.get("checksum")
                 for package in tomllib.loads(lock.decode("utf-8"))["package"]}
    script = (ROOT / "core" / "build.rs").read_bytes().replace(b"\r\n", b"\n")
    tools = toolchain()
    inspected = {}
    reports = [inventory(name, checksums, sha256(script) == CORE_BUILD_SHA256, inspected) for name in ARTIFACTS]
    if (ROOT / "Cargo.lock").read_bytes() != lock:
        raise NoticeError("Cargo.lock changed during the inventory. Run it again.")
    files = {"README.md": summary(reports)}
    for report in reports:
        files[f"{report['artifact']}.md"] = render(report, tools, sha256(lock))
        files[f"{report['artifact']}.json"] = json.dumps(
            {"target": TARGET, "toolchain": tools, "cargo_lock_sha256": sha256(lock), **report},
            indent=2, ensure_ascii=False) + "\n"
    files = {name: text.encode("utf-8") for name, text in files.items()}
    check_private(files, [ROOT, Path.home(), os.environ.get("CARGO_HOME") or Path.home() / ".cargo"])
    return files, reports


def check_output(output):
    """Accept a new or empty directory, or one holding exactly our last report."""
    # Like packages.py: resolving also reveals a junction, which is_symlink() misses.
    if os.path.normcase(output.resolve()) != os.path.normcase(output.parent.resolve() / output.name):
        raise NoticeError(f"Refusing a redirected output directory: {output}")
    if not output.exists():
        return
    if not output.is_dir():
        raise NoticeError(f"Refusing to replace a file: {output}")
    present = {entry.name: entry for entry in output.iterdir()}
    if not present:
        return
    try:
        known = json.loads(present.pop(MANIFEST).read_text(encoding="utf-8"))
        intact = present.keys() == known.keys() and all(
            entry.is_file() and not entry.is_symlink() and sha256(entry.read_bytes()) == known[name]
            for name, entry in present.items())
    except (AttributeError, KeyError, OSError, ValueError):
        intact = False
    if not intact:
        raise NoticeError(f"Refusing to replace {output}: it holds edited or unrecognized files. "
                          "Move it or choose another --output.")


def write(output, files):
    check_output(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=f".{output.name}-", dir=output.parent) as temp:
        new, old = Path(temp) / "new", Path(temp) / "old"
        new.mkdir()
        for name, data in files.items():
            (new / name).write_bytes(data)
        pins = {name: sha256(data) for name, data in sorted(files.items())}
        (new / MANIFEST).write_text(json.dumps(pins, indent=2) + "\n", encoding="utf-8", newline="\n")
        check_output(output)
        if output.exists():
            output.rename(old)
        try:
            new.rename(output)
        except OSError:
            if old.exists():
                old.rename(output)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, default=OUTPUT, help="New directory, or one from an earlier run")
    args = parser.parse_args()
    output = args.output.absolute()
    try:
        check_output(output)
        files, reports = collect()
        write(output, files)
    except (NoticeError, OSError) as exc:
        sys.exit(f"notices: {exc}")
    for report in reports:
        count = sum(crate["role"] != "build" for crate in report["crates"])
        print(f"{report['dll']}: {count} shipped crates, {sum(bool(c['gaps']) for c in report['crates'])} with gaps")
    print(f"Reports are in {output}")


if __name__ == "__main__":
    main()
