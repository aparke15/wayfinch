# SPDX-License-Identifier: MPL-2.0
"""Pack a clean Windows kit into one signed offline package, Wayfinch.wfu.

Development signing only. The key belongs to the current Windows user, stays
under the ignored target folder and never reaches the kit or the package.
"""

import argparse
import base64
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import tempfile
import zipfile

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from packages import MODULES, ROOT, digest, package_header

PRODUCT = "Wayfinch.Development"
PLATFORM = "windows-x64"
# Keep these limits in sync with windows/setup/Payload.cs.
MAX_PACKAGE = MAX_TOTAL = 4 << 30
MAX_FILE = 1 << 30
MAX_SETUP = 8 << 20
MAX_ENTRIES = 8192
MAX_MANIFEST = 4 << 20
MAX_CATALOG = 4096
MAX_KEY = 64 << 10
CHUNK = 1 << 20

KEY_BITS = 3072
KEY_MAGIC = b"Wayfinch development key 1\n"
KEY_ENTROPY = b"Wayfinch.Development release signing 1"

SETUP_NAME = "WayfinchSetup.exe"
SETUP_ENTRY = f"setup/{SETUP_NAME}"
REQUIRED = {"wayfinch.exe", "wayfinch.dll", "chrome.dll", "chrome_elf.dll", "resources.pak", "icudtl.dat"}
# The flat files copied by packages.stage_browser, with exact names where the
# engine has only a few. A new kind of runtime file needs a review here.
RUNTIME = re.compile(r"wayfinch\.exe|icudtl\.dat|vk_swiftshader_icd\.json|(?:snapshot_blob|v8_context_snapshot)\.bin"
                     r"|\d+(?:\.\d+){3}\.manifest|.+\.(?:dll|pak)", re.ASCII)
# Build outputs beside the payload. They are checked where possible, not packed.
KIT_EXTRAS = {"wayfinch.dll", "wayfinch.dll.lib", "package_hashes.h"}
NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9._+-]{0,127}", re.ASCII)
DEVICE = re.compile(r"(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?", re.I)
SHA256 = re.compile(r"[0-9a-f]{64}")


def _lstat(path):
    info = os.lstat(path)
    if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT:
        raise ValueError(f"Refusing a link or redirected path at {path.name}")
    return info


def _scan(directory):
    """Return {name: (path, stat)} for one real directory, without following links."""
    if not stat.S_ISDIR(_lstat(directory).st_mode):
        raise ValueError(f"{directory.name} is not a directory")
    found, seen = {}, set()
    for name in sorted(os.listdir(directory)):
        if not NAME.fullmatch(name) or name.endswith(".") or DEVICE.fullmatch(name) or name.lower() in seen:
            raise ValueError(f"Unsafe or duplicate name {name!a} in {directory.name}")
        seen.add(name.lower())
        info = _lstat(directory / name)
        if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
            raise ValueError(f"Unexpected kind of file at {name}")
        found[name] = directory / name, info
    return found


def _files(directory, allowed):
    found = _scan(directory)
    for name, (_, info) in found.items():
        if not stat.S_ISREG(info.st_mode) or not allowed(name):
            raise ValueError(f"Unexpected {name} in {directory.name}")
    return found


def _read(path, limit):
    _lstat(path)
    with path.open("rb") as file:
        data = file.read(limit + 1)
    if len(data) > limit:
        raise ValueError(f"{path.name} is too large")
    return data


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate key")
    return result


def _catalog(data):
    try:
        pins = json.loads(data.decode("utf-8"), object_pairs_hook=_unique)
    except (ValueError, RecursionError) as exc:
        raise ValueError("catalog.json is not a valid catalog") from exc
    if (not isinstance(pins, dict) or "base" not in pins or set(pins) - {"base", *MODULES}
            or not all(isinstance(pin, str) and SHA256.fullmatch(pin) for pin in pins.values())):
        raise ValueError("catalog.json is not a valid catalog")
    return pins


def _setup(path):
    """Check the maintenance program. Return its path and stat, like _scan."""
    if path.name != SETUP_NAME:
        raise ValueError(f"The maintenance program must be named {SETUP_NAME}")
    _lstat(path.parent)
    info = _lstat(path)
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f"{SETUP_NAME} is not a regular file")
    if not info.st_size:
        raise ValueError(f"{SETUP_NAME} is empty")
    if info.st_size > MAX_SETUP:
        raise ValueError(f"{SETUP_NAME} is too large")
    return path, info


