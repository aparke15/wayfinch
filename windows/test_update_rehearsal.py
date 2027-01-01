# SPDX-License-Identifier: MPL-2.0
"""Exercise the loopback feed with small signed test files and no live browser."""

from contextlib import redirect_stdout
from datetime import datetime, timezone
import http.client
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from test_feature_delivery import delivery, make_kit, notices
import update_rehearsal as rehearsal


class RehearsalTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.root = Path(scratch.name)
        cls.inputs = []
        with patch.object(delivery.distribution_notices, "write_notices", notices):
            for number in (17, 19):
                kit, bundle = cls.root / f"kit-{number}", cls.root / f"bundle-{number}"
                make_kit(kit, number)
                cls.inputs.append((bundle, delivery.build(kit, bundle)))

    def setUp(self):
        (self.old, self.first), (self.new, self.second) = self.inputs
        configure = patch.object(delivery.packages, "_configure_app_container")
        configure.start()
        self.addCleanup(configure.stop)

    def test_two_releases_and_all_selections_over_loopback(self):
        with redirect_stdout(io.StringIO()) as log, patch.object(rehearsal.subprocess, "run") as launch:
            rehearsal.exercise(self.old, self.new, self.first, self.second)
        launch.assert_not_called()
        self.assertEqual(log.getvalue().count("core verified"), 7)
        self.assertIn("both: core verified, received [], paused ['blocking', 'recall']", log.getvalue())
        self.assertIn("received ['blocking'], paused ['recall']", log.getvalue())
        self.assertIn("received ['recall'], paused ['blocking']", log.getvalue())
        self.assertIn("base: core verified, received [], paused []", log.getvalue())

    def test_independent_trust_and_release_order_checked_before_serving(self):
        with patch.object(rehearsal, "Feed") as server:
            for args in ((self.old, self.new, self.second, self.second),
                         (self.old, self.new, self.first, self.first),
                         (self.new, self.old, self.second, self.first),
                         (self.old, self.old, self.first, self.first)):
                with self.assertRaisesRegex(ValueError, "trust root|increasing order"):
                    rehearsal.exercise(*args)
            server.assert_not_called()

    def test_failed_publication_cannot_switch_the_timestamp(self):
        now = datetime.now(timezone.utc)
        with tempfile.TemporaryDirectory() as temp:
            old = rehearsal.Build(self.old, self.first, now, Path(temp) / "first")
            new = rehearsal.Build(self.new, self.second, now, Path(temp) / "second")
        signer = delivery.DevelopmentMetadata(now, [old.key, new.key])
        state = {**delivery.IDENTITY, "root": signer.root, "trusted": {}, "modules": {},
                 "withdrawn_modules": [], "installed": 0, "high_water": 0, "profile_floor": 0,
                 "restore_floor": 0, "paused_through": 0}
        files = rehearsal.publish(signer, {}, old, state, now)
        original = dict(files)
        del new.files[new.modules["recall"]]
        with self.assertRaisesRegex(ValueError, "module-missing"):
            rehearsal.publish(signer, files, new, state, now, [old.description], rollout=0)
        self.assertEqual(files, original)
        self.assertEqual(delivery.release.parse(files["metadata/timestamp.json"])["signed"]["version"], 1)

    def test_only_exact_paths_on_the_local_socket_are_readable(self):
        with rehearsal.Feed().serving() as feed:
            self.assertEqual(feed.server_address[0], "127.0.0.1")
            feed.files = {"data": b"example"}
            self.assertEqual(feed.read("data", 7), b"example")
            with self.assertRaisesRegex(delivery.release.Refused, "transfer-invalid"):
                feed.read("data", 2)
            for name in ("../data", "data?other", "%2e%2e/data", "trusted-root.json"):
                self.assertIsNone(feed.read(name, 100))
            connection = http.client.HTTPConnection(*feed.server_address, timeout=5)
            try:
                connection.request("GET", feed.prefix + "data", headers={"Host": "other.test"})
                self.assertEqual(connection.getresponse().status, 404)
            finally:
                connection.close()


if __name__ == "__main__":
    unittest.main()
