# SPDX-License-Identifier: MPL-2.0
"""Build the offline Windows preview bundle, or create its development signing key.

Nothing here installs, registers, publishes or updates anything. The person who
receives the bundle starts setup explicitly.
"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import stat
import subprocess
import sys
import zipfile

import notices
import packages

ROOT = packages.ROOT
SETUP = ROOT / "windows" / "setup"
MANIFEST = SETUP / "app.manifest"
ICON = ROOT / "windows" / "browser" / "wayfinch.ico"
MAIN = "Wayfinch.Setup.Program"
FRAMEWORK = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "Microsoft.NET" / "Framework64" / "v4.0.30319"
REFERENCES = (
    "Accessibility", "Microsoft.CSharp", "System", "System.Core", "System.Drawing", "System.IO.Compression",
    "System.IO.Compression.FileSystem", "System.Runtime.Serialization", "System.Security",
    "System.Web.Extensions", "System.Windows.Forms", "System.Xml",
)

PRODUCT = "Wayfinch.Development"
SETUP_NAME = "WayfinchSetup.exe"
SETUP_ENTRY = "setup/" + SETUP_NAME
PACKAGE_NAME = "Wayfinch.wfu"
README_NAME = "Start Here.txt"
ZIP_NAME = "Wayfinch-Windows-x64.zip"
CHECKSUM_NAME = ZIP_NAME + ".sha256"
BUNDLE = (SETUP_NAME, PACKAGE_NAME, README_NAME)

# All of these are ignored by Git. Keys may only be in the first.
OUTPUT_ROOTS = ("target", "dist", "artifacts")
CHUNK = 1024 * 1024
# Lowercase ASCII and treat both slashes alike when looking for local paths.
PATH_FOLD = bytes.maketrans(bytes(range(ord("A"), ord("Z") + 1)) + b"/",
                            bytes(range(ord("a"), ord("z") + 1)) + b"\\")
MANIFEST_LIMIT = 4 * CHUNK
SETUP_LIMIT = 8 * CHUNK
# The DLLs that this checkout compiles. Other browser files come from the engine
# build, whose own build folders are recorded in the notices.
OWN_DLL = re.compile(r"browser/wayfinch\.dll|packages/[^/]+\.dll", re.IGNORECASE)
# The files that packages.py stages, plus the catalog, modules, notices and
# the one copy of setup that updates install.
NAME = r"[A-Za-z0-9_][A-Za-z0-9._+-]*"
PAYLOAD = re.compile(
    rf"{re.escape(SETUP_ENTRY)}|"
    rf"catalog\.json|packages/(?:blocking|recall)\.dll|notices/{NAME}\.(?:txt|html)|"
    r"browser/(?:wayfinch\.exe|icudtl\.dat|vk_swiftshader_icd\.json|"
    rf"{NAME}\.(?:dll|manifest|pak|bin)|locales/{NAME}\.pak)")

START_HERE = """\
Wayfinch Development {version} for Windows
Build {build}

This is an early preview for testing. Use it with test data only.

INSTALL
1. Extract the whole ZIP to a folder. Don't start setup from inside the ZIP.
2. Keep WayfinchSetup.exe and Wayfinch.wfu together in that folder.
3. Open WayfinchSetup.exe and follow the steps.

You don't need an administrator account or an Internet connection to install.
You need 64-bit Windows and .NET Framework 4.8, which Windows 11 includes.

This preview has no recognized publisher signature, so Windows may warn you
about it. Continue only if you trust the person who gave it to you.

FEATURES AND DEFAULTS
Start with the core browser. Open Manage features on a new tab to see which
features this package offers. You choose what to install and enable.

Listing Wayfinch as a browser lets you choose it in Windows Default apps.
Setup leaves your current default browser in place.

UPDATE
Updates are manual. Extract a newer ZIP to a separate folder.
1. In Wayfinch, open Settings > About > Manage installation.
2. Close all Wayfinch browser windows. Keep the setup window open.
3. Click Choose package and select Wayfinch.wfu from the new folder.
4. Check the version and click Update.

