# SPDX-License-Identifier: MPL-2.0
"""Reference checks for Wayfinch release metadata. See docs/update-policy.md.

This defines the expected decisions for the server, client and Setup. It is not
shipped. It downloads nothing and changes no installation.
"""

import argparse
import copy
from datetime import datetime, timedelta, timezone
import hashlib
import importlib.util
import io
import json
from pathlib import Path, PurePosixPath
import re
import zipfile

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, padding, rsa

HERE = Path(__file__).resolve().parent
LIMITS = {"root": 64 << 10, "timestamp": 16 << 10, "snapshot": 64 << 10, "targets": 512 << 10}
MAX_RELEASE = 256 << 10
MAX_MANIFEST = 4 << 20
MAX_ROOTS = 64
MAX_DEPTH = 10
RELEASE_SCHEMAS = (1,)
IDENTITY = ("channel", "product", "platform")
MODULE_SCHEMA = "../modules/schema.json"


def _load_module_contract():
    """Use the module contract itself, so there is no second copy of its rules."""
    spec = importlib.util.spec_from_file_location("wayfinch_module_contract", HERE.parent / "modules" / "validate.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


module_contract = _load_module_contract()


class Refused(ValueError):
    """A stable code for programs, and a reason for people."""

    def __init__(self, code, reason=""):
        super().__init__(f"{code}: {reason}" if reason else code)
        self.code = code


def digest(data):
    return hashlib.sha256(data).hexdigest()


# --- Strict JSON and a small, closed subset of JSON Schema ---


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate name")
    return result


def _integer(text):
    if text.startswith("-") or len(text) > 16 or int(text) >= 1 << 53:
        raise ValueError("number out of range")
    return int(text)


def _refuse(_):
    raise ValueError("only whole numbers are allowed")


def _check_values(value, depth=1):
    if value is None or depth > MAX_DEPTH:
        raise ValueError("null or too much nesting")
    for item in value.values() if isinstance(value, dict) else value if isinstance(value, list) else ():
        _check_values(item, depth + 1)


def parse(data):
    """Read an object of ASCII text, whole numbers, booleans, arrays and objects."""
    if re.search(rb"[^\t\n\r -~]|\\[^n]", data):
        raise ValueError("unexpected character or escape")
    try:
        value = json.loads(data, object_pairs_hook=_unique, parse_int=_integer,
                           parse_float=_refuse, parse_constant=_refuse)
        _check_values(value)
    except RecursionError as exc:
        raise ValueError("too much nesting") from exc
    if not isinstance(value, dict):
        raise ValueError("expected an object")
    return value


def encode(value):
    """The only accepted spelling of a metadata file."""
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode("ascii")


def signed_bytes(value):
    """TUF canonical JSON. For our values only the newline differs from the file."""
    return encode(value).replace(b"\\n", b"\n")


SCHEMAS = {name: json.loads((HERE / f"{name}.schema.json").read_text("utf-8")) for name in ("release", "metadata")}
CHANNELS = json.loads((HERE / "channels.json").read_text("utf-8"))
_KEYWORDS = {"$ref", "type", "const", "enum", "pattern", "maxLength", "minimum", "maximum", "minItems", "maxItems",
             "uniqueItems", "items", "required", "properties", "additionalProperties", "propertyNames",
             "$schema", "$comment", "$defs", "title", "description"}
_TYPES = {"object": dict, "array": list, "string": str, "integer": int, "boolean": bool}


def _same(left, right):
    return type(left) is type(right) and left == right


def conforms(value, rule, root, where="value"):
    """Raise ValueError unless value matches the schema. Refuse unknown keywords."""
    def need(condition):
        if not condition:
            raise ValueError(f"{where} is not allowed")

    if isinstance(rule, bool):
        return need(rule)
    if set(rule) - _KEYWORDS:
        raise TypeError(f"Unsupported schema keywords {set(rule) - _KEYWORDS}")
    if "$ref" in rule:
        file, name = rule["$ref"].split("#/$defs/")
        # Only the module contract may be referred to from another file.
        other = {"": root, MODULE_SCHEMA: {"$defs": module_contract.SCHEMA}}[file]
        conforms(value, other["$defs"][name], other, where)
    if "type" in rule:
        need(type(value) is _TYPES[rule["type"]])
    need("const" not in rule or _same(value, rule["const"]))
    need("enum" not in rule or any(_same(value, item) for item in rule["enum"]))
    if isinstance(value, str):
        # Python's $ also matches before a final newline. JSON Schema's does not.
        need(re.search(re.sub(r"\$$", r"\\Z", rule.get("pattern", "")), value))
        need(len(value) <= rule.get("maxLength", len(value)))
    elif type(value) is int:
        need(rule.get("minimum", value) <= value <= rule.get("maximum", value))
    elif isinstance(value, list):
        need(rule.get("minItems", 0) <= len(value) <= rule.get("maxItems", len(value)))
        need(not rule.get("uniqueItems") or len({encode(item) for item in value}) == len(value))
        for index, item in enumerate(value):
            conforms(item, rule.get("items", True), root, f"{where}[{index}]")
    elif isinstance(value, dict):
        for name in rule.get("required", ()):
            if name not in value:
                raise ValueError(f"{where} is missing {name}")
        properties = rule.get("properties", {})
        for name, item in value.items():
            conforms(name, rule.get("propertyNames", True), root, f"a name in {where}")
            conforms(item, properties.get(name, rule.get("additionalProperties", True)), root, f"{where}.{name}")


def _checked(code, value, schema, definition=None):
    root = SCHEMAS[schema]
    try:
        conforms(value, root["$defs"][definition] if definition else root, root)
    except ValueError as exc:
        raise Refused(code, str(exc)) from exc


def moment(text):
    return datetime.strptime(text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)


# --- Signed metadata ---


def key_id(key):
    return digest(signed_bytes(key))


def _envelope(raw, role):
    if len(raw) > LIMITS[role]:
        raise Refused(f"{role}-invalid", "too large")
    try:
        document = parse(raw)
        if encode(document) != raw:
            raise ValueError("not in canonical form")
    except ValueError as exc:
        raise Refused(f"{role}-invalid", str(exc)) from exc
    _checked(f"{role}-invalid", document, "metadata", "envelope")
    ids = [item["keyid"] for item in document["signatures"]]
    if len(set(ids)) != len(ids):
        raise Refused(f"{role}-invalid", "a key signed twice")
    return document


def _require_threshold(document, role, root):
    """Count each authorized key once. Ignore unknown keys and bad signatures."""
    rule, message, valid = root["roles"][role], signed_bytes(document["signed"]), 0
    for item in document["signatures"]:
        if item["keyid"] not in rule["keyids"]:
            continue
        key = serialization.load_pem_public_key(root["keys"][item["keyid"]]["keyval"]["public"].encode())
        try:
            key.verify(bytes.fromhex(item["sig"]), message, ec.ECDSA(hashes.SHA256()))
            valid += 1
        except InvalidSignature:
            pass
    if valid < rule["threshold"]:
        raise Refused(f"{role}-signature", f"{valid} of {rule['threshold']} signatures")


def _contents(document, role, client):
    signed = document["signed"]
    _checked(f"{role}-invalid", signed, "metadata", role)
    try:
        moment(signed["expires"])
    except ValueError as exc:
        raise Refused(f"{role}-invalid", "impossible expiry") from exc
    names = IDENTITY if role == "root" else ("channel",)
    if any(signed["wayfinch"][name] != client[name] for name in names):
        raise Refused(f"{role}-channel", "meant for another channel, product or platform")
    return signed


def _root_contents(document, client):
    root = _contents(document, "root", client)
    package_keys = root["wayfinch"]["package_keys"]
    for keys, kind in ((root["keys"], ec.EllipticCurvePublicKey), (package_keys, rsa.RSAPublicKey)):
        for name, key in keys.items():
            try:
                public = serialization.load_pem_public_key(key["keyval"]["public"].encode())
            except ValueError as exc:
                raise Refused("root-invalid", "unreadable key") from exc
            strong = isinstance(public, kind) and (
                public.key_size >= 3072 if kind is rsa.RSAPublicKey else isinstance(public.curve, ec.SECP256R1))
            if not strong or key_id(key) != name:
                raise Refused("root-invalid", "unsuitable key or wrong key ID")
    for rule in root["roles"].values():
        if rule["threshold"] > len(rule["keyids"]) or not set(rule["keyids"]) <= set(root["keys"]):
            raise Refused("root-invalid", "a role can never be satisfied")
    return root


def load_root(raw, client):
    """Read the compiled-in or saved root. Its origin is trusted, its form is not."""
    document = _envelope(raw, "root")
    root = _root_contents(document, client)
    _require_threshold(document, "root", root)
    return root


def _require_fresh(signed, role, now):
    if moment(signed["expires"]) <= now:
        raise Refused(f"{role}-expired")


def _update_root(read, client, now):
    root = load_root(client["root"], client)
    for _ in range(MAX_ROOTS):
        raw = read(f"metadata/{root['version'] + 1}.root.json", LIMITS["root"])
        if raw is None:
            break
        document = _envelope(raw, "root")
        _require_threshold(document, "root", root)
        new = _root_contents(document, client)
        _require_threshold(document, "root", new)
        if new["version"] != root["version"] + 1:
            raise Refused("root-version", "root versions must follow one another")
        # Someone who held these keys may have pushed the counters out of reach.
        if any(set(new["roles"][role]["keyids"]) != set(root["roles"][role]["keyids"])
               for role in ("timestamp", "snapshot")):
            client["trusted"] = {}
        root, client["root"] = new, raw
    _require_fresh(root, "root", now)
    return root


def _update_targets(read, client, root, now, offline):
    """Follow TUF timestamp > snapshot > targets, or check targets alone for a chosen file."""
    trusted = client["trusted"]

    def open_role(role, name, expected=None):
        raw = read(f"metadata/{name}", LIMITS[role])
        if raw is None:
            raise Refused(f"{role}-missing", name)
        if expected and (len(raw) != expected["length"] or digest(raw) != expected["hashes"]["sha256"]):
            raise Refused(f"{role}-mismatch", "differs from the metadata that lists it")
        document = _envelope(raw, role)
        _require_threshold(document, role, root)
        signed = _contents(document, role, client)
        if expected and signed["version"] != expected["version"]:
            raise Refused(f"{role}-mismatch", "has a different version")
        return raw, signed

    if offline:
        _, targets = open_role("targets", "targets.json")
    else:
        raw, timestamp = open_role("timestamp", "timestamp.json")
        listed, last = timestamp["meta"]["snapshot.json"], trusted.get("timestamp")
        if last and timestamp["version"] == last["version"] and digest(raw) != last["sha256"]:
            raise Refused("timestamp-reused", "same version, different contents")
        if last and timestamp["version"] < last["version"] or listed["version"] < trusted.get("snapshot", 0):
            raise Refused("timestamp-rollback")
        _require_fresh(timestamp, "timestamp", now)
        trusted["timestamp"] = {"version": timestamp["version"], "sha256": digest(raw)}
        trusted["snapshot"] = listed["version"]
        client["paused_through"] = timestamp["wayfinch"]["paused_through"]

        _, snapshot = open_role("snapshot", f"{listed['version']}.snapshot.json", listed)
        listed = snapshot["meta"]["targets.json"]
        if listed["version"] < trusted.get("targets", 0):
            raise Refused("snapshot-rollback")
        _require_fresh(snapshot, "snapshot", now)
        trusted["targets"] = listed["version"]
        _, targets = open_role("targets", f"{listed['version']}.targets.json", listed)

    if targets["version"] < trusted.get("targets", 0):
        raise Refused("targets-rollback")
    _require_fresh(targets, "targets", now)
    trusted["targets"] = targets["version"]
    # A withdrawal is permanent, even if a later list leaves it out.
    client["withdrawn_modules"] = sorted({*client["withdrawn_modules"], *targets["wayfinch"]["withdrawn_modules"]})
    return targets


# --- Release, package and modules ---


def target_file(target, sha256):
    """The TUF consistent-snapshot name, for example releases/12/<hash>.recall.dll."""
    path = PurePosixPath(target)
    return f"targets/{path.with_name(f'{sha256}.{path.name}')}"


def _fetch(read, targets, name, code):
    entry = targets["targets"].get(name)
    if entry is None:
        raise Refused(f"{code}-unlisted", name)
    raw = read(target_file(name, entry["hashes"]["sha256"]), entry["length"])
    if raw is None:
        raise Refused(f"{code}-missing", name)
    if len(raw) != entry["length"] or digest(raw) != entry["hashes"]["sha256"]:
        raise Refused(f"{code}-mismatch", name)
    return raw


def _release(read, targets, client):
    offered = {item["schema"]: item["target"] for item in targets["wayfinch"]["releases"]}
    if len(offered) != len(targets["wayfinch"]["releases"]):
        raise Refused("targets-invalid", "a release schema is listed twice")
    known = [schema for schema in RELEASE_SCHEMAS if schema in offered]
    if not known:
        raise Refused("release-schema", "needs a newer client")
    name = offered[max(known)]
    if targets["targets"].get(name, {}).get("length", 0) > MAX_RELEASE:
        raise Refused("release-invalid", "too large")
    raw = _fetch(read, targets, name, "release")
    try:
        release = parse(raw)
        # Module problems pause a feature later. They never refuse the browser.
        modules = release.get("modules")
        if not isinstance(modules, list) or len(modules) > 16:
            raise ValueError("no usable module list")
    except ValueError as exc:
        raise Refused("release-invalid", str(exc)) from exc
    _checked("release-invalid", {**release, "modules": []}, "release")
    if any(int(part) > 65535 for part in release["version"].split(".")) or release["profile_floor"] > release["build"]:
        raise Refused("release-invalid", "version part above 65535 or profile floor above the build")
    if any(release[name] != client[name] for name in IDENTITY):
        raise Refused("release-channel", "meant for another channel, product or platform")
    if targets["wayfinch"]["restore_floor"] > release["build"]:
        raise Refused("targets-invalid", "the restore floor is above the release on offer")
    return release


def check_package(raw, release, root):
    """Check the package's own signature with a key this channel lists for packages.

    Return the files its manifest lists. Setup must still check the files, catalog and paths, as it does today.
    """
    package = release["package"]
    key = root["wayfinch"]["package_keys"].get(package["signed_by"])
    if key is None:
        raise Refused("package-key", "not a package key for this channel")
    if len(raw) != package["size"] or digest(raw) != package["sha256"]:
        raise Refused("package-mismatch", "differs from the release description")
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            if (archive.getinfo("manifest.json").file_size > MAX_MANIFEST
                    or archive.getinfo("manifest.sig").file_size > 1024):
                raise ValueError("too large")
            manifest, signature = archive.read("manifest.json"), archive.read("manifest.sig")
    except (zipfile.BadZipFile, KeyError, ValueError) as exc:
        raise Refused("package-invalid", str(exc)) from exc
    public = serialization.load_pem_public_key(key["keyval"]["public"].encode())
    try:
        public.verify(signature, manifest, padding.PKCS1v15(), hashes.SHA256())
    except InvalidSignature as exc:
        raise Refused("package-signature") from exc
    if digest(manifest) != package["manifest_sha256"]:
        raise Refused("package-mismatch", "a different manifest")
    try:
        described = parse(manifest)
    except ValueError as exc:
        raise Refused("package-invalid", str(exc)) from exc
    if any(described.get(name) != release[name] for name in ("product", "platform", "build", "version")):
        raise Refused("package-identity", "the package describes another release")
    try:
        files = described.get("files")
        conforms(files, {"type": "array", "items": {"$ref": f"{MODULE_SCHEMA}#/$defs/file"}}, {}, "files")
        if len({file["path"].lower() for file in files}) != len(files):
            raise ValueError("a file is listed twice")
    except ValueError as exc:
        raise Refused("package-invalid", str(exc)) from exc
    return files


def _module_target(read, targets, item):
    """Fetch and check a module's download, or raise Refused."""
    entry, listed = item["entry"], targets["targets"].get(item["target"])
    if listed is None or listed["length"] != entry["size"] or listed["hashes"]["sha256"] != entry["sha256"]:
        raise Refused("module-mismatch", "the release and targets disagree")
    return _fetch(read, targets, item["target"], "module")


def open_portable(read, identity, trusted_root, now, selected=()):
    """Authorize a fresh offline test copy. Never use this stateless path for updates.

    The caller pins the initial root out of band, enforces its own file and
    runtime allowlists, and checks the package contents against the manifest.
    Only selected external module targets are read, even when others are listed.
    """
    client = {**identity, "root": trusted_root, "trusted": {}, "withdrawn_modules": []}
    root = _update_root(read, client, now)
    targets = _update_targets(read, client, root, now, offline=True)
    release = _release(read, targets, client)
    package = _fetch(read, targets, release["package"]["target"], "package")
    files = check_package(package, release, root)
    supported, _ = module_contract.supported(release)
    modules = {}
    for name in selected:
        item = supported.get(name)
        if item is None or "target" not in item or name in modules:
            raise Refused("module-invalid", name)
        if item["entry"]["sha256"] in client["withdrawn_modules"]:
            raise Refused("module-withdrawn", name)
        modules[name] = _module_target(read, targets, item)
    return release, package, files, modules


def plan_modules(read, targets, release, files, installed, withdrawn, *, downloads=None):
    """Say what happens to each installed module. Nothing here can stop the browser.

    This follows plan() in the module contract, and also checks that a download
    is really there. files comes from the signed package manifest. If supplied,
    downloads receives only verified external files needed for this update.
    """
    usable, _ = module_contract.supported(release)
    carried, _ = module_contract.included(files, release)
    plan = {}
    for name, current in installed.items():
        plan[name] = "pause"
        item = usable.get(name)
        if item is None or item["entry"]["sha256"] in withdrawn:
            continue
        try:
            _checked("module-invalid", item, "release", "module")
            if item["entry"]["sha256"] == current:
                plan[name] = "keep"
            elif name in carried:
                plan[name] = "update"
            elif "target" in item:
                data = _module_target(read, targets, item)
                if downloads is not None:
                    downloads[name] = data
                plan[name] = "update"
        except Refused:
            pass
    return plan


# --- Decisions ---


def rollout_group(seed, build):
    """0 to 99. The seed is random, local to one installation and never sent."""
    return int(digest(f"{seed}:{build}".encode("ascii"))[:8], 16) % 100


def _offer(release, targets, client, trigger):
    build = release["build"]
    if build < max(client["high_water"], client["installed"]):
        return "none"
    if build == client["high_water"]:
        if release["package"]["manifest_sha256"] != client["high_mark"]:
            raise Refused("build-reused", "same build number, different package")
        # Do not undo a deliberate Go back on our own.
        if client["installed"] == build or trigger == "automatic":
            return "none"
    if build <= client["paused_through"]:
        return "paused"
    rollout = targets["wayfinch"]["rollout"]
    if trigger == "automatic" and rollout_group(client["rollout_seed"], build) >= rollout:
        return "waiting"
    if trigger == "manual" and rollout == 0:
        return "waiting"
    return "update"


def check_update(read, client, now, trigger="automatic"):
    """Return (decision, client state to save).

    read(name, limit) returns bytes or None. trigger is automatic, manual, or
    file for a bundle someone chose. Keep the returned state even after a
    refusal: it may hold a newer root or withdrawn modules. Installing, not checking, raises
    high_water.
    """
    decision, state, _ = prepare_update(read, client, now, trigger)
    return decision, state


def prepare_update(read, client, now, trigger="automatic"):
    """Like check_update, also return the authorized payload, or None.

    Keep the exact bytes verified by the decision. Do not fetch them again.
    As for open_portable, callers still need to check the archive contents,
    catalog and paths against the manifest. This does not authorize a later
    install without rechecking freshness, withdrawals and pauses.
    """
    if trigger not in ("automatic", "manual", "file"):
        raise ValueError("Unknown trigger")
    client = copy.deepcopy(client)
    try:
        root = _update_root(read, client, now)
        targets = _update_targets(read, client, root, now, trigger == "file")
        release = _release(read, targets, client)
        client["restore_floor"] = max(client["restore_floor"], targets["wayfinch"]["restore_floor"])
        result = _offer(release, targets, client, trigger)
        decision = {"result": result, "build": release["build"], "urgency": release["urgency"]}
        payload = None
        if result == "update":
            package = _fetch(read, targets, release["package"]["target"], "package")
            files = check_package(package, release, root)
            downloads = {}
            decision["modules"] = plan_modules(read, targets, release, files, client["modules"],
                                               client["withdrawn_modules"], downloads=downloads)
            payload = release, package, files, downloads
        return decision, client, payload
    except Refused as exc:
        return {"result": "refused", "code": exc.code}, client, None


def check_restore(previous, client):
    """Decide whether someone may go back to the saved version. Never automatic.

    client["profile_floor"] is the highest floor of any release that has run here.
    """
    try:
        root = load_root(client["root"], client)
        if previous["build"] < client["restore_floor"]:
            raise Refused("restore-floor")
        if previous["package"]["signed_by"] not in root["wayfinch"]["package_keys"]:
            raise Refused("restore-key")
        if previous["build"] < client["profile_floor"]:
            raise Refused("restore-profile")
        return {"result": "restore", "build": previous["build"]}
    except Refused as exc:
        return {"result": "refused", "code": exc.code}


def check_publication(read, client, now, other_keys=(), published=()):
    """Extra checks before a server publishes. Clients do not rely on them.

    client is an up-to-date installation of the last release. other_keys holds
    the public keys, as PEM text, of every other channel. published holds the
    release descriptions already published on this channel.
    """
    decision, state = check_update(read, client, now, "manual")
    if decision["result"] == "refused":
        return decision
    try:
        root = load_root(state["root"], client)
        policy = CHANNELS["channels"].get(client["channel"])
        if policy is None or policy["product"] != client["product"]:
            raise Refused("publish-channel", "unknown channel or product")

        def reopen(role, name):
            return parse(read(f"metadata/{name}", LIMITS[role]))["signed"]

        timestamp = reopen("timestamp", "timestamp.json")
        snapshot = reopen("snapshot", f"{timestamp['meta']['snapshot.json']['version']}.snapshot.json")
        targets = reopen("targets", f"{snapshot['meta']['targets.json']['version']}.targets.json")
        for signed in (root, timestamp, snapshot, targets):
            days = CHANNELS["maximum_days"][signed["_type"]]
            if moment(signed["expires"]) - now > timedelta(days=days):
                raise Refused("publish-lifetime", f"{signed['_type']} may last {days} days at most")

        used = {role: {root["keys"][name]["keyval"]["public"] for name in rule["keyids"]}
                for role, rule in root["roles"].items()}
        # Snapshot and timestamp are both online and may share a key.
        jobs = [used["root"], used["targets"], used["snapshot"] | used["timestamp"],
                {key["keyval"]["public"] for key in root["wayfinch"]["package_keys"].values()}]
        if len(set().union(*jobs)) != sum(map(len, jobs)):
            raise Refused("publish-shared-key", "one key has two jobs")
        listed = {key["keyval"]["public"] for keys in (root["keys"], root["wayfinch"]["package_keys"])
                  for key in keys.values()}
        if listed & set(other_keys):
            raise Refused("publish-foreign-key", "a key belongs to another channel")
        if policy["public"]:
            minimum, rule = CHANNELS["public_minimum"], root["roles"]["root"]
            if len(rule["keyids"]) < minimum["root_keys"] or rule["threshold"] < minimum["root_threshold"]:
                raise Refused("publish-threshold")

        release = _release(read, targets, client)
        if policy["public"] and "publisher" not in release:
            raise Refused("publish-publisher", "public releases name their publisher")
        if release["build"] > client["high_water"] and release["profile_floor"] < client["profile_floor"]:
            raise Refused("publish-profile-floor", "the profile floor never decreases")
        withdrawn = set(targets["wayfinch"]["withdrawn_modules"])
        if not set(client["withdrawn_modules"]) <= withdrawn:
            raise Refused("publish-withdrawal", "a withdrawn module stays on the list")
        # A paused or waiting release must be complete too.
        files = check_package(_fetch(read, targets, release["package"]["target"], "package"), release, root)
        _, problems = module_contract.supported(release)
        problems += module_contract.included(files, release)[1]
        for other in published:
            problems += module_contract.check_versions(other, release)
        if problems:
            raise Refused(problems[0].code, str(problems[0]))
        for item in release["modules"]:
            _checked("module-invalid", item, "release", "module")
            if "target" in item:
                _module_target(read, targets, item)
            # A module can still be withdrawn from a release that is already out.
            if release["build"] > client["high_water"] and item["entry"]["sha256"] in withdrawn:
                raise Refused("module-withdrawn", "a new release cannot list a withdrawn module")
        return {"result": "publishable", "build": release["build"]}
    except Refused as exc:
        return {"result": "refused", "code": exc.code}


# --- Fixture folders ---


def reader(folder):
    def read(name, limit):
        path = Path(folder) / name
        if not path.is_file():
            return None
        with path.open("rb") as file:
            # One extra byte lets the caller notice an oversized file.
            return file.read(limit + 1)
    return read


def check_folder(folder):
    """Decide one case written by fixtures.py. Return (decision, client state)."""
    folder = Path(folder)
    case = json.loads((folder / "case.json").read_text("utf-8"))
    client = {**case["client"], "root": (folder / "trusted-root.json").read_bytes()}
    read, now = reader(folder / "repository"), moment(case["now"])
    if case["check"] == "restore":
        return check_restore(json.loads((folder / "previous.json").read_text("utf-8")), client), client
    if case["check"] == "publication":
        published = [json.loads((folder / "previous.json").read_text("utf-8"))]
        return check_publication(read, client, now, case["other_keys"], published), client
    return check_update(read, client, now, case["trigger"])


def main():
    parser = argparse.ArgumentParser(description="Decide cases written by fixtures.py and compare the expected result.")
    parser.add_argument("folders", type=Path, nargs="+")
    failed = False
    for folder in parser.parse_args().folders:
        decision, _ = check_folder(folder)
        matches = decision == json.loads((folder / "case.json").read_text("utf-8"))["expect"]
        failed |= not matches
        print(f"{'ok  ' if matches else 'FAIL'} {folder.name}: {json.dumps(decision)}")
    raise SystemExit(failed)


if __name__ == "__main__":
    main()
