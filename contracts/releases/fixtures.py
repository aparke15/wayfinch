# SPDX-License-Identifier: MPL-2.0
"""Write signed accepted and refused cases for the update server, client and Setup.

Every run makes new keys and discards the private ones. Folders contain public
keys and synthetic files only, never a working browser package.
"""

import argparse
import copy
import functools
import io
import json
from pathlib import Path
import shutil
import tempfile
import zipfile

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa

import releases

NOW = "2027-03-01T12:00:00Z"
CASES = json.loads((releases.HERE / "cases.json").read_text("utf-8"))["cases"]
MODULES = {name: f"Synthetic {name} module for build 12. Not a real DLL.\n".encode() for name in ("blocking", "recall")}
KEYS = {"root": ["root-a", "root-b", "root-c"], "targets": ["targets-a"], "snapshot": ["online-a"],
        "timestamp": ["online-a"], "package": ["package-a"]}
EXPIRES = {"root": "2028-02-01T00:00:00Z", "targets": "2027-05-01T00:00:00Z",
           "snapshot": "2027-03-12T00:00:00Z", "timestamp": "2027-03-07T00:00:00Z"}
ZERO = "0" * 64


@functools.lru_cache(maxsize=None)
def private(name):
    """Make a key the first time a case names it. Keep it in memory only."""
    if name.startswith("package"):
        return rsa.generate_private_key(public_exponent=65537, key_size=3072)
    return ec.generate_private_key(ec.SECP256R1())


@functools.lru_cache(maxsize=None)
def public_pem(name):
    return private(name).public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode("ascii")


def public(name):
    kind, scheme = ("rsa", "rsa-pkcs1v15-sha256") if name.startswith("package") else ("ecdsa", "ecdsa-sha2-nistp256")
    return {"keytype": kind, "scheme": scheme, "keyval": {"public": public_pem(name)}}


def key_id(name):
    return releases.key_id(public(name))


def _resolve(value):
    """Replace @module-name with that module's hash and any other @name with a key ID."""
    if isinstance(value, list):
        return [_resolve(item) for item in value]
    if not isinstance(value, str) or not value.startswith("@"):
        return value
    if value.startswith("@module-"):
        return releases.digest(MODULES[value.removeprefix("@module-")])
    return key_id(value[1:])


def edit(document, changes):
    """Set values by JSON Pointer. null removes one."""
    for pointer, value in changes.items():
        *parents, last = (part.replace("~1", "/").replace("~0", "~") for part in pointer[1:].split("/"))
        item = document
        for part in parents:
            item = item[int(part) if isinstance(item, list) else part]
        last = int(last) if isinstance(item, list) else last
        if value is None:
            del item[last]
        elif isinstance(item, list) and last == len(item):
            item.append(_resolve(value))
        else:
            item[last] = _resolve(value)


def envelope(signed, signers):
    message = releases.signed_bytes(signed)
    return releases.encode({"signed": signed, "signatures": [
        {"keyid": key_id(name), "sig": private(name).sign(message, ec.ECDSA(hashes.SHA256())).hex()}
        for name in signers]})


def pin(raw, version=None):
    entry = {"length": len(raw), "hashes": {"sha256": releases.digest(raw)}}
    return entry if version is None else {"version": version, **entry}


def _roots(case):
    """Return every root version. The first is the one the client already trusts."""
    result, keys, signers = [], KEYS, []
    changes = [{"edit": case.get("edit", {}).get("root", {})}, *case.get("roots", [])]
    for version, change in enumerate(changes, 1):
        keys = {**keys, **change.get("keys", {})}
        signed = {
            "_type": "root", "spec_version": "1.0.34", "version": version, "expires": EXPIRES["root"],
            "consistent_snapshot": True,
            "keys": {key_id(name): public(name) for role in keys if role != "package" for name in keys[role]},
            "roles": {role: {"keyids": [key_id(name) for name in keys[role]], "threshold": 2 if role == "root" else 1}
                      for role in keys if role != "package"},
            "wayfinch": {"channel": "beta", "product": "Wayfinch.Beta", "platform": "windows-x64",
                         "package_keys": {key_id(name): public(name) for name in keys["package"]}},
        }
        edit(signed, change.get("edit", {}))
        # A new root needs approval from the previous root keys and its own.
        signers = change.get("sign", list(dict.fromkeys([*signers, *keys["root"]])))
        result.append(envelope(signed, signers))
        signers = keys["root"]
    return result


def _package(case, release):
    manifest = {"schema": 1, "product": release["product"], "platform": release["platform"],
                "build": release["build"], "version": release["version"], "files": []}
    included = {f"packages/{module}.dll": MODULES[module] for module in case.get("include", [])}
    manifest["files"] = [{"path": path, "size": len(data), "sha256": releases.digest(data)}
                         for path, data in included.items()]
    edit(manifest, case.get("edit", {}).get("manifest", {}))
    manifest = releases.encode(manifest)
    name = case.get("sign", {}).get("package", ["package-a"])[0]
    signature = private(name).sign(manifest, padding.PKCS1v15(), hashes.SHA256())
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as archive:
        for path, data in (*included.items(), ("manifest.json", manifest), ("manifest.sig", signature)):
            archive.writestr(zipfile.ZipInfo(path, (1980, 1, 1, 0, 0, 0)), data)
    return output.getvalue(), manifest, key_id(name)


