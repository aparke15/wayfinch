# SPDX-License-Identifier: MPL-2.0
"""Write the notice files that travel with one local Wayfinch kit, offline.

The kit decides what is described: the packages it holds, the engine credits
inside its own resources and the runtime files beside the browser. The Rust
inventory comes from notices.py. Nothing here decides that a kit may be shared.
"""

import argparse
import html
import json
import mmap
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import tomllib
import zlib

import engine
import notices
import packages
import static_runtime

NoticeError = notices.NoticeError
ROOT = notices.ROOT
FONT_LICENSE = ROOT / "brand" / "Plus Jakarta Sans licence.txt"
SAFE_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\.(?:txt|html)")
STATUS = "RELEASE STATUS: NOT CLEARED. This tool cannot clear a release."

# The resource number belongs to the engine this repository targets. The page's
# own content is checked too, so a renumbered engine stops the run.
CREDITS_RESOURCE = 27051
CREDITS_TITLE = re.compile(rb'<span class="title">(.*?)</span>', re.S)
MAX_RESOURCE = 64 * 1024 * 1024
MAX_PACK = 256 * 1024 * 1024

# Limit the scan to likely Windows user folders and engine source paths.
# Require a drive letter, since the credits and UI contain https://.../src/ links.
PATH_START = re.compile(rb":(?:[\\/]|\x00[\\/]\x00)")
BUILD_PATH = re.compile(
    rb"(?<![a-z])[a-z]:[\\/]+(?:Users[\\/]+[^\\/\x00-\x1f]{1,128}[\\/]|(?:[\w. \x80-\xff-]+[\\/]+){0,7}src[\\/]+"
    rb"(?:base|brave|chrome|components|content|out|services|third_party|wayfinch)[\\/])", re.I)
CRATE_PATH = re.compile(rb"(?:index\.crates\.io-[0-9a-f]+|/crates)[\\/]+([\w.+-]+)[\\/]")
RUSTC_PATH = re.compile(rb"rustc[\\/]([0-9a-f]{40})")
SQLITE_ID = re.compile(rb"20\d\d-\d\d-\d\d \d\d:\d\d:\d\d [0-9a-f]{64}")

# Which build target and third-party projects are behind each engine file. See
# engine_files.py. Names match the entries in the engine credits.
ENGINE_FILES = ROOT / "windows" / "engine_files.tsv"
STATIC_ENGINE_FILES = ENGINE_FILES.with_name("engine_files_static.tsv")
RUST_LIBRARY = "Rust standard library (engine toolchain)"
# Projects in the engine files whose notice the credits page leaves out or cuts
# short: (project, kit files, terms, texts in windows/licenses). Read against
# the engine version recorded in engine_files.tsv.
VULKAN_TOOLS = {"VkLayer_khronos_validation.dll": "Vulkan validation layer", "VkICD_mock_icd.dll": "Vulkan mock driver"}
ENGINE_EXTRAS = (
    ("Khronos Vulkan Validation Layers Components", ("browser/VkLayer_khronos_validation.dll",),
     "Apache-2.0, with MIT, BSL-1.0 and BSD-2-Clause parts",
     ("vulkan-validation-layers.txt", "parallel-hashmap.txt", "vulkan-memory-allocator.txt", "xxhash.txt")),
    ("Khronos Vulkan Utility Libraries", ("browser/VkLayer_khronos_validation.dll",), "Apache-2.0",
     ("vulkan-utility-libraries.txt", "apache-2.0.txt")),
    ("Khronos Vulkan Tools Components", ("browser/VkICD_mock_icd.dll",), "Apache-2.0", ("apache-2.0.txt",)),
    ("DirectX Shader Compiler third-party notices", ("browser/dxcompiler.dll",), "Several, listed in the text",
     ("directx-shader-compiler-third-party.txt",)),
    ("RenderDoc API header 1.40", ("browser/dawn_native.dll",), "MIT", ("renderdoc.txt",)),
    ("S2 CellId Library", ("browser/chrome.dll",), "Apache-2.0", ("s2cellid-notice.txt", "apache-2.0.txt")),
    ("futures-retry", ("browser/chrome.dll",), "MIT OR Apache-2.0", ("futures-retry.txt",)),
    ("ppv-lite86", ("browser/chrome.dll",), "MIT OR Apache-2.0", ("ppv-lite86.txt",)),
    ("rand_core", ("browser/chrome.dll",), "MIT OR Apache-2.0", ("rand-core.txt",)),
    ("regex", ("browser/chrome.dll",), "MIT OR Apache-2.0", ("regex.txt",)),
    ("OPAQUE WebAssembly module crates", ("browser/resources.pak",), "MIT, each on its own or as an alternative",
     ("opaque-ke-wasm.txt",)),
    ("Catapult trace viewer", ("browser/resources.pak",), "BSD-3-Clause", ("catapult.txt",)),
    ("@vscode/web-custom-data", ("browser/resources.pak",), "MIT", ("vscode-web-custom-data.txt",)),
    ("Inter, Manrope and Poppins fonts", ("browser/resources.pak",),
     "OFL-1.1. The copyright lines come from the shipped font files", ("fonts.txt",)),
)
# Where Microsoft's published lists name each file, read on December 31, 2026.
MICROSOFT_LISTS = {
    "Visual Studio": "https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution",
    "Windows SDK": "https://learn.microsoft.com/en-us/legal/windows-sdk/redist",
}
MICROSOFT = {
    **dict.fromkeys(("msvcp140.dll", "msvcp140_atomic_wait.dll", "vccorlib140.dll", "vcruntime140.dll",
                     "vcruntime140_1.dll"), ("Visual Studio", "VC\\Redist")),
    "msdia140.dll": ("Visual Studio", "DIA SDK"),
    **dict.fromkeys(("dbgcore.dll", "dbghelp.dll", "symsrv.dll"), ("Windows SDK", "Debugging Tools for Windows")),
    "d3dcompiler_47.dll": ("Windows SDK", "Redist\\D3D"),
}
# The notice at the top of the list itself.
PSL_NOTICE = """\
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/."""
# This component's notice follows the line that notices.py uses to find it.
EXCERPT_MARKERS = {"ChaCha20 reference code": "chacha-merged.c version 20080118"}


