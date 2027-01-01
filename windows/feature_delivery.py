# SPDX-License-Identifier: MPL-2.0
"""Build or stage a signed, offline, portable Windows development test.

Each build is an independent exercise with new in-memory keys. The person
staging a copy must get the public root digest from the builder separately.
Never use these commands to install or update a Windows preview.
"""

import argparse
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import mmap
import os
from pathlib import Path
import re
import stat
import tempfile
import zipfile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa

import distribution_notices
import packages
import release_package as pack
import static_runtime


def _contract():
    path = packages.ROOT / "contracts" / "releases" / "releases.py"
    spec = importlib.util.spec_from_file_location("wayfinch_release_contract", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


release = _contract()
IDENTITY = {"channel": "development", "product": pack.PRODUCT, "platform": pack.PLATFORM}
MAX_CORE = 640 << 20
MAX_PAYLOAD = 1 << 30
MARKER = re.compile(rb'^#define WAYFINCH_PORTABLE_CATALOG "Wayfinch\.Portable\.1\.([1-9][0-9]{0,4})\.[0-9a-f]{64}"\r?$',
                    re.MULTILINE)


def _public(key):
    pem = key.public_key().public_bytes(serialization.Encoding.PEM,
                                        serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii")
    kind, scheme = ("rsa", "rsa-pkcs1v15-sha256") if isinstance(key, rsa.RSAPrivateKey) else (
        "ecdsa", "ecdsa-sha2-nistp256")
    return {"keytype": kind, "scheme": scheme, "keyval": {"public": pem}}


def _pin(size, digest):
    return {"length": size, "hashes": {"sha256": digest}}


class DevelopmentMetadata:
    """Issue consecutive snapshots for one test. Private keys stay in memory."""

    def __init__(self, now, package_keys):
        self.now = now
        self.version = 0
        self.keys = {name: ec.generate_private_key(ec.SECP256R1())
                     for name in ("root", "targets", "snapshot", "timestamp")}
        public = {role: _public(key) for role, key in self.keys.items()}
        self.ids = {role: release.key_id(key) for role, key in public.items()}
        self.root = self._sign("root", 1, consistent_snapshot=True,
                               keys={self.ids[role]: key for role, key in public.items()},
                               roles={role: {"keyids": [key], "threshold": 1} for role, key in self.ids.items()},
                               wayfinch={**IDENTITY, "package_keys": {release.key_id(k): k for k in package_keys}})

    def _sign(self, role, version, **fields):
        expiry = self.now + timedelta(days={"root": 30, "targets": 14, "snapshot": 7, "timestamp": 2}[role])
        signed = {"_type": role, "spec_version": "1.0.34", "version": version,
                  "expires": expiry.strftime("%Y-%m-%dT%H:%M:%SZ"), **fields}
        signature = self.keys[role].sign(release.signed_bytes(signed), ec.ECDSA(hashes.SHA256()))
        return release.encode({"signed": signed, "signatures": [{"keyid": self.ids[role], "sig": signature.hex()}]})

    def issue(self, targets, description, *, rollout=100, paused_through=0):
        self.version += 1
        version = self.version

        def ref(data):
            return {"version": version, **_pin(len(data), release.digest(data))}

        channel = {"channel": IDENTITY["channel"]}
        listing = self._sign("targets", version, targets=targets, wayfinch={
            **channel, "releases": [{"schema": 1, "target": description}], "rollout": rollout,
            "restore_floor": 1, "withdrawn_modules": []})
        snapshot = self._sign("snapshot", version, wayfinch=channel, meta={"targets.json": ref(listing)})
        stamp = self._sign("timestamp", version, wayfinch={**channel, "paused_through": paused_through},
                           meta={"snapshot.json": ref(snapshot)})
        return {f"{version}.targets.json": listing, f"{version}.snapshot.json": snapshot, "timestamp.json": stamp}


def _metadata(folder, now, package_key, targets, description):
    signer = DevelopmentMetadata(now, [package_key])
    files = signer.issue(targets, description)
    files.update({"1.root.json": signer.root, "targets.json": files["1.targets.json"]})
    folder.mkdir()
    for name, data in files.items():
        (folder / name).write_bytes(data)
    return signer.root


def _check_host(path, marker):
    with path.open("rb") as file, mmap.mmap(file.fileno(), 0, access=mmap.ACCESS_READ) as image:
        if image.find(marker.encode("ascii")) < 0:
            raise ValueError("The compiled host and portable catalog differ. Rebuild the browser.")


def _check_files(names, pins):
    # A portable core is exactly the optimized runtime, one catalog and text
    # notices. Reject executable extras even when listed in a signed manifest.
    runtime = {name.removeprefix("browser/") for name in names if name.startswith("browser/")}
    extra = runtime - static_runtime.FILES
    if not static_runtime.FILES <= runtime or len(extra) != 1 or not static_runtime.MANIFEST.fullmatch(next(iter(extra))):
        raise ValueError("Expected the optimized Windows runtime")
    notices = {name for name in names if name.startswith("notices/")}
    required = {"notices/release-check.txt", "notices/wayfinch-license.txt",
                *(f"notices/{name}-notices.txt" for name in pins)}
    if not required <= notices:
        raise ValueError("Missing core or optional feature notices")
    for path in notices:
        name = path.removeprefix("notices/")
        if not pack.NAME.fullmatch(name) or pack.DEVICE.fullmatch(name) or not name.endswith((".txt", ".html")):
            raise ValueError("Unexpected notice name")
    if set(names) != notices | {"catalog.json"} | {"browser/" + name for name in runtime}:
        raise ValueError("Unexpected file in the core download")


def _publish(kit, notices, output, now):
    match = MARKER.search(pack._read(kit / "package_hashes.h", pack.MAX_CATALOG))
    if not match:
        raise ValueError("Build the portable test host first with --portable-build")
    number = int(match[1])
    files, expected, catalog = pack._plan(kit, notices, portable_build=number)
    pins = pack._catalog(catalog)
    sizes = {name: files[f"packages/{name}.dll"][1].st_size for name in packages.MODULES if name in pins}
    entries = packages.portable_entries(number, pins, sizes)
    _check_host(kit / "browser/chrome.dll", packages.portable_id(number, pins, sizes))

    prefix = f"releases/{number}/"
    repository = output / "repository"
    targets = {}

    def target(name, size, digest):
        targets[name] = _pin(size, digest)
        path = repository / release.target_file(name, digest)
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    modules = []
    for entry in entries:
        name = entry["id"] + ".dll"
        item = files.pop("packages/" + name)
        data = b"".join(pack._chunks(name, *item))
        if release.digest(data) != entry["sha256"]:
            raise ValueError(f"Changed package {name}")
        target(prefix + name, len(data), entry["sha256"]).write_bytes(data)
        modules.append({"entry": entry, "target": prefix + name})

    _check_files({*files, "catalog.json"}, pins)
    version = f"0.1.0.{number}"
    key = rsa.generate_private_key(public_exponent=65537, key_size=pack.KEY_BITS)
    public = _public(key)
    core = output / "core.wfc"
    manifest = pack._write_archive(files, expected, catalog, key, core, number, version)
    name = prefix + core.name
    size, digest = core.stat().st_size, packages.digest(core)
    if size > MAX_CORE:
        raise ValueError("Portable core exceeds the test limit")
    core.rename(target(name, size, digest))
    description = release.encode({
        **IDENTITY, "schema": 1, "version": version, "build": number, "profile_floor": number,
        "urgency": "routine", "modules": modules,
        "package": {"target": name, "size": size, "sha256": digest,
                    "manifest_sha256": release.digest(manifest), "signed_by": release.key_id(public)}})
    target(prefix + "release.json", len(description), release.digest(description)).write_bytes(description)
    root = _metadata(repository / "metadata", now, public, targets, prefix + "release.json")
    (output / "trusted-root.json").write_bytes(root)
    # Publication checks every target. Staging below reads only the selection.
    client = {**IDENTITY, "root": root, "trusted": {}, "modules": {}, "withdrawn_modules": [],
              "high_water": 0, "installed": 0, "restore_floor": 0, "profile_floor": 0, "paused_through": 0}
    result = release.check_publication(release.reader(repository), client, now)
    if result["result"] != "publishable":
        raise ValueError(f"Offline test failed publication checks: {result['code']}")
    return release.digest(root)


def _destination(source, output):
    if os.path.lexists(output):
        raise FileExistsError(f"Refusing to replace {output.name}")
    if output.resolve().is_relative_to(source.resolve()):
        raise ValueError("Keep the output outside the input directory")
    pack._lstat(source)
    pack._lstat(output.parent)


def build(kit, output):
    _destination(kit, output)
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        work = Path(temp)
        notices = work / "notices"
        distribution_notices.write_notices(kit, notices, portable=True)
        staged = work / "bundle"
        staged.mkdir()
        trust = _publish(kit, notices, staged, datetime.now(timezone.utc))
        staged.rename(output)
    return trust


def _extract(core, records, modules, description, staged):
    if len(records) > pack.MAX_ENTRIES or sum(record["size"] for record in records) > MAX_PAYLOAD:
        raise ValueError("Portable payload too large")
    files = {record["path"]: record for record in records}
    with zipfile.ZipFile(io.BytesIO(core)) as archive:
        if archive.namelist() != [*files, "manifest.json", "manifest.sig"]:
            raise ValueError("Core contents differ from manifest")
        if "catalog.json" not in files or archive.getinfo("catalog.json").file_size > pack.MAX_CATALOG:
            raise ValueError("Missing or oversized catalog")
        pins = pack._catalog(archive.read("catalog.json"))
        _check_files(files, pins)
        supported, problems = release.module_contract.supported(description)
        sizes = {name: item["entry"]["size"] for name, item in supported.items()}
        number = description["build"]
        if problems or set(pins) != {"base", *supported} or files["browser/wayfinch.dll"]["sha256"] != pins["base"]:
            raise ValueError("Release and host catalog disagree")
        for entry in packages.portable_entries(number, pins, sizes):
            if supported[entry["id"]]["entry"] != entry:
                raise ValueError("Wrong module for this portable build")
        browser = staged / "browser"
        browser.mkdir()
        packages._configure_app_container(browser)
        for name, record in files.items():
            info = archive.getinfo(name)
            if info.file_size != record["size"] or not 0 < info.file_size <= pack.MAX_FILE:
                raise ValueError(f"Invalid file length for {name}")
            path = staged / name
            path.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(info) as source, path.open("xb") as dest:
                digest = hashlib.sha256()
                while chunk := source.read(pack.CHUNK):
                    digest.update(chunk)
                    dest.write(chunk)
                if dest.tell() != record["size"] or digest.hexdigest() != record["sha256"]:
                    raise ValueError(f"Invalid contents for {name}")
    _check_host(browser / "chrome.dll", packages.portable_id(number, pins, sizes))
    for name, data in modules.items():
        (staged / "packages").mkdir(exist_ok=True)
        (staged / "packages" / f"{name}.dll").write_bytes(data)


def read_bundle(bundle, trust, selected, now):
    """Read the chosen signed files. The core still needs _extract's content checks."""
    pack._lstat(bundle)
    root = pack._read(bundle / "trusted-root.json", release.LIMITS["root"])
    if release.digest(root) != trust:
        raise ValueError("Wrong trust root for this test")
    transfers = {"trusted-root.json": len(root)}

    def read(name, limit):
        path = bundle / "repository"
        pack._lstat(path)
        try:
            for part in name.split("/"):
                # Consistent snapshot names carry a 64-hex prefix.
                if (not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9._-]{0,159}", part)
                        or part.endswith(".") or pack.DEVICE.fullmatch(part)):
                    raise ValueError("Invalid repository path")
                path /= part
                info = pack._lstat(path)
        except FileNotFoundError:
            return None
        if not stat.S_ISREG(info.st_mode) or info.st_size > min(limit, MAX_CORE):
            raise ValueError("Invalid repository file")
        data = pack._read(path, min(limit, MAX_CORE))
        transfers[name] = len(data)
        return data

    payload = release.open_portable(read, IDENTITY, root, now, selected)
    return root, payload, transfers


def verify_and_stage(bundle, output, trust, selected):
    """Return the authenticated release description and bytes read for this copy."""
    _destination(bundle, output)
    _, (description, core, records, modules), transfers = read_bundle(
        bundle, trust, selected, datetime.now(timezone.utc))
    with tempfile.TemporaryDirectory(dir=output.parent) as temp:
        staged = Path(temp) / "copy"
        staged.mkdir()
        _extract(core, records, modules, description, staged)
        staged.rename(output)
    return description, transfers


def stage(bundle, output, trust, selected=()):
    return verify_and_stage(bundle, output, trust, selected)[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    make = commands.add_parser("build", help="Create a new local test repository and print its trust root digest")
    make.add_argument("kit", type=Path)
    make.add_argument("output", type=Path)
    copy = commands.add_parser("stage", help="Verify and unpack only the requested files in a fresh directory")
    copy.add_argument("bundle", type=Path)
    copy.add_argument("output", type=Path)
    copy.add_argument("--trust", required=True, help="Root SHA-256 obtained independently from the builder")
    copy.add_argument("--include", choices=packages.MODULES, nargs="+", default=[])
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Use the Windows test machine")
    try:
        if args.action == "build":
            print(build(args.kit, args.output))
        else:
            for name, size in stage(args.bundle, args.output, args.trust, args.include).items():
                print(f"{size:>12,}  {name}")
    except (ValueError, OSError, zipfile.BadZipFile, distribution_notices.NoticeError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