The installed copy of setup checks the file against its development key.
You can also open the installed setup directly to update or go back to
the previous version when one is available. Its location is
%LOCALAPPDATA%\\Programs\\Wayfinch Development\\WayfinchSetup.exe

REMOVE
Close Wayfinch. In Windows Settings, open Apps, then Installed apps, and
uninstall Wayfinch Development. Your browsing data stays on this PC in
%LOCALAPPDATA%\\Wayfinch\\Development\\User Data
"""


def _is_link(path):
    """Report links, junctions and other reparse points without following them."""
    info = os.lstat(path)
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _require(path, label, directory=False):
    if not (path.is_dir() if directory else path.is_file()):
        raise ValueError(f"{label} is missing: {path}")
    if _is_link(path):
        raise ValueError(f"{label} must not be a link: {path}")


def _ignored_path(path, roots, label):
    """Resolve links first, so a redirected folder cannot escape the allowed roots."""
    path = Path(path).absolute()
    if any(":" in part for part in path.parts[1:]):
        raise ValueError(f"{label} is not an ordinary path: {path}")
    real = path.resolve()
    if not any((ROOT / name).resolve() in real.parents for name in roots):
        raise ValueError(f"{label} must be inside {' or '.join(str(ROOT / name) for name in roots)}")
    return real


def _in_kit(path, kit=None):
    """Recognize the given kit, the default one and any other built kit."""
    return any(folder in (packages.KIT.resolve(), kit) or (folder / "catalog.json").exists()
               for folder in path.parents if folder.is_relative_to(ROOT.resolve()))


def check_key(key, kit=None):
    key = _ignored_path(key, OUTPUT_ROOTS[:1], "The signing key")
    if _in_kit(key, kit):
        raise ValueError("Keep the signing key outside the browser kit")
    return key


def check_output(output, kit):
    output = _ignored_path(output, OUTPUT_ROOTS, "The output")
    if os.path.lexists(output):
        raise ValueError(f"The output already exists. Choose a new folder: {output}")
    if _in_kit(output, kit):
        raise ValueError("Keep the output and the browser kit in separate folders")
    return output


def check_release(build, version):
    if not 1 <= build <= 2**31 - 1:
        raise ValueError("The build must be a whole number from 1 to 2147483647")
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){3}", version) or \
            any(int(part) > 65535 for part in version.split(".")):
        raise ValueError("The version must have four numbers from 0 to 65535, such as 0.1.0.1")


def _assembly_info(sources, version):
    """Describe the executable, leaving out anything the sources already declare.

    Without the 4.8 target, .NET runs the program with its 4.0 compatibility
    behavior.
    """
    text = "\n".join(source.read_text(encoding="utf-8-sig") for source in sources)
    declared = {name.rpartition(".")[2].removesuffix("Attribute")
                for name in re.findall(r"\[\s*assembly\s*:\s*([\w.]+)", text)}
    values = {
        "System.Runtime.Versioning.TargetFramework":
            '".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8"',
        "System.Reflection.AssemblyTitle": '"Wayfinch Setup"',
        "System.Reflection.AssemblyProduct": '"Wayfinch Development"',
        "System.Reflection.AssemblyFileVersion": f'"{version}"',
        "System.Reflection.AssemblyInformationalVersion": f'"{version}"',
    }
    return "// Generated by windows/distribute.py\n" + "".join(
        f"[assembly: {name}({value})]\n" for name, value in values.items()
        if name.rpartition(".")[2] not in declared)


def compile_setup(output, release_key, *, sources=None, extra=(), main=MAIN,
                  target="winexe", version="0.0.0.0", manifest=None, icon=None):
    """Compile setup with the C# 5 compiler included in .NET Framework.

    Tests can add `extra` sources and choose their own `main` class, usually
    with target="exe". `sources` replaces windows/setup/*.cs. A generated
    <output stem>.AssemblyInfo.cs is left beside `output`.
    """
    output = Path(output).absolute()
    if sources is None:
        sources = sorted(SETUP.glob("*.cs"))
        if not (SETUP / "Program.cs").is_file():
            raise ValueError(f"The setup source is missing: {SETUP / 'Program.cs'}")
        if any(source.name.lower() == "releasekey.cs" for source in sources):
            raise ValueError("Remove ReleaseKey.cs from windows/setup. Each build generates its own.")
    sources = [Path(source).absolute() for source in (*sources, release_key, *extra)]
    manifest, icon = Path(manifest or MANIFEST).absolute(), Path(icon or ICON).absolute()
    compiler = FRAMEWORK / "csc.exe"
    for path, label in ((compiler, "The .NET Framework 4.8 x64 compiler"), (manifest, "The setup manifest"),
                        (icon, "The setup icon"), *((source, "A setup source") for source in sources)):
        _require(path, label)
    info = output.with_name(output.stem + ".AssemblyInfo.cs")
    info.write_text(_assembly_info(sources, version), encoding="utf-8")
    command = [
        str(compiler), "/nologo", "/noconfig", "/utf8output", "/codepage:65001", "/langversion:5",
        "/platform:x64", "/optimize+", "/debug-", "/warn:4", f"/target:{target}", f"/main:{main}",
        f"/out:{output}", f"/win32manifest:{manifest}", f"/win32icon:{icon}",
        *(f"/reference:{FRAMEWORK / (name + '.dll')}" for name in REFERENCES),
        *map(str, sources), str(info),
    ]
    result = subprocess.run(command, cwd=output.parent, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    messages = result.stdout.decode("utf-8", "replace").strip()
    if result.returncode or not output.is_file():
        raise ValueError(f"Setup did not compile\n{messages}")
    if messages:
        print(messages, file=sys.stderr)
    return output


def _path_patterns(*folders):
    """Spell folders as a compiled program or text file might contain them.

    PATH_FOLD handles ASCII case and either slash. It leaves other letters
    alone, so those are listed in each case.
    """
    patterns = set()
    for folder in folders:
        folder = str(folder)
        for text in (folder, folder.lower(), folder.upper()):
            text = text.replace("/", "\\")
            for spelling in (text, text.replace("\\", "\\\\")):
                patterns.update(spelling.encode(encoding).translate(PATH_FOLD)
                                for encoding in ("utf-8", "utf-16-le"))
    return tuple(patterns)


def _digest_and_scan(file, patterns):
    """Hash a stream and look for path patterns in one pass, holding one block at a time."""
    digest, found, tail = hashlib.sha256(), False, b""
    overlap = max(map(len, patterns)) - 1
    while block := file.read(CHUNK):
        digest.update(block)
        if not found:
            # Keep enough of the last block to see a path that crosses into this one.
            window = tail + block.translate(PATH_FOLD)
            found = any(pattern in window for pattern in patterns)
            tail = window[-overlap:]
    return digest.hexdigest(), found


def _refuse_private(name, found):
    # Never repeat the path: build logs are shared too.
    if found:
        raise ValueError(f"{name} contains a path from this computer")


def check_private(path):
    """Refuse a file that names this checkout or the developer's home folder."""
    with path.open("rb") as file:
        _refuse_private(path.name, _digest_and_scan(file, _path_patterns(ROOT, Path.home()))[1])


def check_package(path, public_key, private_key, build, version, program):
    """Check the finished package against the compiled setup and its pinned key.

    `program` holds the bytes of setup as compiled. Installed copies replace
    themselves with the packaged one, so it must be the same program and trust
    the key that signed this package. No file may name the developer's home
    folder, and Wayfinch's own DLLs may not name this checkout either.
    """
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding, rsa

    source = public_key.read_text(encoding="utf-8-sig")
    numbers = {}
    for name in ("Modulus", "Exponent"):
        match = re.search(rf'\b{name}\s*=\s*"([A-Za-z0-9+/=]+)"', source)
        if not match:
            raise ValueError(f"The generated release key has no {name}")
        # C# stores string constants as UTF-16.
        if match[1].encode("utf-16-le") not in program:
            raise ValueError("The compiled setup does not contain the release key")
        numbers[name] = int.from_bytes(base64.b64decode(match[1], validate=True), "big")
    if numbers["Modulus"].bit_length() < 3072:
        raise ValueError("The release key is too short")
    public = rsa.RSAPublicNumbers(numbers["Exponent"], numbers["Modulus"]).public_key()

    with zipfile.ZipFile(path) as archive:
        names = [entry.filename for entry in archive.infolist()]
        payload = set(names) - {"manifest.json", "manifest.sig"}
        if len(set(map(str.lower, names))) != len(names) or len(payload) != len(names) - 2:
            raise ValueError("The package has duplicate or missing entries")
        for name in payload:
            if not PAYLOAD.fullmatch(name):
                raise ValueError(f"The package contains an unexpected file: {name}")
        if archive.getinfo("manifest.json").file_size > MANIFEST_LIMIT or \
                archive.getinfo("manifest.sig").file_size > 4096:
            raise ValueError("The package metadata is too large")
        raw = archive.read("manifest.json")
        try:
            public.verify(archive.read("manifest.sig"), raw, padding.PKCS1v15(), hashes.SHA256())
        except InvalidSignature as exc:
            raise ValueError("The package signature does not match the key in setup") from exc
        manifest = json.loads(raw)
        expected = {"schema": 1, "product": PRODUCT, "platform": "windows-x64",
                    "build": build, "version": version}
        if {name: value for name, value in manifest.items() if name != "files"} != expected:
            raise ValueError("The package describes a different release")
        listed = {entry["path"]: entry for entry in manifest["files"]}
        if set(listed) != payload or len(listed) != len(manifest["files"]):
            raise ValueError("The package files do not match its manifest")
        if SETUP_ENTRY not in listed:
            raise ValueError("The package does not include setup")
        size = archive.getinfo(SETUP_ENTRY).file_size
        if not 1 <= size <= SETUP_LIMIT:
            raise ValueError("The packaged setup has an invalid size")
        if size != len(program) or archive.read(SETUP_ENTRY) != program:
            raise ValueError("The packaged setup differs from the compiled program")
        secret = packages.digest(private_key)
        home = _path_patterns(Path.home())
        own = home + _path_patterns(ROOT)
        for name in ("manifest.json", "manifest.sig"):
            with archive.open(name) as file:
                _refuse_private(name, _digest_and_scan(file, home)[1])
        for name, entry in listed.items():
            with archive.open(name) as file:
                actual, found = _digest_and_scan(file, own if OWN_DLL.fullmatch(name) else home)
            if actual != entry["sha256"] or archive.getinfo(name).file_size != entry["size"]:
                raise ValueError(f"The package file does not match its manifest: {name}")
            if actual == secret:
                raise ValueError("The package contains the signing key")
            _refuse_private(name, found)


def write_zip(folder, destination):
    """Bundle just the three known files, without local timestamps or attributes."""
    with zipfile.ZipFile(destination, "x") as archive:
        for name in BUNDLE:
            source = folder / name
            entry = zipfile.ZipInfo(name)
            entry.create_system = 0
            entry.external_attr = 0
            entry.file_size = source.stat().st_size
            # The .wfu is already a ZIP.
            entry.compress_type = zipfile.ZIP_STORED if name == PACKAGE_NAME else zipfile.ZIP_DEFLATED
            with source.open("rb") as file, archive.open(entry, "w") as target:
                shutil.copyfileobj(file, target, CHUNK)
    with zipfile.ZipFile(destination) as archive:
        if tuple(archive.namelist()) != BUNDLE:
            raise ValueError("The bundle has unexpected contents")
        for name in BUNDLE:
            with archive.open(name) as file:
                if hashlib.file_digest(file, "sha256").hexdigest() != packages.digest(folder / name):
                    raise ValueError(f"The bundle copy of {name} is damaged")


def create_key(key):
    from release_package import create_development_key

    key = check_key(key)
    if os.path.lexists(key):
        raise ValueError(f"A file already exists there. Keep it, or choose another name: {key}")
    key.parent.mkdir(parents=True, exist_ok=True)
    create_development_key(key)
    _require(key, "The new signing key")
    return key


def build_bundle(kit, key, build, version, output):
    from distribution_notices import write_notices
    from release_package import write_package, write_public_key

    check_release(build, version)
    kit = Path(kit).absolute()
    _require(kit, "The browser kit", directory=True)
    _require(kit / "browser", "The staged browser", directory=True)
    _require(kit / "browser" / "wayfinch.exe", "The staged browser program")
    _require(kit / "catalog.json", "The kit catalog")
    kit = kit.resolve()
    _require(Path(key).absolute(), "The signing key")
    key = check_key(key, kit)
    output = check_output(output, kit)

    output.parent.mkdir(parents=True, exist_ok=True)
    # Work beside the output so the finished folder appears in one rename.
    staging = output.with_name(f".{output.name}-{secrets.token_hex(4)}")
    staging.mkdir()
    try:
        work, bundle = staging / "work", staging / "bundle"
        work.mkdir()
        bundle.mkdir()
        public_key = work / "ReleaseKey.cs"
        write_public_key(key, public_key)
        # Compile outside the bundle: the generated source must not reach it.
        setup = compile_setup(work / SETUP_NAME, public_key, version=version)
        check_private(setup)
        # Compare every later copy with these bytes, not with a file that could change.
        program = setup.read_bytes()
        setup.replace(bundle / SETUP_NAME)

        texts = work / "notices"
        write_notices(kit, texts)
        _require(texts, "The notices folder", directory=True)
        for notice in texts.iterdir():
            _require(notice, "A notice")
            check_private(notice)
        package = bundle / PACKAGE_NAME
        write_package(kit, texts, key, package, build, version, setup=bundle / SETUP_NAME)
        _require(package, "The signed package")
        check_package(package, public_key, key, build, version, program)

        (bundle / README_NAME).write_text(START_HERE.format(build=build, version=version),
                                         encoding="ascii", newline="\r\n")
        write_zip(bundle, bundle / ZIP_NAME)
        # write_zip matched the ZIP to this file.
        if (bundle / SETUP_NAME).read_bytes() != program:
            raise ValueError("Setup changed during the build")
        (bundle / CHECKSUM_NAME).write_text(f"{packages.digest(bundle / ZIP_NAME)} *{ZIP_NAME}\n",
                                           encoding="ascii", newline="\n")
        if {file.name for file in bundle.iterdir()} != {*BUNDLE, ZIP_NAME, CHECKSUM_NAME}:
            raise ValueError("The build left an unexpected file in the bundle")
        # On Windows this fails if the output appeared in the meantime.
        bundle.rename(output)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return output


def main(arguments=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    make_key = commands.add_parser("key", help="Create a development-only signing key")
    make_key.add_argument("--key", type=Path, required=True, help="New file inside target/, outside the kit")
    make = commands.add_parser("build", help="Build setup, the signed package and the ZIP")
    make.add_argument("--kit", type=Path, required=True, help="Kit containing the staged browser")
    make.add_argument("--key", type=Path, required=True, help="Existing development signing key")
    make.add_argument("--build", type=int, required=True, help="Increase this for every release")
    make.add_argument("--version", required=True, help="Four numbers, such as 0.1.0.1")
    make.add_argument("--output", type=Path, required=True, help="New folder inside target/, dist/ or artifacts/")
    args = parser.parse_args(arguments)
    if os.name != "nt":
        parser.error("Build the Windows bundle on Windows")
    try:
        if args.command == "key":
            print(f"Created a development signing key at {create_key(args.key)}")
            print("Keep it private. Updates must use the same key as the installed copy.")
        else:
            output = build_bundle(args.kit, args.key, args.build, args.version, args.output)
            print(f"Built {output / ZIP_NAME}")
            print("Nothing was installed or published.")
    except ImportError as exc:
        raise SystemExit(f"error: A build helper or Python's cryptography package is missing: {exc}") from exc
    except (ValueError, OSError, notices.NoticeError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
        raise SystemExit(f"error: {exc}") from exc


if __name__ == "__main__":
    main()