def paragraph(text, indent=""):
    return textwrap.fill(text, 88, initial_indent=indent, subsequent_indent=" " * len(indent),
                         break_long_words=False, break_on_hyphens=False)


def bullets(items):
    return [paragraph(item, "- ") for item in items] or ["None."]


def heading(text):
    return ["", text, "=" * len(text), ""]


def plain(data):
    return data.decode("utf-8-sig", "replace").replace("\r\n", "\n").strip("\n")


def required(path, purpose):
    if not path.is_file():
        raise NoticeError(f"Missing {path.name}: {purpose}")
    return path


# Reading the kit

def read_kit(kit):
    """Return {artifact: DLL bytes} after matching every library to the catalog."""
    try:
        pins = json.loads(required(kit / "catalog.json", "this is not a complete kit").read_text(encoding="utf-8"))
    except ValueError as exc:
        raise NoticeError("catalog.json is not readable") from exc
    if not isinstance(pins, dict) or "base" not in pins or pins.keys() - notices.DLLS.keys():
        raise NoticeError("catalog.json does not list a base and known packages")
    present = {path.name for path in (kit / "packages").glob("*")}
    unknown = present - {Path(notices.DLLS[name]).name for name in pins if name != "base"}
    if unknown:
        raise NoticeError("The kit holds packages missing from its catalog: " + ", ".join(sorted(unknown)))
    libraries = {}
    for name in notices.DLLS:
        if name in pins:
            data = required(kit / notices.DLLS[name], "the catalog lists it").read_bytes()
            if notices.sha256(data) != pins[name]:
                raise NoticeError(f"{notices.DLLS[name]} does not match catalog.json")
            libraries[name] = data
    browser = kit / "browser"
    for name in ("wayfinch.exe", "chrome.dll", "resources.pak"):
        required(browser / name, "stage the browser into the kit first")
    if packages.digest(required(browser / "wayfinch.dll", "stage the browser first")) != pins["base"]:
        raise NoticeError("The staged browser and the kit have different base builds")
    return libraries


def pack_entries(data, *, aliases=False):
    if len(data) > MAX_PACK:
        raise NoticeError("The resource pack exceeds the scan limit")
    try:
        return engine.pak(data, include_aliases=aliases)
    except ValueError as exc:
        raise NoticeError(f"Cannot inspect resource pack ({exc})") from exc


def unbrotli(data, size):
    try:
        import brotli
    except ImportError:
        tool = shutil.which("brotli")
        if not tool:
            raise NoticeError("Reading the engine resources needs Python's brotli module or a brotli command") from None
        # Limit stdout even on hosts with only the command-line decoder.
        with tempfile.TemporaryFile() as source:
            source.write(data)
            source.seek(0)
            with subprocess.Popen([tool, "-d", "-c"], stdin=source, stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL) as process:
                result = process.stdout.read(size + 1)
                if len(result) > size:
                    process.kill()
                elif process.wait():
                    raise NoticeError("The Brotli resource could not be decompressed") from None
                return result
    try:
        decoder = brotli.Decompressor()
        result = bytearray()
        for at in range(0, len(data), 1024):
            result.extend(decoder.process(data[at:at + 1024]))
            if len(result) > size:
                raise NoticeError("The Brotli resource has the wrong length")
        if not decoder.is_finished():
            raise NoticeError("Truncated Brotli resource")
        return bytes(result)
    except brotli.error as exc:
        raise NoticeError("The Brotli resource could not be decompressed") from exc


def unpack_resource(data):
    """Decode the two resource formats Chromium recognizes, once per entry."""
    if data.startswith(b"\x1e\x9b"):  # Chromium marker and 48-bit length
        size = int.from_bytes(data[2:8], "little")
        if len(data) < 9 or size > MAX_RESOURCE:
            raise NoticeError("Invalid Brotli resource length")
        value = unbrotli(data[8:], size)
        if len(value) != size:
            raise NoticeError("The Brotli resource has the wrong length")
        return "Brotli", value
    if data.startswith(b"\x1f\x8b"):
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        try:
            value = decoder.decompress(data, MAX_RESOURCE + 1)
        except zlib.error as exc:
            raise NoticeError("The gzip resource could not be decompressed") from exc
        if not decoder.eof or decoder.unused_data or len(value) > MAX_RESOURCE:
            raise NoticeError("Invalid or oversized gzip resource")
        return "gzip", value
    return "raw", data


def engine_credits(pak):
    """Return the credits page this browser shows, or None for the sample page."""
    try:
        _, page = unpack_resource(pack_entries(pak, aliases=True)[CREDITS_RESOURCE])
    except KeyError as exc:
        raise NoticeError(f"resources.pak has no resource {CREDITS_RESOURCE}. Check the credits resource number.") from exc
    if b"<title>Credits</title>" not in page:
        raise NoticeError("The expected resource is not the credits page. Check the engine's resource numbers.")
    return page if CREDITS_TITLE.search(page) else None


