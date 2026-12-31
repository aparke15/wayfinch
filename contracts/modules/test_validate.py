# SPDX-License-Identifier: MPL-2.0
"""Offline tests for the module contract. One comparison needs the optional jsonschema package."""

import contextlib
import copy
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import validate as v

try:
    import jsonschema
except ImportError:
    jsonschema = None

EXAMPLES = {f"{path.parent.name}/{path.stem}": v.load(path) for path in sorted((v.HERE / "examples").glob("*/*.json"))}
PAYLOADS = {path.stem: path for path in (v.HERE / "payloads").iterdir()}


def entry(name="supported/none-supplied"):
    return copy.deepcopy(EXAMPLES[name]["release"]["modules"][0]["entry"])


class ModuleContractTests(unittest.TestCase):
    def refusal(self, call, *arguments):
        with self.assertRaises(v.Refused) as caught:
            call(*arguments)
        return caught.exception.code

    def write(self, value):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path = Path(folder.name) / "release.json"
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")
        return path

    def test_examples(self):
        self.assertEqual(v.check_examples(), len(EXAMPLES))
        for name, case in EXAMPLES.items():
            with self.subTest(name):
                self.assertTrue(case["description"])
                refused = case["expect"]["refused"]
                if name.startswith("supported/"):
                    self.assertEqual(refused, [])
                elif name.startswith("refused/"):
                    self.assertEqual(len(refused), 1)

    def test_required_examples(self):
        for name, supply in (("none", {}), ("blocking", {"blocking"}), ("recall", {"recall"}),
                             ("both", {"blocking", "recall"})):
            facts = EXAMPLES[f"supported/{name}-supplied"]["expect"]["modules"]
            self.assertEqual({key for key, fact in facts.items() if fact["supply"] == "included"}, set(supply))
            self.assertEqual({fact["profile"] for fact in facts.values()}, {"absent"})
        incompatible = EXAMPLES["refused/host-too-new"]["expect"]
        self.assertEqual(incompatible["refused"][0]["code"], "module-host")
        self.assertTrue(incompatible["modules"]["blocking"]["start"])

    def test_every_refusal_has_an_example(self):
        source = Path(v.__file__).read_text("utf-8")
        shown = {item["code"] for case in EXAMPLES.values() for item in case["expect"]["refused"]}
        for code in ("module-invalid", "module-unknown", "module-privileges", "module-host", "module-unlisted",
                     "module-mismatch", "module-version", "profile-unreadable", "pauses-unreadable"):
            self.assertIn(code, shown)
        self.assertNotIn("release-invalid", shown)  # The release contract owns this one.
        self.assertIn('"release-invalid"', source)

    def test_nothing_starts_without_permission(self):
        for name, case in EXAMPLES.items():
            for key, fact in case["expect"].get("modules", {}).items():
                with self.subTest(name, module=key):
                    self.assertIn(fact["pause"], (None, "incompatible", "missing", "withdrawn"))
                    if fact["pause"]:
                        self.assertEqual(fact["profile"], "off")
                    if fact["start"]:
                        self.assertEqual((fact["profile"], fact["pause"], fact["file"]), ("on", None, "ready"))
                        self.assertNotEqual(fact["supply"], "withdrawn")

    def test_payloads_match_their_entries(self):
        sizes = {}
        for name, case in EXAMPLES.items():
            if name.startswith("refused/") or name == "changes/reused-version":
                continue
            for item in case["release"]["modules"]:
                found = item["entry"]
                v.check_file(PAYLOADS[f"{found['id']}-{found['version']}"], found)
                sizes[found["id"], found["version"]] = found["size"]
        self.assertEqual(len(sizes), 3)
        altered = PAYLOADS["blocking-1.0.0-altered"]
        self.assertEqual(altered.stat().st_size, entry()["size"])
        self.assertEqual(self.refusal(v.check_file, altered, entry()), "module-mismatch")

    def test_checked_files_are_exact(self):
        good = PAYLOADS["blocking-1.0.0"].read_bytes()
        for data in (good[:-1], good + b"\n", b""):
            self.assertEqual(self.refusal(v.check_file, self.write(data.decode()), entry()), "module-mismatch")

    def test_entry_shape(self):
        long = "a" * 33
        changes = [("id", value) for value in ("", "Recall", "../recall", "recall\n", long, 1)]
        changes += [("version", value) for value in ("1.0", "1.0.0.0", "01.0.0", "1.0.0-beta", "1.0.0\n", 1)]
        changes += [("size", value) for value in (0, -1, (64 << 20) + 1, True, 1.0, "1")]
        changes += [("sha256", value) for value in ("", "a" * 63, "a" * 64 + "\n", "G" * 64)]
        changes += [("privileges", value) for value in ([], ["network-filter"] * 2, "network-filter", [1])]
        changes += [("host", value) for value in ({"min_build": 12}, {"min_build": 0, "max_build": 12}, 12,
                                                  {"min_build": 12, "max_build": 1 << 31},
                                                  {"min_build": True, "max_build": 12})]
        changes += [(name, None) for name in entry()] + [("url", "https://example.com/")]
        for name, value in changes:
            with self.subTest(name, value=value):
                broken = {**entry(), name: value}
                usable, refused = v.supported({"build": 12, "modules": [{"entry": broken}]})
                self.assertEqual((usable, [item.code for item in refused]), ({}, ["module-invalid"]))
        for name in entry():
            broken = entry()
            del broken[name]
            self.assertEqual(v.supported({"build": 12, "modules": [{"entry": broken}]})[0], {})

    def test_host_range_includes_both_ends(self):
        found = {**entry(), "host": {"min_build": 5, "max_build": 7}}
        usable = [build for build in range(3, 10) if v.supported({"build": build, "modules": [{"entry": found}]})[0]]
        self.assertEqual(usable, [5, 6, 7])

    def test_strange_items_leave_other_modules_alone(self):
        good = {"entry": entry()}
        for item in (None, [], {}, {"entry": None}, {"entry": {"id": []}}, {"entry": {"id": "recall"}}):
            usable, refused = v.supported({"build": 12, "modules": [item, good]})
            self.assertEqual((list(usable), len(refused)), (["blocking"], 1))
        for modules in (None, {}, [good] * 17):
            self.assertEqual(self.refusal(v.supported, {"build": 12, "modules": modules}), "release-invalid")
            self.assertEqual(v.plan({"build": 12, "modules": modules}, [], {"blocking": "a" * 64}), {"blocking": "pause"})

    def test_included_paths_are_exact(self):
        release = EXAMPLES["supported/none-supplied"]["release"]
        for path in ("packages/Blocking.dll", "Packages/blocking.dll", "packages/blocking", "packages/../blocking.dll",
                     "packages/sub/blocking.dll", "packages/blocking.dll.dll", "packages/.dll"):
            file = {"path": path, "size": entry()["size"], "sha256": entry()["sha256"]}
            found, refused = v.included([file], release)
            self.assertEqual((found, [item.code for item in refused]), (set(), ["module-unlisted"]), path)
        other = {"path": "browser/wayfinch.dll", "size": 1, "sha256": "a" * 64}
        self.assertEqual(v.included([other], release), (set(), []))

    def test_unreadable_choices(self):
        case = EXAMPLES["supported/turned-on"]
        on = case["profile"]["installed"][0]
        for profile in ({}, [], {"version": 2, "installed": []}, {"version": True, "installed": []},
                        {"version": 1, "installed": [on, on]}, {"version": 1, "installed": [{**on, "enabled": 1}]},
                        {"version": 1, "installed": [{**on, "id": "unknown"}]}):
            facts = v.resolve({**case, "profile": profile})["modules"]
            self.assertEqual({fact["profile"] for fact in facts.values()}, {"unreadable"})
            self.assertFalse(any(fact["start"] for fact in facts.values()))

    def test_strict_json(self):
        for text in ('{"build": 1, "build": 2}', '{"build": 1.0}', '{"build": NaN}', "{", "[" * 100000):
            with self.assertRaises(ValueError):
                v.load(self.write(text))

    def run_main(self, *arguments):
        with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(io.StringIO()) as err:
            return v.main([str(item) for item in arguments]), out.getvalue() + err.getvalue()

    def test_command_line(self):
        self.assertEqual(self.run_main()[0], 0)
        old = self.write(EXAMPLES["changes/new-version"]["previous"])
        new = self.write(EXAMPLES["changes/new-version"]["release"])
        good = f"blocking={PAYLOADS['blocking-1.1.0']}"
        self.assertEqual(self.run_main(new, "--previous", old, "--file", good),
                         (0, "Accepted: blocking 1.1.0, recall 1.0.0\n"))
        reused = self.write(EXAMPLES["changes/reused-version"]["release"])
        for arguments in ((new, "--file", f"blocking={PAYLOADS['blocking-1.0.0']}"),
                          (new, "--file", f"vault={PAYLOADS['blocking-1.0.0']}"),
                          (reused, "--previous", old), (self.write([]),), (new.parent / "absent.json",),
                          (self.write(EXAMPLES["refused/host-too-new"]["release"]),)):
            status, text = self.run_main(*arguments)
            self.assertEqual(status, 1)
            self.assertTrue(text.startswith("Refused: "), text)

    @unittest.skipUnless(jsonschema, "Needs the optional jsonschema package")
    def test_schema_agrees_with_jsonschema(self):
        root = json.loads((v.HERE / "schema.json").read_text("utf-8"))
        jsonschema.Draft202012Validator.check_schema(root)

        def both(value, name):
            library = jsonschema.Draft202012Validator({**root, "$ref": f"#/$defs/{name}"}).is_valid(value)
            try:
                v.conforms(value, v.SCHEMA[name], name)
                ours = True
            except ValueError:
                ours = False
            self.assertEqual(ours, library, (name, value))

        for case in EXAMPLES.values():
            for item in case["release"]["modules"]:
                both(item["entry"], "module_entry")
                for name in item["entry"]:
                    both({**item["entry"], name: None}, "module_entry")
            for file in case["files"] + case.get("shared", []):
                both(file, "file")
            for value, name in ((case.get("profile"), "profile"), (case.get("pauses"), "pauses")):
                if value is not None:
                    both(value, name)


if __name__ == "__main__":
    unittest.main()