def _plan(kit, notices, setup=None, *, portable_build=None):
    """Match the inputs to the allowlist. Return files, pins and catalog bytes."""
    top = _scan(kit)
    unknown = set(top) - KIT_EXTRAS - {"browser", "packages", "catalog.json"}
    if unknown:
        raise ValueError("Not a clean kit. Unexpected " + ", ".join(sorted(unknown)))
    for name, (_, info) in top.items():
        if stat.S_ISDIR(info.st_mode) != (name in ("browser", "packages")):
            raise ValueError(f"Unexpected kind of file at {name}")
    if not {"browser", "catalog.json"} <= set(top):
        raise ValueError("The kit needs a staged browser and catalog.json")

    catalog = _read(kit / "catalog.json", MAX_CATALOG)
    pins = _catalog(catalog)

    browser = _scan(kit / "browser")
    locales = browser.pop("locales", None)
    module_names = {f"{module}.dll" for module in MODULES}
    for name, (_, info) in browser.items():
        if not stat.S_ISREG(info.st_mode) or not RUNTIME.fullmatch(name) or name.lower() in module_names:
            raise ValueError(f"Unexpected {name} in the browser runtime")
    if REQUIRED - set(browser):
        raise ValueError("The browser runtime is missing " + ", ".join(sorted(REQUIRED - set(browser))))
    files = {f"browser/{name}": item for name, item in browser.items()}
    if locales:
        found = _files(kit / "browser" / "locales", lambda name: name.endswith(".pak"))
        files.update({f"browser/locales/{name}": item for name, item in found.items()})

    wanted = {f"{module}.dll" for module in MODULES if module in pins}
    modules = _files(kit / "packages", wanted.__contains__) if "packages" in top else {}
    if wanted - set(modules):
        raise ValueError("The kit is missing " + ", ".join(sorted(wanted - set(modules))))
    files.update({f"packages/{name}": item for name, item in modules.items()})

    texts = _files(notices, lambda name: name.endswith((".txt", ".html")))
    if not texts:
        raise ValueError("The package needs at least one notice")
    files.update({f"notices/{name}": item for name, item in texts.items()})

    if setup is not None:
        files[SETUP_ENTRY] = _setup(setup)

    expected = {"browser/wayfinch.dll": pins["base"],
                **{f"packages/{name}": pins[name[:-4]] for name in modules}}
    # Fail before the long copy. The packed bytes are checked again below.
    for path, pin in expected.items():
        if digest(files[path][0]) != pin:
            raise ValueError(f"{path} does not match the kit catalog")
    if "wayfinch.dll" in top and digest(kit / "wayfinch.dll") != pins["base"]:
        raise ValueError("The kit's wayfinch.dll does not match its catalog")
    if portable_build is not None and ("package_hashes.h" not in top or setup is not None):
        raise ValueError("A portable build needs its original header and cannot include Setup")
    if "package_hashes.h" in top:
        sizes = {name[:-4]: info.st_size for name, (_, info) in modules.items()}
        header = package_header(pins, sizes, portable_build)
        if _read(kit / "package_hashes.h", MAX_CATALOG).decode("utf-8", "replace").splitlines() != header:
            raise ValueError("package_hashes.h does not match the kit catalog")

    sizes = [info.st_size for _, info in files.values()]
    if min(sizes) == 0:
        raise ValueError("Refusing an empty file in the payload")
    # The catalog, manifest and signature are three more entries.
    if (max(sizes) > MAX_FILE or len(sizes) + 3 > MAX_ENTRIES
            or sum(sizes) + len(catalog) + MAX_MANIFEST + MAX_KEY > MAX_TOTAL):
        raise ValueError("The payload is too large for one package")
    return files, expected, catalog


def _is_x64(head):
    if len(head) < 0x40 or head[:2] != b"MZ":
        return False
    offset, = struct.unpack_from("<I", head, 0x3C)
    return head[offset:offset + 6] == b"PE\0\0\x64\x86"


