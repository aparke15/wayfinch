# SPDX-License-Identifier: MPL-2.0
"""Offline tests for the release contract. All keys are made for this run.

The comparisons with python-tuf and jsonschema run only where those optional
packages are installed: python -m pip install tuf jsonschema
"""

import copy
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import fixtures
    import releases
except ImportError as exc:
    raise unittest.SkipTest("Needs windows/requirements-release.txt") from exc

try:
    import jsonschema
except ImportError:
    jsonschema = None
try:
    from tuf.api import exceptions as tuf_errors
    from tuf.ngclient._internal.trusted_metadata_set import TrustedMetadataSet
    from tuf.ngclient.config import EnvelopeType
except ImportError:
    TrustedMetadataSet = None

EXAMPLE = releases.HERE / "examples" / "release.json"
# Refusals that plain TUF makes too, without our fields or saved versions.
TUF_REFUSALS = re.compile(r"(?:root|timestamp|snapshot|targets)-(?:signature|expired|version|missing|mismatch)")
BEYOND_TUF = re.compile(r"(?:release|package|module|build|publish)-")

DOTNET = r"""
$ErrorActionPreference = 'Stop'
foreach ($c in (Get-Content -Raw $env:WF_INPUT | ConvertFrom-Json)) {
  $data = [Convert]::FromBase64String($c.data); $sig = [Convert]::FromBase64String($c.sig)
  if ($c.kind -eq 'ecdsa') {
    $blob = [Security.Cryptography.CngKey]::Import([Convert]::FromBase64String($c.key),
      [Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
    $key = New-Object Security.Cryptography.ECDsaCng $blob
    $key.VerifyData($data, $sig, [Security.Cryptography.HashAlgorithmName]::SHA256)
  } else {
    $p = New-Object Security.Cryptography.RSAParameters
    $p.Modulus = [Convert]::FromBase64String($c.key); $p.Exponent = [byte[]](1, 0, 1)
    $key = New-Object Security.Cryptography.RSACng; $key.ImportParameters($p)
    $key.VerifyData($data, $sig, [Security.Cryptography.HashAlgorithmName]::SHA256,
      [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  }
}
"""


def text(raw):
    return json.loads(raw.decode("ascii"))


class CaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.folder = fixtures.write_all(Path(scratch.name) / "cases")
        cls.results = {name: releases.check_folder(cls.folder / name) for name in fixtures.CASES}

    def test_every_case_gives_the_expected_decision(self):
        for name, case in fixtures.CASES.items():
            with self.subTest(name):
                self.assertEqual(self.results[name][0], case["expect"])

    def test_prepare_keeps_only_authorized_transfers_and_never_refetches(self):
        for name, case in fixtures.CASES.items():
            if case.get("check", "update") != "update":
                continue
            with self.subTest(name):
                folder = self.folder / name
                record = json.loads((folder / "case.json").read_bytes())
                client = {**record["client"], "root": (folder / "trusted-root.json").read_bytes()}
                source = releases.reader(folder / "repository")
                fetched = {}

                def read(path, limit):
                    self.assertNotIn(path, fetched)
                    fetched[path] = source(path, limit)
                    return fetched[path]

                decision, state, payload = releases.prepare_update(
                    read, client, releases.moment(record["now"]), record["trigger"])
                self.assertEqual((decision, state), self.results[name])
                if decision["result"] != "update":
                    self.assertIsNone(payload)
                    continue
                description, package, records, modules = payload
                self.assertEqual(releases.digest(package), description["package"]["sha256"])
                self.assertEqual(description["build"], decision["build"])
                carried, _ = releases.module_contract.included(records, description)
                self.assertEqual(set(modules), {key for key, action in decision["modules"].items()
                                               if action == "update" and key not in carried})
                for key, data in modules.items():
                    self.assertEqual(data, fixtures.MODULES[key])

    def test_every_case_keeps_the_expected_state(self):
        def contains(actual, expected):
            for key, value in expected.items():
                if isinstance(value, dict) and value:
                    contains(actual[key], value)
                else:
                    self.assertEqual(actual[key], value, key)

        for name, case in fixtures.CASES.items():
            with self.subTest(name):
                state = dict(self.results[name][1])
                state["root_version"] = text(state["root"])["signed"]["version"]
                contains(state, case.get("expect_state", {}))
                if case.get("check", "update") == "update":
                    client = json.loads((self.folder / name / "case.json").read_text("ascii"))["client"]
                    for key in ("installed", "high_water", "high_mark", "modules", "profile_floor"):
                        self.assertEqual(state[key], client[key], "only installing may change this")

    def test_every_refusal_has_a_case(self):
        source = (releases.HERE / "releases.py").read_text("utf-8")
        codes = set(re.findall(r'(?:Refused|_checked)\("([a-z-]+)"', source))
        codes |= {f"{role}-{suffix}" for role in ("timestamp", "snapshot", "targets")
                  for suffix in re.findall(r'Refused\(f"\{role\}-([a-z]+)"', source)}
        # ParserTests covers the first, which needs raw bytes. The second cannot
        # happen, because no other file lists the timestamp's hash.
        codes -= {"package-invalid", "timestamp-mismatch"}
        self.assertFalse(codes - {case["expect"].get("code") for case in fixtures.CASES.values()})

    def test_no_private_key_is_written(self):
        files = [path for path in self.folder.rglob("*") if path.is_file()]
        self.assertGreater(len(files), len(fixtures.CASES))
        for path in files:
            self.assertNotIn(b"PRIVATE KEY", path.read_bytes(), path.name)

    def test_generator_never_replaces_a_folder(self):
        with self.assertRaisesRegex(ValueError, "already exists"):
            fixtures.write_all(self.folder)

    @unittest.skipUnless(TrustedMetadataSet, "Needs the optional tuf package")
    def test_python_tuf_agrees(self):
        """Read the same files with the TUF project's own client."""
        compared = 0
        for name, case in fixtures.CASES.items():
            code = case["expect"].get("code", "")
            if (case.get("check", "update") == "restore" or case.get("trigger") == "file"
                    or code and not TUF_REFUSALS.fullmatch(code) and not BEYOND_TUF.match(code)):
                continue
            with self.subTest(name):
                accepted = self._tuf_accepts(self.folder / name)
                self.assertEqual(accepted, not TUF_REFUSALS.fullmatch(code))
                compared += 1
        self.assertGreater(compared, 60)

    def _tuf_accepts(self, folder):
        read = releases.reader(folder / "repository" / "metadata")
        now = json.loads((folder / "case.json").read_text("ascii"))["now"]
        try:
            trusted = TrustedMetadataSet((folder / "trusted-root.json").read_bytes(), EnvelopeType.METADATA)
            trusted.reference_time = releases.moment(now)
            while raw := read(f"{trusted.root.version + 1}.root.json", 1 << 20):
                trusted.update_root(raw)
            trusted.update_timestamp(self._present(read("timestamp.json", 1 << 20)))
            version = trusted.timestamp.snapshot_meta.version
            trusted.update_snapshot(self._present(read(f"{version}.snapshot.json", 1 << 20)))
            version = trusted.snapshot.meta["targets.json"].version
            trusted.update_targets(self._present(read(f"{version}.targets.json", 1 << 20)))
            return True
        except (tuf_errors.RepositoryError, FileNotFoundError):
            return False

    @staticmethod
    def _present(raw):
        if raw is None:
            raise FileNotFoundError
        return raw

    @unittest.skipUnless(os.name == "nt", "Uses the .NET Framework in Windows")
    def test_dotnet_framework_verifies_both_signature_kinds(self):
        """Setup is a .NET Framework 4.8 program, so its own library must work."""
        import base64
        import io
        import zipfile
        from cryptography.hazmat.primitives import serialization
        from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature

        folder = self.folder / "accept-update" / "repository"
        root = text((folder / "metadata" / "1.root.json").read_bytes())["signed"]
        document = text((folder / "metadata" / "timestamp.json").read_bytes())
        signature = document["signatures"][0]
        point = serialization.load_pem_public_key(
            root["keys"][signature["keyid"]]["keyval"]["public"].encode()).public_numbers()
        r, s = decode_dss_signature(bytes.fromhex(signature["sig"]))
        message = releases.signed_bytes(document["signed"])
        ecdsa = {"kind": "ecdsa", "key": b"ECS1\x20\0\0\0" + point.x.to_bytes(32, "big") + point.y.to_bytes(32, "big"),
                 "data": message, "sig": r.to_bytes(32, "big") + s.to_bytes(32, "big")}
        package = next((folder / "targets" / "releases" / "12").glob("*.Wayfinch.wfu"))
        with zipfile.ZipFile(io.BytesIO(package.read_bytes())) as archive:
            manifest, signed = archive.read("manifest.json"), archive.read("manifest.sig")
        [key] = root["wayfinch"]["package_keys"].values()
        modulus = serialization.load_pem_public_key(key["keyval"]["public"].encode()).public_numbers().n
        package_rsa = {"kind": "rsa", "key": modulus.to_bytes(384, "big"), "data": manifest, "sig": signed}
        checks = [ecdsa, {**ecdsa, "data": message + b" "}, package_rsa, {**package_rsa, "data": manifest + b" "}]
        path = self.folder.parent / "dotnet.json"
        path.write_text(json.dumps([{name: value if name == "kind" else base64.b64encode(value).decode()
                                     for name, value in check.items()} for check in checks]), "ascii")
        result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", DOTNET],
                                env={**os.environ, "WF_INPUT": str(path)}, capture_output=True, text=True, timeout=60)
        self.assertEqual(result.stdout.split(), ["True", "False", "True", "False"], result.stderr)