def version_field(data, key):
    """Read one string from a Windows version resource without loading the file."""
    marker = (key + "\0").encode("utf-16-le")
    start = data.rfind(marker)
    if start < 0:
        return ""
    text = data[start + len(marker):start + len(marker) + 200].decode("utf-16-le", "replace")
    return text.lstrip("\0").split("\0")[0].strip()


def has_signature(data):
    """Tell whether a 64-bit PE file has any signature data. This does not verify it."""
    try:
        header = struct.unpack_from("<I", data, 60)[0]
        if data[header:header + 4] != b"PE\0\0" or struct.unpack_from("<H", data, header + 24)[0] != 0x20B:
            return None
        return struct.unpack_from("<II", data, header + 24 + 112 + 8 * 4)[1] > 0
    except struct.error:
        return None


def has_build_path(data):
    """Check narrow text and unaligned Windows wide strings without logging either."""
    for match in PATH_START.finditer(data):
        at = match.start()
        if data[at + 1] == 0:
            # Start on the same byte alignment as the colon. Include the
            # character before the drive to distinguish a URL scheme.
            start = at - 4 if at >= 4 else at % 2
            window = data[start:at + 2048].decode("utf-16-le", errors="replace")
            if BUILD_PATH.search(window.encode("utf-8")):
                return True
        elif at and BUILD_PATH.match(data, at - 1):
            return True
    return False


def scan_pack(data, relative, found):
    total = 0
    try:
        for key, entry in pack_entries(data).items():
            kind, value = unpack_resource(entry)
            total += len(value)
            if total > MAX_PACK:
                raise NoticeError("Expanded resources exceed the scan limit")
            found["resources"][kind] += 1
            if has_build_path(value) or (kind != "raw" and has_build_path(entry)):
                found["paths"].append(f"{relative} (resource {key}, {kind})")
    except NoticeError as exc:
        raise NoticeError(f"{relative} could not be fully scanned. {exc}") from exc


def scan_runtime(kit):
    """Collect facts about the shipped files without running any of them."""
    found = {"paths": [], "microsoft": [], "vulkan": [], "codecs": [], "ffmpeg": False, "ffmpeg_facts": [],
             "engine": [], "names": [], "signed": None, "company": "", "files": 0,
             "resources": {"raw": 0, "Brotli": 0, "gzip": 0}}
    major = next((path.name.split(".")[0] for path in sorted((kit / "browser").glob("*.manifest"))), "")
    paths = [kit / notices.DLLS[name] for name in notices.DLLS if (kit / notices.DLLS[name]).is_file()]
    paths += [path for path in sorted((kit / "browser").rglob("*")) if path.is_file()]
    for path in paths:
        relative = path.relative_to(kit).as_posix()
        found["files"] += 1
        found["names"].append(relative)
        if not path.stat().st_size:
            if path.suffix.lower() == ".pak":
                raise NoticeError(f"{relative} is empty")
            continue
        with path.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as data:
            if path.suffix.lower() == ".pak":
                scan_pack(data, relative, found)
                continue
            if has_build_path(data):
                found["paths"].append(relative)
            if path.suffix.lower() not in (".dll", ".exe"):
                continue
            company = version_field(data, "CompanyName")
            if company == "Microsoft Corporation":
                found["microsoft"].append((path.name, version_field(data, "FileVersion"), packages.digest(path)))
            if path.name in VULKAN_TOOLS:
                found["vulkan"].append(path.name)
            if path.name == "ffmpeg.dll":
                found["ffmpeg"] = True
                found["ffmpeg_facts"] = sorted({match.decode() for match in re.findall(
                    rb"FFmpeg version git[\w.-]+|libavcodec license: [ -~]+", data)})
                found["codecs"] = [name for name in ("h264", "aac") if data.find(name.encode() + b"\0") >= 0]
            if path.name == "wayfinch.exe":
                found["signed"], found["company"] = has_signature(data), company
            if path.name == "chrome.dll" and major.isdigit():
                pattern = rb"(?<![\d.])" + major.encode() + rb"\.0\.\d{4,5}\.\d+(?![\d.])"
                found["engine"] = sorted({match.decode() for match in re.findall(pattern, data)})
    return found


# Matching the inventory to the kit

def check_binary(report, data, commit, amalgamation):
    """Compare names the compiler left in a DLL with the inventory describing it."""
    dll = report["dll"]
    commits = {match.decode() for match in RUSTC_PATH.findall(data)}
    if commits - {commit}:
        raise NoticeError(f"{dll} was built by a different Rust toolchain. Use the one that built the kit.")
    named = {match.decode() for match in CRATE_PATH.findall(data)}
    unknown = named - {f"{crate['name']}-{crate['version']}" for crate in report["crates"]}
    if unknown:
        raise NoticeError(f"{dll} contains crates missing from this checkout's inventory: "
                          + ", ".join(sorted(unknown)) + ". Use the sources that built the kit.")
    evidence = [f"The DLL names Rust compiler commit {commit}, the same as the installed toolchain." if commits
                else "OPEN: The DLL names no Rust compiler, so its toolchain is unconfirmed.",
                f"The DLL names {len(named)} crate versions in its text. All are in the list below. "
                "Most crates leave no such trace, so this supports the list without proving it."]
    if amalgamation is not None:
        ids = set(SQLITE_ID.findall(data))
        if not ids or any(item not in amalgamation for item in ids):
            raise NoticeError(f"{dll} was not built from the SQLite source in Cargo's cache")
        evidence.append("The DLL's SQLite source ID appears in the SQLite source quoted below.")
    return evidence


