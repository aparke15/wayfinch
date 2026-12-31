# SPDX-License-Identifier: MPL-2.0
"""Trace each staged browser file to its build target and third-party sources.

Reads a finished GN output's Ninja files and dependency log, and changes
nothing there. The result, engine_files.tsv, lets distribution_notices.py map
a kit without an engine checkout. Run it again after an engine upgrade.
"""

import argparse
from functools import cache
from pathlib import Path
import posixpath
import re
import struct
import sys

RECORD = Path(__file__).with_name("engine_files.tsv")
README = ("README.chromium", "README.pdfium")
LINKED = (".obj", ".lib", ".rlib", ".a", ".o", ".res", ".rs", ".cc", ".c", ".cpp", ".asm", ".S")
# Tools and generated support code that leave no separate work in a resource.
TOOLS = re.compile(r"third_party/(?:node|typescript|llvm-build|libc\+\+|protobuf|perfetto|i18n|chromium-bidi/node_modules/@types)$"
                   r"|node_modules/(?:@types/[^/]+|undici-types|typescript|svgo|cssnano|ts-[^/]+|case-anything|@bufbuild/protobuf)$")
# Brave rewrites the version file, so read the one compiled into the browser.
ENGINE = re.compile(rb"(?<![\d.])\d{3}\.0\.\d{4,5}\.\d+(?![\d.])")
RUST = "Rust standard library (engine toolchain)"
# Folders without a metadata file of their own.
NAMES = {
    "brave/third_party/bip39wally-core-native": "libwally-core",
    "third_party/llvm-build": "compiler-rt",
    "third_party/pdfium": "PDFium",
    "third_party/pdfium/third_party/bigint": "C++ Big Interger Library",
    "third_party/rust-toolchain": RUST,
    **{f"third_party/node/node_modules/{name}": "Lit" for name in (
        "lit", "lit-element", "lit-html", "@lit/reactive-element")},
    "v8/third_party/siphash": "V8 JavaScript Engine",
    "v8/third_party/inspector_protocol": "inspector protocol",
    "brave/third_party/wasm": "OPAQUE WebAssembly module crates",
    "brave/node_modules/@brave/nala": "@brave/nala",
    "third_party/catapult": "Catapult trace viewer",
    # Its text is the one the credits print for the other ICU4X crates.
    "third_party/rust/icu4x_data": "icu_provider",
}
# Wayfinch's copy of the launcher has another name than the build's.
ALIASES = {"wayfinch.exe": "initialexe/chrome.exe"}
# Outputs made by running a tool, which hides the project behind them.
MADE_BY = {"snapshot_blob.bin": "V8 JavaScript Engine", "v8_context_snapshot.bin": "V8 JavaScript Engine",
           "vk_swiftshader_icd.json": "SwiftShader"}
# Code of the engine projects themselves, despite the folder name.
FIRST_PARTY = re.compile(r"brave/chromium_src/|brave/third_party/(?:blink|devtools-frontend)/|third_party/blink/")


def ninja_edges(text):
    """Yield (outputs, inputs) for each build statement. Order-only inputs are left out."""
    for line in text.replace("$\n", "").splitlines():
        if line.startswith("build "):
            outputs, _, rest = line[6:].replace("$:", "\2").replace("$ ", "\1").partition(":")
            inputs = re.split(r" \|\|| \|@", rest)[0].split()[1:]
            yield tuple([item.replace("\1", " ").replace("\2", ":").removeprefix("./")
                         for item in part if item != "|"] for part in (outputs.split(), inputs))


def read_graph(out):
    """Return {output: (Ninja file, inputs)} for the whole build."""
    pending, graph, seen = ["build.ninja", "toolchain.ninja"], {}, set()
    while pending:
        name = pending.pop()
        if name in seen or not (out / name).is_file():
            continue
        seen.add(name)
        text = (out / name).read_text(encoding="utf-8", errors="replace")
        pending += re.findall(r"^subninja (\S+)", text, re.M)
        for outputs, inputs in ninja_edges(text):
            for output in outputs:
                graph[output] = name, inputs
    return graph


def read_deps(data):
    """Return {output: files it read} from a version 4 Ninja dependency log."""
    if data[:16] != b"# ninjadeps\n\4\0\0\0":
        raise ValueError("Unsupported dependency log")
    position, paths, found = 16, [], {}
    while position + 4 <= len(data):
        size, = struct.unpack_from("<I", data, position)
        record = data[position + 4:position + 4 + (size & 0x7FFFFFFF)]
        position += 4 + len(record)
        if size >> 31:
            identifiers = struct.unpack(f"<{len(record) // 4}I", record)
            found[identifiers[0]] = identifiers[3:]
        else:
            paths.append(record[:-4].rstrip(b"\0").decode())
    return {paths[key]: [paths[item] for item in value] for key, value in found.items()}