def write_case(name, case, folder):
    """Write one case. Each layer pins the finished layer below it."""
    edits, sign = case.get("edit", {}), case.get("sign", {})
    trigger, check = case.get("trigger", "automatic"), case.get("check", "update")
    roots = _roots(case)

    release = json.loads((releases.HERE / "examples" / "release.json").read_text("utf-8"))
    package, manifest, signer = _package(case, release)
    release["package"].update(size=len(package), sha256=releases.digest(package),
                              manifest_sha256=releases.digest(manifest), signed_by=signer)
    for item in release["modules"]:
        data = MODULES[item["entry"]["id"]]
        item["entry"].update(size=len(data), sha256=releases.digest(data))
    files = {release["package"]["target"]: package,
             **{item["target"]: MODULES[item["entry"]["id"]] for item in release["modules"]}}
    edit(release, edits.get("release", {}))
    release_target = "releases/12/release.json"
    files[release_target] = json.dumps(release, indent=2).encode("ascii") + b"\n"

    def role(kind, version, **fields):
        signed = {"_type": kind, "spec_version": "1.0.34", "version": version, "expires": EXPIRES[kind], **fields}
        edit(signed, edits.get(kind, {}))
        return signed, envelope(signed, sign.get(kind, KEYS[kind]))

    targets, targets_raw = role("targets", 10, targets={path: pin(data) for path, data in files.items()}, wayfinch={
        "channel": "beta", "releases": [{"schema": 1, "target": release_target}], "rollout": 100, "restore_floor": 10,
        "withdrawn_modules": []})
    snapshot, snapshot_raw = role("snapshot", 20, wayfinch={"channel": "beta"},
                                  meta={"targets.json": pin(targets_raw, targets["version"])})
    timestamp, timestamp_raw = role("timestamp", 40, wayfinch={"channel": "beta", "paused_through": 0},
                                    meta={"snapshot.json": pin(snapshot_raw, snapshot["version"])})

    output = {f"metadata/{version}.root.json": raw for version, raw in enumerate(roots, 1)}
    if trigger == "file":
        output["metadata/targets.json"] = targets_raw
    else:
        output["metadata/timestamp.json"] = timestamp_raw
        output[f"metadata/{snapshot['version']}.snapshot.json"] = snapshot_raw
        output[f"metadata/{targets['version']}.targets.json"] = targets_raw
    for path, data in files.items():
        output[releases.target_file(path, releases.digest(data))] = data

    def find(ending):
        return next(path for path in output if path.endswith(ending))

    # Damage comes last, after everything was signed and pinned.
    for ending, change in case.get("tamper", {}).items():
        path = find(ending)
        if change == "flip":
            output[path] = output[path][:-1] + bytes([output[path][-1] ^ 1])
        else:
            old, new = (text.encode("ascii") for text in change)
            if output[path].count(old) != 1:
                raise ValueError(f"{name}: expected {change[0]!r} once in {ending}")
            output[path] = output[path].replace(old, new)
    for ending in case.get("omit", []):
        del output[find(ending)]

    client = {
        "channel": "beta", "product": "Wayfinch.Beta", "platform": "windows-x64",
        "installed": 11, "high_water": 11, "high_mark": ZERO, "restore_floor": 9, "profile_floor": 11,
        "paused_through": 0, "rollout_seed": "00000000000000000000000000000001",
        "trusted": {"timestamp": {"version": 39, "sha256": ZERO}, "snapshot": 19, "targets": 9},
        # Recall did not change in this release. Request blocking did.
        "modules": {"blocking": ZERO, "recall": releases.digest(MODULES["recall"])},
        "withdrawn_modules": [],
        **copy.deepcopy(case.get("client", {})),
    }
    client["withdrawn_modules"] = _resolve(client["withdrawn_modules"])
    if client["high_mark"] == "@manifest":
        client["high_mark"] = releases.digest(manifest)
    if client["trusted"].get("timestamp", {}).get("sha256") == "@timestamp":
        client["trusted"]["timestamp"]["sha256"] = releases.digest(timestamp_raw)

    record = {"name": name, "why": case["why"], "check": check, "trigger": trigger, "now": case.get("now", NOW),
              "client": client, "other_keys": [public_pem(key) for key in case.get("other_keys", [])],
              "expect": case["expect"], "expect_state": case.get("expect_state", {})}
    for path, data in output.items():
        path = folder / "repository" / path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (folder / "trusted-root.json").write_bytes(roots[0])
    if check in ("restore", "publication"):
        previous = copy.deepcopy(release)
        edit(previous, {"/build": 11, "/version": "0.2.0.11", **case.get("previous", {})})
        (folder / "previous.json").write_text(json.dumps(previous, indent=2) + "\n", "ascii", newline="\n")
    (folder / "case.json").write_text(json.dumps(record, indent=2) + "\n", "ascii", newline="\n")


def write_all(output):
    """Create a new folder with one subfolder for each case. Never replace one."""
    output = Path(output).absolute()
    if output.exists():
        raise ValueError(f"{output.name} already exists. Choose a new folder")
    output.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".releases-", dir=output.parent))
    try:
        for name, case in CASES.items():
            write_case(name, case, staging / name)
        staging.rename(output)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New folder, for example target/release-fixtures")
    try:
        output = write_all(parser.parse_args().output)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")
    print(f"Wrote {len(CASES)} cases to {output.name}. The private keys were discarded.")


if __name__ == "__main__":
    main()