def verify_crate(crate, directory):
    """Match the files we quote to the crate archive that Cargo.lock pins."""
    archive = directory.parents[2] / "cache" / directory.parent.name / f"{directory.name}.crate"
    if crate["source"] != "crates.io" or not archive.is_file():
        return False
    if packages.digest(archive) != crate["checksum"]:
        raise NoticeError(f"The cached archive of {crate['name']} does not match Cargo.lock")
    names = [text["file"] for text in crate["texts"]]
    if crate["role"] == "native" and crate["components"]:
        names.append(notices.SQLITE_FILE)
    with tarfile.open(archive) as bundle:
        for name in names:
            try:
                member = bundle.extractfile(f"{directory.name}/{name}")
            except KeyError:
                member = None
            if member is None or member.read() != (directory / name).read_bytes():
                raise NoticeError(f"{name} in the unpacked {crate['name']} differs from its pinned archive")
    return True


def excerpts(crate, source):
    """Quote each compiled component's own comment, found by notices.py's markers."""
    lines = source.decode("utf-8").splitlines()
    markers = {component: marker for component, marker, _, _ in notices.SQLITE_PARTS} | EXCERPT_MARKERS
    for part in filter(lambda item: item["compiled"], crate["components"] or ()):
        marker = markers[part["component"]]
        first = last = next(number for number, line in enumerate(lines) if marker in line)
        while "/*" not in lines[first]:
            first -= 1
        while "*/" not in lines[last]:
            last += 1
        yield part, "\n".join(lines[first:last + 1])


class Texts:
    """Number each distinct license text once per file."""

    def __init__(self):
        self.entries = {}

    def add(self, text, owner):
        entry = self.entries.setdefault(text, (len(self.entries) + 1, []))
        if owner not in entry[1]:
            entry[1].append(owner)
        return entry[0]

    def render(self):
        for text, (number, owners) in self.entries.items():
            yield from ("", "-" * 88, f"[{number}]", paragraph("From: " + "; ".join(owners)), "", text)


def supplied_texts(crate, texts):
    for license, item in crate["texts_supplied"].items():
        number = texts.add(plain((notices.LICENSES / item["file"]).read_bytes()), f"{license}, from its publisher")
        yield f"{license} text added here: see [{number}]. {item['origin']}"


def standard_texts(crate, texts, shared, folder, credits_ids):
    """Point to a full standard text when a crate leaves out one that it needs."""
    if crate["texts_cover_license"]:
        return
    note = "The crate leaves it out, along with any copyright line it should have."
    for name in crate["texts_missing"]:
        source = folder / f"{name}.txt"
        # Prefer the toolchain's neutral copy. Another crate's file may name
        # that crate's copyright holder.
        if re.fullmatch(r"[\w.-]+", name) and source.is_file():
            number = texts.add(plain(source.read_bytes()), f"standard {name} text from the Rust toolchain")
            yield f"Standard {name} text: see [{number}]. {note}"
        elif name in shared:
            yield f"{name} text from another crate: see [{shared[name]}]. {note}"
        elif name in credits_ids:
            yield f"{name} text: another project's entry in engine-credits.html has one. {note}"
        else:
            yield f"OPEN: no {name} text was found locally."


