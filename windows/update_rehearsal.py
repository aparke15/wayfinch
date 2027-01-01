# SPDX-License-Identifier: MPL-2.0
"""Exercise a disposable development feed with two trusted portable builds.

Bind only to loopback. No installation, external host, saved key or user profile.
The optional browser check runs only the supplied, authenticated development builds.
"""

import argparse
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import http.client
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import secrets
import subprocess
import tempfile
from threading import Thread
import zipfile

import feature_delivery as delivery
from feature_delivery import IDENTITY, release
from packages import MODULES, ROOT


def require(condition, message):
    if not condition:
        raise ValueError(message)


def extract(payload, folder):
    description, core, records, modules = payload
    folder.mkdir()
    delivery._extract(core, records, modules, description, folder)


class Build:
    """Keep only the exact public package key and files verified for this run."""

    def __init__(self, bundle, trust, now, folder):
        root, payload, _ = delivery.read_bundle(bundle, trust, MODULES, now)
        extract(payload, folder)
        self.description, core, records, modules = payload
        self.base = next(item["sha256"] for item in records if item["path"] == "browser/wayfinch.dll")
        package = self.description["package"]
        self.key = release.load_root(root, IDENTITY)["wayfinch"]["package_keys"][package["signed_by"]]
        self.number = self.description["build"]
        self.digests = {item["entry"]["id"]: item["entry"]["sha256"] for item in self.description["modules"]}
        self.name = f"releases/{self.number}/release.json"
        self.targets = {}
        self.files = {}

        def add(name, data):
            digest = release.digest(data)
            self.targets[name] = delivery._pin(len(data), digest)
            path = release.target_file(name, digest)
            self.files[path] = data
            return path

        add(self.name, release.encode(self.description))
        self.core = add(package["target"], core)
        self.modules = {}
        for item in self.description["modules"]:
            name = item["entry"]["id"]
            self.modules[name] = add(item["target"], modules[name])


def publish(signer, files, build, client, now, previous=(), **controls):
    """Validate a candidate before switching the single mutable timestamp."""
    metadata = signer.issue(build.targets, build.name, **controls)
    candidate = {**files, **build.files, **{"metadata/" + name: raw for name, raw in metadata.items()}}
    for name in files.keys() & candidate.keys():
        if name != "metadata/timestamp.json":
            require(files[name] == candidate[name], "Refusing to replace a published file")

    def read(name, limit):
        value = candidate.get(name)
        return None if value is None else value[:limit + 1]

    result = release.check_publication(read, client, now, published=previous)
    require(result == {"result": "publishable", "build": build.number}, f"Publication refused: {result}")
    return candidate


