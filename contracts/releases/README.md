# Release contract

These files define what Wayfinch's update server, update client and Setup must agree on. The [update policy](../../docs/update-policy.md) explains the rules and the decisions still open. Nothing here ships to users.

| File | Purpose |
| --- | --- |
| [release.schema.json](release.schema.json) | The release description, schema 1 |
| [metadata.schema.json](metadata.schema.json) | The signed metadata, a profile of TUF 1.0 |
| [channels.json](channels.json) | Channels, their products and the publication limits |
| [examples/release.json](examples/release.json) | A readable description. Its hashes are made up. |
| [cases.json](cases.json) | Accepted and refused cases with the expected decision |
| [fixtures.py](fixtures.py) | Builds and signs every case with new keys |
| [releases.py](releases.py) | The reference validator |

Module entries follow the [module contract](../../docs/module-contract.md). The schema refers to its definition and the validator calls its checks, so both folders must stay together.

## Use the cases

You need Python 3.11 or later. Run these from the repository root.

```sh
python -m pip install -r windows/requirements-release.txt
python contracts/releases/fixtures.py target/release-fixtures
python contracts/releases/releases.py target/release-fixtures/accept-update
```

The second command needs a new folder. It writes one subfolder for each case.

| Path | Contents |
| --- | --- |
| `case.json` | The time, trigger, client state and expected decision |
| `trusted-root.json` | The root the client already trusts |
| `repository/metadata/` | Signed metadata as the server would publish it |
| `repository/targets/` | The release description, package and modules |
| `previous.json` | The saved release in `restore` cases, or an earlier published one in `publication` cases |

Point your implementation at a folder, use the time in `case.json` and compare its decision with `expect`. Match the refusal code as well as the refusal. `expect_state` lists saved values that matter for that case.

The packages contain only a signed manifest with an empty file list. They test authorization. Setup's own package checks need a real package from [release_package.py](../../windows/release_package.py).

The [loopback rehearsal](../../docs/offline-features.md#rehearse-an-update-on-loopback) uses two real portable development builds. `prepare_update` returns the same decision and saved state as `check_update` plus the verified payload for an update. This lets a consumer check the archive contents and stage only the accepted downloads without fetching them again. Persist the returned trust state even after a refusal. A later installation must recheck authorization.

## Test

```sh
python -m unittest discover -s contracts/releases
```

Two tests also compare the results with the TUF project's Python client and with `jsonschema`. They are skipped unless you run `python -m pip install tuf jsonschema`.