def library_notice(report, data, manifests, tools, lock, commit, licenses, credits_ids):
    """Describe one DLL. Return its text and the points that stay open."""
    shipped = [crate for crate in report["crates"] if crate["role"] != "build"]
    macros = [crate for crate in report["crates"] if crate["role"] == "build" and crate["proc_macro"]]
    folders = {(crate["name"], crate["version"]):
               Path(manifests[crate["name"], crate["version"]]["manifest_path"]).parent
               for crate in shipped + macros}
    native = next((crate for crate in shipped if crate["role"] == "native"), None)
    source = (folders[native["name"], native["version"]] / notices.SQLITE_FILE).read_bytes() if native else None
    evidence = check_binary(report, data, commit, source)
    texts, shared, rows, unverified = Texts(), {}, {}, []
    for crate in shipped + macros:
        key = crate["name"], crate["version"]
        ours = crate["source"] == "this repository"
        if not ours and not verify_crate(crate, folders[key]):
            unverified.append(f"{key[0]} {key[1]}")
        numbers = []
        for item in crate["texts"]:
            raw = (ROOT if ours else folders[key]) / item["file"]
            number = texts.add(plain(raw.read_bytes()), f"{key[0]} {key[1]} ({Path(item['file']).as_posix()})")
            numbers.append(number)
            for name in item["identified"]:
                shared.setdefault(name, number)
        rows[key] = numbers

    def describe(crate):
        key = crate["name"], crate["version"]
        yield f"{key[0]} {key[1]}"
        yield f"    Declared license: {crate['license'] or 'none'}"
        authors = ", ".join(re.sub(r"\s*<[^>]*>", "", name) for name in manifests[key].get("authors") or ())
        if authors:
            yield paragraph(f"Authors: {authors}", "    ")
        link = manifests[key].get("repository") or manifests[key].get("homepage")
        if link:
            yield f"    Source: {link}"
        yield "    Texts: " + (", ".join(f"[{number}]" for number in rows[key]) or "none in the crate")
        for line in (*supplied_texts(crate, texts), *standard_texts(crate, texts, shared, licenses, credits_ids)):
            yield paragraph(line, "    ")

    gaps = [f"{crate['name']} {crate['version']}: {gap}" for crate in shipped for gap in crate["gaps"]]
    if unverified:
        gaps.append("No pinned archive was available to confirm the files quoted from: " + ", ".join(unverified) + ".")
    if evidence[0].startswith("OPEN"):
        gaps.append(evidence[0][6:])
    lines = [f"Third-party notices for {report['dll']}", STATUS, "",
             f"SHA-256: {notices.sha256(data)}",
             f"Built selection: wayfinch-ffi with {', '.join(report['features']) or 'no optional features'}, "
             f"{notices.TARGET}",
             f"Toolchain: {tools['rustc']}", f"Cargo.lock SHA-256: {lock}"]
    lines += heading("How this list was checked") + bullets(evidence)
    lines += heading("Open points") + bullets(gaps)
    lines += heading("Notices added or checked")
    lines += bullets([f"{crate['name']} {crate['version']}: {note}" for crate in shipped for note in crate["notes"]])
    lines += heading("Crates selected for this DLL")
    lines += [paragraph("The linker may drop unused code. A declared license is the author's own metadata. "
                        "Numbers point to the texts at the end."), ""]
    for crate in shipped:
        lines += [*describe(crate), ""]
    if macros:
        lines += heading("Compile-time macros")
        lines += [paragraph("These crates are not linked, but the code they generate can be."), ""]
        for crate in macros:
            lines += [*describe(crate), ""]
    if any(crate["name"] == "psl" for crate in shipped):
        lines += heading("Public Suffix List data")
        lines += [paragraph("The psl crate embeds rules generated from the Public Suffix List. Its source is at "
                            "https://publicsuffix.org/list/public_suffix_list.dat and https://github.com/publicsuffix/list. "
                            "The list carries this notice:"), "",
                  textwrap.indent(PSL_NOTICE, "    "), "",
                  paragraph("The full license text is in wayfinch-license.txt.")]
    if native:
        lines += heading("Native code: SQLite3 Multiple Ciphers")
        lines += [paragraph("The DLL includes this C source. Each notice is quoted from the source file, with its "
                            "line number and the terms recorded during review."), ""]
        for part, text in excerpts(native, source):
            lines += [f"{part['component']} (line {part['line']})", paragraph(f"Recorded terms: {part['note']}."),
                      "", textwrap.indent(text, "    "), ""]
            if part["component"] == "ChaCha20 reference code":
                number = texts.add(plain((notices.LICENSES / "libsodium.txt").read_bytes()), "libsodium's own license")
                lines += [f"The libsodium license is in [{number}].", ""]
    comments = [(crate["name"], item) for crate in shipped for item in crate["attributions"]]
    if comments:
        lines += heading("Other attributions found in source comments")
        lines += [paragraph("Some may sit in code this build leaves out. The search is not exhaustive."), ""]
        lines += [paragraph(f"{name}, {item['file']}: {item['text']}", "- ") for name, item in comments]
    lines += heading("License and notice texts") + [*texts.render()]
    return "\n".join(lines) + "\n", gaps


# Mapping the engine files

def engine_record(path=ENGINE_FILES):
    """Return the engine version and {file: (target, origins, projects)} from one link layout."""
    first, _, *rows = required(path, "it maps the engine files").read_text(encoding="utf-8").splitlines()
    version = re.match(r"# Chromium ([\d.]+)\. ", first)
    if not version:
        raise NoticeError(f"{path.name} names no engine version")
    record = {}
    for row in rows:
        name, target, origins, projects = row.split("\t")
        if name in record:
            raise NoticeError(f"Duplicate {name} in {path.name}")
        record[name] = target, origins, [item for item in projects.split("; ") if item and item != "-"]
    return version[1], record


def static_layout(names):
    files = {name.removeprefix("browser/") for name in names if name.startswith("browser/")}
    # The pinned component build also ships the common runtime files, but
    # links base separately. Unknown extras still need their own inventory row.
    return "base.dll" not in files and static_runtime.FILES <= files


def extras_for(names):
    static = static_layout(names)
    for project, files, terms, texts in ENGINE_EXTRAS:
        # The optimized build links Dawn (including its RenderDoc API header)
        # into chrome.dll. The component build ships it as a separate library.
        if static and files == ("browser/dawn_native.dll",):
            files = ("browser/chrome.dll",)
        if set(files).intersection(names):
            yield project, files, terms, texts


def engine_notices(names, version):
    """Print the notices that the engine credits leave out for these files."""
    texts, lines = Texts(), []
    for project, files, terms, sources in extras_for(names):
        numbers = [texts.add(plain(required(notices.LICENSES / name, "a notice needs it").read_bytes()), project)
                   for name in sources]
        lines += [project, f"    In: {', '.join(name for name in files if name in names)}",
                  paragraph(f"Terms: {terms}", "    "), "    Texts: " + ", ".join(f"[{number}]" for number in numbers), ""]
    return "\n".join(["Additional notices for the browser engine", STATUS, "", paragraph(
        "engine-credits.html has no entry for these projects, or an incomplete one. They were found by comparing "
        f"it with the build of Chromium {version} and reading the sources. Other omissions are possible."), "",
        *lines, *heading("License and notice texts"), *texts.render()]) + "\n"