class Handler(BaseHTTPRequestHandler):
    """Serve an exact in-memory allowlist. There is no filesystem or proxy fallback."""

    def log_message(self, *args):
        pass

    def setup(self):
        self.request.settimeout(10)
        super().setup()

    def do_GET(self):
        feed = self.server
        if self.headers.get("Host") != f"127.0.0.1:{feed.server_port}" or not self.path.startswith(feed.prefix):
            self.send_error(404)
            return
        name = self.path[len(feed.prefix):]
        data = feed.files.get(name)
        if data is None:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Type", "application/octet-stream")
        self.end_headers()
        self.wfile.write(data[:len(data) // 2] if name == feed.interrupt else data)


class Feed(HTTPServer):
    interrupt = None

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.prefix = "/" + secrets.token_hex(16) + "/"
        self.files = {}
        self.requests = []

    def read(self, name, limit):
        # Direct connection to the test socket. Never use a supplied URL,
        # a redirect, the system proxy, cookies or a rollout group in a request.
        self.requests.append(name)
        connection = http.client.HTTPConnection("127.0.0.1", self.server_port, timeout=30)
        try:
            connection.request("GET", self.prefix + name)
            with connection.getresponse() as response:
                if response.status == 404:
                    return None
                if (response.status != 200 or response.length is None
                        or response.length > min(limit, delivery.MAX_CORE)):
                    raise release.Refused("transfer-invalid")
                return response.read()
        except (OSError, http.client.HTTPException) as exc:
            raise release.Refused("transfer-interrupted") from exc
        finally:
            connection.close()

    @contextmanager
    def serving(self):
        with self:
            thread = Thread(target=self.serve_forever, args=(0.05,))
            thread.start()
            try:
                yield self
            finally:
                self.shutdown()
                thread.join()


def probe(feed, client, now, expected, *, trigger="automatic", missing=()):
    """Check both the policy result and which optional transfers were attempted."""
    feed.requests.clear()
    decision, state, payload = release.prepare_update(feed.read, client, now, trigger)
    actual = decision.get("code", decision["result"])
    require(actual == expected, f"Expected {expected}, got {decision}")
    require(state["high_water"] == client["high_water"] and state["installed"] == client["installed"],
            "A check changed installation history")
    require(len(set(feed.requests)) == len(feed.requests), "A file was requested twice")
    dlls = [path.split(".")[-2] for path in feed.requests if path.endswith(".dll")]
    if expected == "update":
        plan = {name: "pause" if name in missing else "update" for name in client["modules"]}
        require(decision["modules"] == plan, f"Unexpected module plan: {decision}")
        require(sorted(dlls) == sorted(plan), "Fetched a feature outside the installed selection")
        require(set(payload[3]) == set(plan) - set(missing), "Wrong set of verified features")
    else:
        require(payload is None and not dlls, "Unexpected update payload or optional transfer")
        if expected in ("paused", "waiting", "none"):
            require(not any(name.endswith(".wfc") for name in feed.requests), "Unexpected core transfer")
    return state, payload


def exercise(earlier, later, old_trust, trust, *, check_browser=False):
    now = datetime.now(timezone.utc)
    with tempfile.TemporaryDirectory() as temp:
        work = Path(temp)
        old = Build(earlier, old_trust, now, work / "previous")
        new = Build(later, trust, now, work / "candidate")
        require(old.number < new.number, "Supply two builds in increasing order")
        require(old.base != new.base, "Use two different core DLLs")
        require(all(old.digests[name] != new.digests[name] for name in MODULES),
                "Use changed versions of both optional DLLs")
        signer = delivery.DevelopmentMetadata(now, [old.key, new.key])
        # Choose two synthetic installations on opposite sides of a 10% rollout.
        seeds = (f"{n:032}" for n in range(10_000))
        inside = next(seed for seed in seeds if release.rollout_group(seed, new.number) < 10)
        outside = next(seed for seed in seeds if release.rollout_group(seed, new.number) >= 10)
        client = {**IDENTITY, "root": signer.root, "trusted": {}, "modules": old.digests,
                  "high_water": old.number, "high_mark": old.description["package"]["manifest_sha256"],
                  "installed": old.number, "profile_floor": old.description["profile_floor"], "restore_floor": 1,
                  "withdrawn_modules": [], "paused_through": 0, "rollout_seed": outside}
        with Feed().serving() as feed:
            feed.files = publish(signer, {"metadata/1.root.json": signer.root}, old, client, now)
            client, _ = probe(feed, client, now, "none")
            original = feed.files

            def offer(**options):
                feed.files = publish(signer, feed.files, new, client, now, [old.description], **options)

            offer(rollout=0)
            client, _ = probe(feed, client, now, "waiting", trigger="manual")
            offer(rollout=10)
            client, _ = probe(feed, client, now, "waiting")
            probe(feed, {**client, "rollout_seed": inside, "modules": {}}, now, "update")
            client, pending = probe(feed, client, now, "update", trigger="manual")
            require(pending[0] == new.description, "Offered the wrong build")
            del pending
            offer(paused_through=new.number)
            client, _ = probe(feed, client, now, "paused")
            probe(feed, client, now, "paused", trigger="manual")
            print(f"Build {old.number} to {new.number}: rollout, manual check and emergency pause passed")

            offer()
            published = feed.files
            snapshot = f"metadata/{signer.version}.snapshot.json"
            feed.files = {k: v for k, v in published.items() if k != snapshot}
            client, _ = probe(feed, client, now, "snapshot-missing")
            feed.files = original
            probe(feed, client, now, "timestamp-rollback")
            feed.files = published
            probe(feed, client, now + timedelta(days=3), "timestamp-expired")
            probe(feed, {**client, "channel": "staging"}, now, "root-channel")
            feed.interrupt = new.core
            client, _ = probe(feed, client, now, "transfer-interrupted")
            feed.interrupt = None
            print("Incomplete publication, replay, expiry, channel separation and interrupted core passed")

            def check(selection, missing=()):
                installed = {name: digest for name, digest in old.digests.items() if selection in ("both", name)}
                state, payload = probe(feed, {**client, "modules": installed}, now, "update", missing=missing)
                require(payload[0] == new.description, "Received the wrong build")
                with tempfile.TemporaryDirectory(dir=work) as folder:
                    staged = Path(folder) / "staged"
                    extract(payload, staged)
                    received = sorted(p.stem for p in (staged / "packages").glob("*"))
                    require(received == sorted(set(installed) - set(missing)), "Unexpected staged modules")
                    if check_browser:
                        subprocess.run(["node", str(ROOT / "windows/test-browser.mjs"), str(staged / "browser"),
                                        "transition", str(work / "previous/browser"), selection, "delivered"],
                                       check=True)
                print(f"{selection}: core verified, received {received}, paused {list(missing)}")
                return state

            # Simulate lost or damaged files only after a complete publication.
            feed.files = {k: v for k, v in published.items() if k not in new.modules.values()}
            client = check("both", MODULES)
            feed.files = {k: v for k, v in published.items() if k != new.modules["recall"]}
            client = check("both", ("recall",))
            damaged = new.modules["blocking"]
            data = published[damaged]
            feed.files = {**published, damaged: data[:-1] + bytes([data[-1] ^ 1])}
            client = check("both", ("blocking",))
            feed.files = published
            feed.interrupt = new.modules["recall"]
            probe(feed, client, now, "update", missing=("recall",))
            feed.interrupt = None
            for selection in ("base", *MODULES, "both"):
                state = check(selection)

            # A completed install is simulated only for these policy decisions.
            after = {**state, "high_water": new.number, "installed": new.number,
                     "high_mark": new.description["package"]["manifest_sha256"],
                     "profile_floor": new.description["profile_floor"], "modules": new.digests}
            probe(feed, after, now, "none")
            require(release.check_restore(old.description, after).get("code") == "restore-profile",
                    "The new profile floor did not block the earlier build")
            print("Retry, all four installed selections, repeat check and profile floor passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("earlier", type=Path)
    parser.add_argument("later", type=Path)
    parser.add_argument("--earlier-trust", required=True, help="Independent root SHA-256 for the earlier build")
    parser.add_argument("--trust", required=True, help="Independent root SHA-256 for the later build")
    parser.add_argument("--check-browser", action="store_true", help="Also run the verified hosts in temporary copies")
    args = parser.parse_args()
    try:
        exercise(args.earlier, args.later, args.earlier_trust, args.trust, check_browser=args.check_browser)
    except (ValueError, OSError, subprocess.CalledProcessError, zipfile.BadZipFile) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