class ParserTests(unittest.TestCase):
    def test_refuses_ambiguous_json(self):
        for raw in (b'{"a":1,"a":2}', b'{"a":1.0}', b'{"a":1e3}', b'{"a":-1}', b'{"a":-0}', b'{"a":null}', b'{"a":NaN}',
                    b'{"a":9007199254740992}', b'{"a":"\\u0041"}', b'{"a":"\\\\n"}', b'{"a":"\xc3\xa9"}',
                    b'[1]', b'{"a":1}x', b"", b"\xef\xbb\xbf{}", b'{"a":' * 5000, b'{"a":' * 11 + b"1" + b"}" * 11):
            with self.subTest(raw[:20]), self.assertRaises(ValueError):
                releases.parse(raw)
        self.assertEqual(releases.parse(b'{"a": [true, 9007199254740991, "x\\ny"]}'), {"a": [True, (1 << 53) - 1, "x\ny"]})

    def test_refuses_a_package_that_is_not_an_archive(self):
        key = {"keyval": {"public": ""}}
        release = {"package": {"signed_by": "k", "size": 3, "sha256": releases.digest(b"abc")}}
        with self.assertRaises(releases.Refused) as caught:
            releases.check_package(b"abc", release, {"wayfinch": {"package_keys": {"k": key}}})
        self.assertEqual(caught.exception.code, "package-invalid")

    def test_refuses_oversized_metadata(self):
        for role, limit in releases.LIMITS.items():
            with self.subTest(role), self.assertRaises(releases.Refused):
                releases._envelope(b" " * (limit + 1), role)

    def test_rollout_groups(self):
        """Fixed values, so another implementation can compare its own."""
        self.assertEqual([releases.rollout_group("0" * 31 + "1", build) for build in (12, 13, 14)], [97, 15, 37])
        counts = [0] * 100
        for seed in range(20000):
            counts[releases.rollout_group(f"{seed:032x}", 12)] += 1
        self.assertGreater(min(counts), 120)
        self.assertLess(max(counts), 280)