def map_files(names, titles, record):
    """Return ([(file, source, terms, notice)], [gap]) with one row for every kit file."""
    extra = {(file, project) for project, files, _, _ in extras_for(names) for file in files}
    rows, missing = [], {}
    for name in names:
        relative = name.removeprefix("browser/")
        module = Path(name).stem
        if name in ("wayfinch.dll", "browser/wayfinch.dll") or name.startswith("packages/"):
            base = "base" if module == "wayfinch" else module
            rows.append((name, f"Wayfinch core and bindings, {base} selection", "MPL-2.0, and those of each crate",
                         f"{base}-notices.txt, rust-standard-library.html"))
            continue
        if relative in MICROSOFT:
            source, place = MICROSOFT[relative]
            rows.append((name, f"Microsoft {source}, {place}", "Microsoft license terms", "OPEN: owner decision"))
            continue
        if relative not in record:
            rows.append((name, "UNKNOWN", "UNKNOWN", "OPEN: not in the engine file map"))
            missing.setdefault("", []).append(relative)
            continue
        target, origins, projects = record[relative]
        owners = {"Brave": "Brave MPL-2.0", "Chromium": "Chromium BSD-3-Clause", "Wayfinch": "Wayfinch MPL-2.0"}
        terms = [owners[item] for item in origins.split(", ") if item]
        found = {"engine-credits.html"} if "Brave" in origins or "Chromium" in origins else set()
        if "Wayfinch" in origins:
            found.add("wayfinch-license.txt")
        for project in projects:
            if (name, project) in extra:
                found.add("engine-additions.txt")
            elif project in titles:
                found.add("engine-credits.html")
            else:
                found.add("OPEN: " + project)
                missing.setdefault(project, []).append(relative)
        if any(file == name for file, _ in extra):
            found.add("engine-additions.txt")
        rows.append((name, target, "; ".join([*terms, *projects]) or "UNKNOWN", ", ".join(sorted(found)) or "OPEN: no source"))
        if not found:
            missing.setdefault("", []).append(relative)
    gaps = []
    for project, files in sorted(missing.items()):
        where = ", ".join(files[:4]) + (f" and {len(files) - 4} more" if len(files) > 4 else "")
        if not project:
            gaps.append(f"No recorded source for {where}. Trace them with windows/engine_files.py.")
        elif project == RUST_LIBRARY:
            gaps.append(f"{len(files)} engine files include the Rust standard library from Chromium's own toolchain, "
                        "which has no entry in the engine credits. rust-standard-library.html describes the toolchain "
                        "that built the Wayfinch DLLs. Get the matching notices for the engine's version.")
        else:
            gaps.append(f"{project} is in {where} but has no entry in the engine credits or added notice.")
    return rows, gaps


def file_inventory(rows, version, digests, *, portable=False):
    lines = ["File inventory", STATUS, "",
             paragraph("Every file from the kit, with where it came from, its terms and where its notice is. Terms are "
                       "what each project declares. Projects are those whose source is compiled or packed into the "
                       f"file, traced in a build of Chromium {version}. Projects used only through header files are "
                       "not traced."), ""]
    for name, source, terms, notice in rows:
        lines += [name, f"    SHA-256 {digests[name]}", paragraph(f"Source: {source}", "    "),
                  paragraph(f"Terms: {terms}", "    "), paragraph(f"Notice: {notice}", "    "), ""]
    lines += heading("Files added while packing")
    if portable:
        added = [
            "The portable core holds the browser, catalog and notices. Feature libraries listed under packages "
            "are supplied separately. A staged copy can omit either or both.",
            "Wayfinch generates the catalog, package manifest, signatures and offline repository metadata. MPL-2.0."]
    else:
        added = [
            "setup/WayfinchSetup.exe, and the copy beside the package: Wayfinch's own C# source in windows/setup and the "
            "Wayfinch icon. MPL-2.0, in wayfinch-license.txt. It uses the .NET Framework that Windows supplies and "
            "carries no other library.",
            "catalog.json, manifest.json, manifest.sig and Start Here.txt: written by the Wayfinch build. MPL-2.0."]
    lines += bullets([*added, "notices: this folder. Each file says where its texts come from."])
    return "\n".join(lines) + "\n"


# Writing the folder