def _state(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns


def _chunks(name, path, before):
    """Read one scanned file. Refuse it if it was swapped or edited since."""
    changed = ValueError(f"{name} changed while packing")
    with path.open("rb") as file:
        if _state(os.fstat(file.fileno())) != _state(before):
            raise changed
        size, first = 0, True
        while chunk := file.read(CHUNK):
            if first and name.endswith((".dll", ".exe")) and not _is_x64(chunk):
                raise ValueError(f"{name} is not an x64 Windows binary")
            first = False
            size += len(chunk)
            yield chunk
        if size != before.st_size or _state(os.fstat(file.fileno())) != _state(before):
            raise changed


def _entry(archive, name, chunks, size):
    """Stream one entry with fixed metadata. Return its SHA-256 and size."""
    info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
    info.compress_type = zipfile.ZIP_DEFLATED
    info.create_system = 0
    info.external_attr = 0x20
    info.file_size = size
    sha = hashlib.sha256()
    with archive.open(info, "w") as output:
        for chunk in chunks:
            sha.update(chunk)
            output.write(chunk)
    return {"path": name, "size": size, "sha256": sha.hexdigest()}


def _verify(package, public, manifest):
    """Read the finished archive back before giving it its final name."""
    if package.stat().st_size > MAX_PACKAGE:
        raise ValueError("The package is too large")
    records = json.loads(manifest)["files"]
    with zipfile.ZipFile(package) as archive:
        names = [record["path"] for record in records] + ["manifest.json", "manifest.sig"]
        if archive.namelist() != names or archive.read("manifest.json") != manifest:
            raise ValueError("The package did not verify")
        try:
            public.verify(archive.read("manifest.sig"), manifest, padding.PKCS1v15(), hashes.SHA256())
        except InvalidSignature as exc:
            raise ValueError("The package signature did not verify") from exc
        for record in records:
            with archive.open(record["path"]) as file:
                if (archive.getinfo(record["path"]).file_size != record["size"]
                        or hashlib.file_digest(file, "sha256").hexdigest() != record["sha256"]):
                    raise ValueError("The package did not verify")


class _Blob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def _dpapi(function, data):
    """Protect or unprotect bytes for the current Windows user, without prompts."""
    if os.name != "nt":
        raise ValueError("Development signing keys need Windows")
    call = getattr(ctypes.WinDLL("crypt32", use_last_error=True), function)
    call.argtypes = [ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.POINTER(_Blob), ctypes.c_void_p,
                     ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(_Blob)]
    call.restype = wintypes.BOOL
    free = ctypes.WinDLL("kernel32").LocalFree
    free.argtypes, free.restype = [ctypes.c_void_p], ctypes.c_void_p
    source = ctypes.create_string_buffer(data, len(data))
    entropy = ctypes.create_string_buffer(KEY_ENTROPY, len(KEY_ENTROPY))
    output = _Blob()
    try:
        if not call(_Blob(len(data), ctypes.addressof(source)), None,
                    _Blob(len(KEY_ENTROPY), ctypes.addressof(entropy)),
                    None, None, 1, ctypes.byref(output)):  # CRYPTPROTECT_UI_FORBIDDEN
            raise ValueError(f"Windows could not open or protect the key (error {ctypes.get_last_error()})")
        return ctypes.string_at(output.data, output.size)
    finally:
        ctypes.memset(source, 0, len(data))
        if output.data:
            ctypes.memset(output.data, 0, output.size)
            free(output.data)


def _key_path(path):
    path = Path(os.path.abspath(path))
    target = ROOT / "target"
    if path.parent.resolve() != path.parent or not path.is_relative_to(target) or path == target:
        raise ValueError("Keep the development key in the repository's ignored target folder")
    return path


def _load_key(path):
    path = _key_path(path)
    if not os.path.lexists(path):
        raise ValueError("There is no signing key here. Create a development key explicitly")
    data = _read(path, MAX_KEY)
    if not data.startswith(KEY_MAGIC):
        raise ValueError("Not a protected Wayfinch development key")
    key = serialization.load_der_private_key(_dpapi("CryptUnprotectData", data[len(KEY_MAGIC):]), None)
    if not isinstance(key, rsa.RSAPrivateKey) or key.key_size < KEY_BITS:
        raise ValueError(f"The signing key must be RSA with at least {KEY_BITS} bits")
    return key


def create_development_key(path: Path) -> None:
    """Create a key only this Windows user can open. Never replace a file."""
    path = _key_path(path)
    if os.path.lexists(path):
        raise FileExistsError(f"Refusing to replace {path.name}")
    key = rsa.generate_private_key(public_exponent=65537, key_size=KEY_BITS)
    data = KEY_MAGIC + _dpapi("CryptProtectData", key.private_bytes(
        serialization.Encoding.DER, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("xb") as file:
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    _load_key(path)


def write_public_key(key: Path, cs: Path) -> None:
    """Write the ReleaseKey class to compile into setup. Never swap an existing one."""
    public = _load_key(key).public_key().public_numbers()

    def encode(number):
        return base64.b64encode(number.to_bytes((number.bit_length() + 7) // 8, "big")).decode("ascii")

    source = ("// SPDX-License-Identifier: MPL-2.0\n"
              "// Generated by windows/release_package.py. Public key only.\n"
              "namespace Wayfinch.Setup\n{\n"
              "    internal static class ReleaseKey\n    {\n"
              f'        internal const string Modulus = "{encode(public.n)}";\n'
              f'        internal const string Exponent = "{encode(public.e)}";\n'
              "    }\n}\n").encode("ascii")
    cs = Path(cs)
    try:
        with cs.open("xb") as file:
            file.write(source)
    except FileExistsError:
        if _read(cs, MAX_KEY) != source:
            raise ValueError(f"{cs.name} already holds something else. Remove it to change the trusted key") from None


def write_package(kit: Path, notices: Path, key: Path, output: Path, build: int, version: str,
                  *, setup: Path | None = None) -> None:
    """Write a signed package from a clean kit. Never replace an existing one.

    `setup` is the freshly compiled maintenance program. Only the build
    coordinator passes it. The kit can never supply one.
    """
    if type(build) is not int or not 0 < build < 1 << 31:
        raise ValueError("The build must be a positive 32-bit integer")
    if (not isinstance(version, str) or not re.fullmatch(r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){3}", version)
            or any(int(part) > 65535 for part in version.split("."))):
        raise ValueError("The version must be four numbers from 0 to 65535, such as 0.1.0.1")
    kit, notices, key, output = (Path(os.path.abspath(path)) for path in (kit, notices, key, output))
    for path in (key, output):
        if any(path.resolve().is_relative_to(source.resolve()) for source in (kit, notices)):
            raise ValueError("Keep the key and the output outside the kit and notices")
    if setup is not None:
        setup = Path(os.path.abspath(setup))
        if any(setup.resolve().is_relative_to(source.resolve()) for source in (kit, notices)):
            raise ValueError("Keep the maintenance program outside the kit and notices")
    if output.suffix != ".wfu":
        raise ValueError("The package name must end in .wfu")
    if os.path.lexists(output):
        raise FileExistsError(f"Refusing to replace {output.name}")

    private = _load_key(key)
    files, expected, catalog = _plan(kit, notices, setup)
    _write_archive(files, expected, catalog, private, output, build, version)


def _write_archive(files, expected, catalog, private, output, build, version):
    """Write and recheck an already planned payload. Callers own the input allowlist."""
    if os.path.lexists(output):
        raise FileExistsError(f"Refusing to replace {output.name}")
    handle, name = tempfile.mkstemp(prefix=".wayfinch-", suffix=".partial", dir=output.parent)
    partial = Path(name)
    try:
        with os.fdopen(handle, "w+b") as file:
            with zipfile.ZipFile(file, "w") as archive:
                records = []
                for path in sorted([*files, "catalog.json"]):
                    if path == "catalog.json":
                        record = _entry(archive, path, [catalog], len(catalog))
                    else:
                        source, info = files[path]
                        record = _entry(archive, path, _chunks(path, source, info), info.st_size)
                    if record["sha256"] != expected.get(path, record["sha256"]):
                        raise ValueError(f"{path} does not match the kit catalog")
                    records.append(record)
                # Sign the digests of the bytes just packed, not of an earlier read.
                manifest = json.dumps({"schema": 1, "product": PRODUCT, "platform": PLATFORM, "build": build,
                                       "version": version, "files": records}, separators=(",", ":")).encode("ascii")
                if len(manifest) > MAX_MANIFEST:
                    raise ValueError("The manifest is too large")
                signature = private.sign(manifest, padding.PKCS1v15(), hashes.SHA256())
                _entry(archive, "manifest.json", [manifest], len(manifest))
                _entry(archive, "manifest.sig", [signature], len(signature))
            file.flush()
            os.fsync(file.fileno())
        _verify(partial, private.public_key(), manifest)
        # On Windows this refuses an existing destination, even one made meanwhile.
        os.rename(partial, output)
        return manifest
    finally:
        partial.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    command = commands.add_parser("create-key", help="Create a development key for this Windows user")
    command.add_argument("key", type=Path)
    command = commands.add_parser("public-key", help="Write the ReleaseKey class for setup")
    command.add_argument("key", type=Path)
    command.add_argument("cs", type=Path)
    command = commands.add_parser("package", help="Write a signed package")
    for name in ("kit", "notices", "key", "output"):
        command.add_argument(name, type=Path)
    command.add_argument("--build", type=int, required=True)
    command.add_argument("--version", required=True)
    args = parser.parse_args()
    try:
        if args.command == "create-key":
            create_development_key(args.key)
        elif args.command == "public-key":
            write_public_key(args.key, args.cs)
        else:
            write_package(args.kit, args.notices, args.key, args.output, args.build, args.version)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