@cache
def source(path):
    path = posixpath.normpath(path)
    return path[6:] if path.startswith("../../") else None


@cache
def folder(path):
    """Return the third-party folder that owns a source file."""
    if FIRST_PARTY.match(path):
        return None
    parts = path.split("/")
    for index in range(len(parts) - 2, -1, -1):
        if parts[index] in ("third_party", "node_modules"):
            end = index + (3 if parts[index + 1].startswith("@") else 2)
            if parts[index + 1:index + 3] == ["rust", "chromium_crates_io"]:
                end = index + 5
            elif parts[index + 1] == "rust":
                end = index + 4
            return "/".join(parts[:end])
    return None


def traces(name, graph, deps, resources):
    """Return the source files behind one output, stopping at other DLLs."""
    seen, pending, found = set(), [name], set()
    while pending:
        item = pending.pop()
        if item in seen:
            continue
        seen.add(item)
        inputs = graph.get(item, (None, ()))[1]
        # A Rust library's own sources appear only in the dependency log.
        read = deps.get(item, ())
        found.update(path for entry in read if (resources or entry.endswith(".rs")) and (path := source(entry)))
        if item not in graph and (path := source(item)):
            found.add(path)
        for entry in inputs:
            if resources:
                if not entry.endswith((".py", ".exe", ".dll", ".lib", ".obj", ".gn", ".gni")):
                    pending.append(entry)
            elif entry.endswith(LINKED) and not entry.endswith(".dll.lib") and not entry.startswith("phony/"):
                pending.append(entry)
        if resources:
            pending += [entry.removeprefix("./") for entry in read if not source(entry)]
    return found


class Names:
    """Give each third-party folder the name its metadata uses in the credits."""

    def __init__(self, root):
        self.root = root
        self.unnamed = set()

    @cache
    def name(self, path):
        crate = re.match(r"((?:brave/)?third_party/rust)/chromium_crates_io/vendor/(.+)-(v\d[\d_]*)$", path)
        if crate:
            path = f"{crate[1]}/{crate[2].replace('-', '_')}/{crate[3]}"
        for start in (path, *map(str, Path(path).parents)):
            start = start.replace("\\", "/")
            if start in NAMES:
                return NAMES[start]
            for readme in README:
                file = self.root / start / readme
                if start != "." and file.is_file():
                    match = re.search(r"^Name:[ \t]*(\S.*?)\s*$", file.read_text(encoding="utf-8", errors="replace"), re.M)
                    if match:
                        return match[1]
        self.unnamed.add(path)
        return f"unnamed: {path}"


def describe(browser, out, root):
    graph, deps, names = read_graph(out), read_deps((out / ".siso_deps").read_bytes()), Names(root)
    rows = []
    for file in sorted(browser.rglob("*")):
        name = file.relative_to(browser).as_posix()
        output = ALIASES.get(name, name)
        if not file.is_file() or output not in graph:
            continue
        ninja, resources = graph[output][0], not name.endswith((".dll", ".exe"))
        found = traces(output, graph, deps, resources)
        folders = {item for path in found if (item := folder(path)) and not (resources and TOOLS.search(item))}
        components = {names.name(item) for item in folders} | ({MADE_BY[name]} if name in MADE_BY else set())
        origins = {"Brave" if path.startswith("brave/") else "Chromium" for path in found if not folder(path)}
        target = "generated by the build" if ninja == "toolchain.ninja" else re.sub(r"^obj/(.*)/([^/]+)\.ninja$", r"//\1:\2", ninja)
        if target.startswith("//") and (FIRST_PARTY.match(target[2:]) or not folder(target[2:].replace(":", "/"))):
            origins.add("Brave" if target.startswith("//brave/") else "Chromium")
        rows.append((name, target, ", ".join(sorted(origins)), "; ".join(sorted(components, key=str.lower))))
    return rows, sorted(names.unnamed)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("browser", type=Path, help="Staged browser folder whose files to trace")
    parser.add_argument("out", type=Path, help="Finished GN output, such as src/out/Component")
    parser.add_argument("--output", type=Path, default=RECORD)
    args = parser.parse_args()
    root = args.out.resolve().parents[1]
    try:
        versions = set(ENGINE.findall((args.browser / "chrome.dll").read_bytes()))
        rows, unnamed = describe(args.browser, args.out, root)
    except (OSError, ValueError) as exc:
        sys.exit(f"engine_files: {exc}")
    lines = [f"# Chromium {', '.join(sorted(item.decode() for item in versions))}. Written by windows/engine_files.py.", "file\ttarget\torigins\tcomponents"]
    args.output.write_text("\n".join([*lines, *("\t".join(row) for row in rows)]) + "\n", encoding="utf-8", newline="\n")
    print(f"{len(rows)} files traced. Folders without a name: {', '.join(unnamed) or 'none'}")


if __name__ == "__main__":
    main()