def release_check(libraries, gaps, credits, runtime, engine_gaps=()):
    """List what remains open. There is deliberately no passing result."""
    sections = [("Rust packages", [f"{notices.DLLS[name]}: {gap}" for name in libraries for gap in gaps[name]])]
    engine = ["engine-credits.html is the engine's generated list and can name projects this build leaves out. "
              "file-inventory.txt compares it with each file, for compiled and packed source only.", *engine_gaps]
    if credits is None:
        engine = ["This browser contains only Chromium's sample credits page. Build it with "
                  "generate_about_credits = true and restage the kit."]
    if runtime["vulkan"]:
        engine.append("The kit includes Vulkan developer files: "
                      + "; ".join(f"{name}, {VULKAN_TOOLS[name]}" for name in runtime["vulkan"])
                      + ". No shipped file links to them. Their notices are in engine-additions.txt. Leave them "
                        "out after testing.")
    if runtime["ffmpeg"]:
        engine.append("The kit includes ffmpeg.dll. Review the LGPL source and replacement conditions for that file."
                      + (" It says: " + "; ".join(runtime["ffmpeg_facts"]) + "." if runtime.get("ffmpeg_facts") else "")
                      + (" Its license texts are under ffmpeg in engine-credits.html." if credits is not None else ""))
    if runtime["codecs"]:
        engine.append("ffmpeg.dll contains the codec names " + " and ".join(runtime["codecs"])
                      + ". Review codec patent licensing separately from the copyright notices.")
    sections.append(("Browser engine", engine))
    microsoft = [f"{name}, version {version or 'unknown'}, SHA-256 {digest}. "
                 + (f"Named in the {MICROSOFT[name][0]} list under {MICROSOFT[name][1]}." if name in MICROSOFT
                    else "OPEN: not found in either list.")
                 for name, version, digest in runtime["microsoft"]]
    if microsoft:
        microsoft.insert(0, "These files identify Microsoft Corporation as their publisher. Being named in a list is "
                            "not permission by itself. The license terms add conditions, including terms that "
                            "recipients must accept. The owner has to decide whether Wayfinch meets them. Leave out "
                            "any file that only supports debugging. Lists read on December 31, 2026: "
                            + ", ".join(MICROSOFT_LISTS.values()))
    else:
        microsoft = ["No Microsoft runtime was found. The Wayfinch libraries need VCRUNTIME140.dll and the "
                     "Universal C Runtime from somewhere."]
    sections.append(("Microsoft files", microsoft))
    privacy = ["No matching build computer path was recognized."]
    if runtime["paths"]:
        privacy = ["These files contain a possible build computer path, which can reveal an account or project name: "
                   + ", ".join(runtime["paths"]) + ". Check the source and rebuild with path remapping. "
                   "Do not edit finished files."]
    if counts := runtime.get("resources"):
        privacy.append("Checked common Windows user and engine checkout paths in narrow and UTF-16LE text. "
                       f"Scanned {counts['raw']} raw, {counts['Brotli']} Brotli and {counts['gzip']} gzip resources "
                       "in browser packs, counting aliases once. Other path shapes or encodings can be missed.")
    sections.append(("Private build details", privacy))
    identity = []
    if runtime["signed"] is not True:
        identity.append("wayfinch.exe has no signature data." if runtime["signed"] is False
                        else "The signature state of wayfinch.exe could not be read.")
    if runtime["company"]:
        identity.append(f"The version details of wayfinch.exe name \"{runtime['company']}\" as the company. "
                        "Review product naming and trademarks.")
    identity.append("Publish or offer the exact source for the MPL-covered files, including changes to Brave files, "
                    "and tell recipients where it is. This tool does not check that the source is available.")
    if runtime.get("portable"):
        identity.append("The portable repository uses temporary test keys. It has no installer or publisher signature.")
    else:
        identity.append("file-inventory.txt describes Setup from its source. Anything else added after this kit needs its "
                        "own review.")
    sections.append(("Distribution", identity))
    lines = ["Release check", STATUS, "",
             paragraph("These points were found automatically or recorded during source review. An empty section "
                       "would not mean the kit is ready. Someone still has to review the finished download.")]
    for title, items in sections:
        lines += heading(title) + bullets(items)
    return "\n".join(lines) + "\n"


def overview(libraries, credits, runtime, tools, lock, names):
    optional = [name for name in packages.MODULES if name in libraries]
    lines = ["Wayfinch notices", STATUS, "",
             paragraph("Wayfinch is an independent browser built from Brave Core and Chromium. Its own source is "
                       "under the Mozilla Public License 2.0, in wayfinch-license.txt.")]
    lines += heading("Files") + bullets(names)
    lines += heading("Source and credits") + bullets([
        "Wayfinch: https://github.com/aparke15/wayfinch",
        "Brave Core, Mozilla Public License 2.0: https://github.com/brave/brave-core",
        "Chromium and its libraries: https://source.chromium.org/chromium",
        "Wayfinch's wordmark uses outlines from Plus Jakarta Sans, under the SIL Open Font License.",
        "In the browser, open chrome://credits for the engine's list."
        + ("" if credits is not None else " This build shows only a sample page there."),
    ])
    lines += heading("What these files describe")
    if runtime.get("portable"):
        lines += ["The notices cover all files offered by the portable test repository.",
                  "Only the feature files you selected accompany the core."]
    scope = "offered separately" if runtime.get("portable") else "in this kit"
    lines += [
        f"Optional packages {scope}: {', '.join(optional) or 'none'}",
        f"Chromium version found in chrome.dll: {', '.join(runtime['engine']) or 'not found'}",
        f"Engine credits: {len(CREDITS_TITLE.findall(credits)) if credits is not None else 0} entries",
        f"Kit files examined: {runtime['files']}",
        f"Rust toolchain: {tools['rustc']}", f"Cargo.lock SHA-256: {lock}", ""]
    lines += [f"{notices.DLLS[name]}\n    SHA-256 {notices.sha256(data)}" for name, data in libraries.items()]
    lines += ["", paragraph("The DLLs match the kit's catalog. Their crate lists come from the source checkout and "
                            "were compared with names left in each DLL. That comparison cannot prove a match for "
                            "every crate. Quoted texts keep their wording. Line endings, blank ends and indentation may differ.")]
    return "\n".join(lines) + "\n"