class SchemaTests(unittest.TestCase):
    def setUp(self):
        self.example = json.loads(EXAMPLE.read_text("ascii"))

    def variants(self):
        """Yield the example and copies with one value removed or replaced."""
        yield self.example

        def places(value, path=()):
            for key in value if isinstance(value, dict) else range(len(value)) if isinstance(value, list) else ():
                yield (*path, key)
                yield from places(value[key], (*path, key))

        for path in places(self.example):
            for new in (None, 0, 1, True, "", "x\n", "1.2.3", "1.2.3.4", "1.2.3.4\n", "A" * 300, [], {}, 1 << 40):
                changed = copy.deepcopy(self.example)
                item = changed
                for key in path[:-1]:
                    item = item[key]
                if new is None:
                    del item[path[-1]]
                else:
                    item[path[-1]] = new
                yield changed

    def test_example_is_valid(self):
        releases.conforms(self.example, releases.SCHEMAS["release"], releases.SCHEMAS["release"])
        self.assertEqual(releases.parse(EXAMPLE.read_bytes()), self.example)

    @unittest.skipUnless(jsonschema, "Needs the optional jsonschema package")
    def test_small_schema_reader_agrees_with_jsonschema(self):
        for schema in releases.SCHEMAS.values():
            jsonschema.Draft202012Validator.check_schema(schema)
        schema = releases.SCHEMAS["release"]
        # The library resolves the reference to the module contract by itself.
        from referencing import Registry, Resource
        modules = json.loads((releases.module_contract.HERE / "schema.json").read_text("utf-8"))
        base = "https://contracts.invalid"  # A name for the lookup. Nothing is fetched.
        registry = Registry().with_resources([
            (f"{base}/releases/release.schema.json", Resource.from_contents(schema)),
            (f"{base}/modules/schema.json", Resource.from_contents(modules))])
        validator = jsonschema.Draft202012Validator({"$ref": f"{base}/releases/release.schema.json"}, registry=registry)
        counts = {True: 0, False: 0}
        for value in self.variants():
            try:
                releases.conforms(value, schema, schema)
                valid = True
            except ValueError:
                valid = False
            # jsonschema uses Python's $, which allows a final newline. We must not.
            newline = "\\n" in json.dumps(value)
            self.assertEqual(valid, validator.is_valid(value) and not newline, value)
            counts[valid] += 1
        self.assertGreater(min(counts.values()), 20)

    def test_schema_reader_refuses_an_unknown_keyword(self):
        with self.assertRaises(TypeError):
            releases.conforms(1, {"multipleOf": 2}, {})

    def test_module_entry_is_the_module_contract(self):
        """A reference cannot drift. Refuse a second copy of the definition."""
        definitions = releases.SCHEMAS["release"]["$defs"]
        self.assertEqual(definitions["module"]["properties"]["entry"],
                         {"$ref": "../modules/schema.json#/$defs/module_entry"})
        self.assertEqual(set(definitions), {"build", "sha256", "target", "module"})
        for name in ("build", "sha256"):
            self.assertEqual({key: value for key, value in definitions[name].items() if key != "description"},
                             releases.module_contract.SCHEMA[name])


class ModuleTests(unittest.TestCase):
    """Run the module contract's own examples through the release planner."""

    def setUp(self):
        contract = releases.module_contract
        self.examples = {f"{path.parent.name}/{path.stem}": contract.load(path)
                         for path in (contract.HERE / "examples").glob("*/*.json")}
        self.payloads = {releases.digest(data): data for data in
                         (path.read_bytes() for path in (contract.HERE / "payloads").iterdir())}

    def plan(self, case, installed):
        targets, files = {}, {}
        for item in case["release"]["modules"]:
            data = self.payloads.get(item["entry"]["sha256"])
            if data is not None and "target" in item:
                targets[item["target"]] = fixtures.pin(data)
                files[releases.target_file(item["target"], releases.digest(data))] = data
        return releases.plan_modules(lambda name, limit: files.get(name), {"targets": targets}, case["release"],
                                     case["files"], installed, case["withdrawn"])

    def test_change_examples_give_the_expected_plan(self):
        changes = {name: case for name, case in self.examples.items() if name.startswith("changes/")}
        self.assertGreaterEqual(len(changes), 10)
        for name, case in changes.items():
            with self.subTest(name):
                self.assertEqual(self.plan(case, case["installed"]), case["expect"]["plan"])

    def test_other_examples_match_the_module_planner(self):
        """Include refused entries. Skip only a made-up hash with nothing to download."""
        compared = 0
        for name, case in self.examples.items():
            usable, _ = releases.module_contract.supported(case["release"])
            if any("target" in item and item["entry"]["sha256"] not in self.payloads for item in usable.values()):
                continue
            for installed in ({"blocking": "0" * 64, "recall": "0" * 64},
                              {key: item["entry"]["sha256"] for key, item in usable.items()}):
                with self.subTest(name, installed=installed):
                    expected = releases.module_contract.plan(case["release"], case["files"], installed, case["withdrawn"])
                    self.assertEqual(self.plan(case, installed), expected)
            compared += 1
        self.assertGreaterEqual(compared, 35)


class ChannelTests(unittest.TestCase):
    def test_products_match_the_windows_identity_table(self):
        table = json.loads((releases.HERE.parents[1] / "windows" / "identity_channels.json").read_text("utf-8"))
        [row] = [row for row in table["rows"] if row["id"] == "product_id"]
        channels = releases.CHANNELS["channels"]
        self.assertEqual(channels["development"]["product"], row["preview"])
        self.assertEqual(channels["beta"]["product"], row["beta"])

    def test_one_product_means_one_channel(self):
        products = [channel["product"] for channel in releases.CHANNELS["channels"].values()]
        self.assertEqual(len(set(products)), len(products))


if __name__ == "__main__":
    unittest.main()