def collect(kit, *, portable=False):
    """Return every output file as {name: bytes} without writing anything."""
    libraries = read_kit(kit)
    lock_file = ROOT / "Cargo.lock"
    lock = required(lock_file, "it pins the crates").read_bytes()
    checksums = {(package["name"], package["version"]): package.get("checksum")
                 for package in tomllib.loads(lock.decode("utf-8"))["package"]}
    script = (ROOT / "core" / "build.rs").read_bytes().replace(b"\r\n", b"\n")
    reviewed = notices.sha256(script) == notices.CORE_BUILD_SHA256
    tools = notices.toolchain()
    commit = re.search(r"^commit-hash: (\w+)$", notices.run("rustc", "-vV"), re.M)
    sysroot = Path(notices.run("rustc", "--print", "sysroot").strip())
    documents = sysroot / "share" / "doc" / "rust"
    library = required(documents / "COPYRIGHT-library.html", "the Rust standard library's notices").read_bytes()
    credits = engine_credits((kit / "browser" / "resources.pak").read_bytes())
    known = set(notices.identify(html.unescape(credits.decode("utf-8")).encode())) if credits else set()
    runtime = scan_runtime(kit)
    runtime["portable"] = portable

    titles = {html.unescape(title.decode("utf-8")).strip() for title in CREDITS_TITLE.findall(credits or b"")}
    names = [name for name in runtime["names"] if name != notices.DLLS["base"]]
    version, record = engine_record(STATIC_ENGINE_FILES if static_layout(names) else ENGINE_FILES)
    rows, engine_gaps = map_files(names, titles, record)
    if "ffmpeg" in record.get("chrome.dll", (None, None, []))[2]:
        engine_gaps.append("The optimized build links FFmpeg into chrome.dll. Review the exact configuration, "
                           "source, relinking and codec requirements for this build.")
    if runtime["engine"] != [version]:
        engine_gaps.insert(0, f"The file map and added notices were made for Chromium {version}, and this kit has "
                              f"{', '.join(runtime['engine']) or 'an unknown version'}. Trace the new engine.")

    files = {"wayfinch-license.txt": required(ROOT / "LICENSE", "Wayfinch's own license").read_bytes(),
             "plus-jakarta-sans-license.txt": required(FONT_LICENSE, "the wordmark font's license").read_bytes(),
             "rust-standard-library.html": library}
    about = ["release-check.txt: what still needs review before anyone shares this build",
             "wayfinch-license.txt: Mozilla Public License 2.0, for Wayfinch and Brave Core",
             "plus-jakarta-sans-license.txt: SIL Open Font License, for the wordmark",
             "file-inventory.txt: the source, terms and notice for each file",
             "engine-additions.txt: notices that the engine's credits page leaves out",
             "rust-standard-library.html: notices for the Rust standard library in every Wayfinch DLL"]
    if credits is not None:
        files["engine-credits.html"] = credits
        about.append("engine-credits.html: the credits page copied from this browser, with license texts")
    gaps, inspected, digest = {}, {}, notices.sha256(lock)
    for name, data in libraries.items():
        report = notices.inventory(name, checksums, reviewed, inspected)
        text, gaps[name] = library_notice(report, data, notices.metadata(name), tools, digest,
                                          commit and commit[1], documents / "licenses", known)
        files[f"{name}-notices.txt"] = text.encode("utf-8")
        about.append(f"{name}-notices.txt: crates, native code and license texts for {notices.DLLS[name]}")
    if lock_file.read_bytes() != lock:
        raise NoticeError("Cargo.lock changed during the run. Run it again.")
    encoder = [name.removeprefix("browser/") for name in names
               if "OpenH264" in record.get(name.removeprefix("browser/"), ((), (), ()))[2]]
    if encoder:
        engine_gaps.append(f"OpenH264 is compiled from source into {' and '.join(encoder)}. Cisco says it covers patent "
                           "license fees only for the binaries it distributes itself (https://www.openh264.org/faq.html). "
                           "Include this H.264 encoder in the codec patent review.")
    digests = {name: packages.digest(kit / name) for name in names}
    files["file-inventory.txt"] = file_inventory(rows, version, digests, portable=portable).encode("utf-8")
    files["engine-additions.txt"] = engine_notices(names, version).encode("utf-8")
    files["release-check.txt"] = release_check(libraries, gaps, credits, runtime, engine_gaps).encode("utf-8")
    files["readme.txt"] = overview(libraries, credits, runtime, tools, digest, about).encode("utf-8")
    cargo = os.environ.get("CARGO_HOME") or Path.home() / ".cargo"
    notices.check_private(files, [ROOT, Path.home(), kit.resolve(), Path(cargo).resolve(), sysroot])
    return files


def write_notices(kit: Path, destination: Path, *, portable=False) -> None:
    """Write flat .txt and .html notices for a kit into a new or empty directory."""
    kit, destination = Path(kit), Path(destination)

    def check():
        if destination.is_symlink() or destination.exists() and (
                not destination.is_dir() or any(destination.iterdir())):
            raise NoticeError(f"{destination.name} must be a new or empty directory")

    check()
    files = collect(kit, portable=portable)
    if not all(SAFE_NAME.fullmatch(name) for name in files):
        raise NoticeError("Unsafe output name")
    check()
    destination.mkdir(parents=True, exist_ok=True)
    for name, data in sorted(files.items()):
        with (destination / name).open("xb") as file:
            file.write(data)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("kit", type=Path, help="Kit with catalog.json, wayfinch.dll, packages and browser")
    parser.add_argument("destination", type=Path, help="New or empty directory")
    parser.add_argument("--portable", action="store_true", help="Describe the split test repository without Setup")
    args = parser.parse_args()
    try:
        write_notices(args.kit, args.destination, portable=args.portable)
    except (NoticeError, OSError) as exc:
        sys.exit(f"distribution_notices: {exc}")
    sizes = {path.name: path.stat().st_size for path in args.destination.iterdir()}
    for name, size in sorted(sizes.items()):
        print(f"{size:>9,}  {name}")
    print("Read release-check.txt. The kit is not cleared for release.")


if __name__ == "__main__":
    main()
