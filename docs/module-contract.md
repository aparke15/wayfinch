# Module contract

**Status: contract 1, proposed.** The shipped preview does not use it yet. It lets a small browser download know about optional features that it does not include. The files are in [contracts/modules](../contracts/modules): a [schema](../contracts/modules/schema.json), [examples](../contracts/modules/examples) and a [reference validator](../contracts/modules/validate.py).

[Three separate facts](#three-separate-facts) · [Module entry](#module-entry) · [Refusals](#refusals) · [One profile](#what-one-profile-gets) · [Changing a module](#changing-a-module) · [Use the examples](#use-the-examples) · [Work for later assignments](#work-for-later-assignments)

## Three separate facts

| Fact | Where it is recorded | What it does not mean |
| --- | --- | --- |
| **Supported.** This browser build may load this exact file. | A module entry, compiled into the browser and repeated in the signed release description | That the file is available |
| **Supplied.** The file is included in a download, or can be fetched. | `packages/<id>.dll` in the signed package manifest, or a `target` beside the entry | That anyone chose the feature |
| **Chosen.** This profile added the feature, and turned it on or left it off. | `modules.json` in the profile | That the file exists, the service is running or recording is allowed |

One shared copy serves every profile, at `browser/wayfinch-modules/<id>.dll`. The path always comes from the ID. No entry, profile or web page can supply one.

**The browser's compiled entries decide what it loads.** A release description can help fetch or withdraw a module. It can never add one to a browser that is already built, so a changed module always needs a new browser build.

## Module entry

The [release description](#what-the-release-supplies) has a `modules` list. Each item holds an `entry`, defined here, and an optional `target`, defined by the update policy.

```json
{
  "target": "releases/12/blocking.dll",
  "entry": {
    "id": "blocking",
    "version": "1.0.0",
    "size": 3423232,
    "sha256": "4444444444444444444444444444444444444444444444444444444444444444",
    "host": {"min_build": 12, "max_build": 12},
    "privileges": ["network-filter"]
  }
}
```

| Field | Rule |
| --- | --- |
| `id` | Up to 32 lowercase letters, digits and hyphens, starting with a letter. Permanent. Never reuse one for another feature. |
| `version` | Three numbers without leading zeros. For people and publication checks. Clients never compare it. |
| `size` | Exact bytes, from 1 to 64 MiB |
| `sha256` | Lowercase SHA-256 of the finished file, after publisher signing |
| `host` | First and last browser build that may use this file, both included |
| `privileges` | Exactly the reviewed set for this ID, in any order |

Every field is required and unknown fields are refused. The host's native interface version is not listed. The loader still checks it, with the module mask, after the hash.

Set `max_build` to a build you have tested, never to a distant future one. A later release can repeat the entry with a wider range when the file has not changed.

### IDs and privileges

| ID | Privilege | What it allows |
| --- | --- | --- |
| `blocking` | `network-filter` | See each request's address, type and method with its top-level page, and answer allow or block |
| `recall` | `page-read` | Read page text while an approved recording session runs |
| `recall` | `profile-storage` | Keep its encrypted index, key and site lists in the profile. The key and lists are protected by the Windows account. |

A privilege records what was reviewed. **It is not a sandbox.** Both modules are native code with the browser's own rights. Consent and permission checks stay in the host.

`vault` and `scripts` are reserved in the profile registry. They have no package, so an entry for either is refused. To add a module or privilege, review it, then change the table in the validator and the compiled list together. A module that gains a privilege must pause until the person agrees again. Contract 1 cannot record that agreement, so it does not allow the change.

## Refusals

**A module problem never refuses the browser.** It removes the affected module and leaves the others alone.

| Code | Example | What is left out |
| --- | --- | --- |
| `module-invalid` | Missing or unknown field, bad value, reversed range, or listed twice | That module, including both copies |
| `module-unknown` | An ID this host does not offer | That module |
| `module-privileges` | More or fewer privileges than reviewed | That module |
| `module-host` | The build is outside the host range | That module |
| `module-mismatch` | The size or hash differs from the entry | That file |
| `module-unlisted` | A file under `packages/` without an entry | That file |
| `profile-unreadable`, `pauses-unreadable` | A damaged or newer settings file | Every optional feature in that profile. Leave the file unchanged. |
| `module-version` | A version was reused or lowered | Publication only. Clients do not check it. |

Publication is stricter: any single refusal stops it. A release description whose `modules` is not a list of at most 16 items is refused as a whole by the update policy with `release-invalid`.

Setup must still refuse a package whose bytes differ from its own signed manifest. `module-mismatch` covers a file that matches the manifest and not the entry.

## What one profile gets

The validator reports the [host facts from the feature manager design](feature-manager.md#what-the-native-host-must-report).

| Fact | Values |
| --- | --- |
| `profile` | `absent`, `off`, `on` or `unreadable` |
| `pause` | null, `incompatible`, `missing` or `withdrawn` |
| `file` | `none`, `ready` or `damaged`, after checking the shared file against the entry |
| `supply` | `included`, `download`, `none` or `withdrawn` |
| `start` | Whether the host may **try** to start the feature. It does not mean the feature is running. |

`start` is true only when the profile says on, no pause applies, the exact file is present and it has not been withdrawn. Downloads, failures and running services are live events, so they are outside this contract.

### Pauses

Save a pause in `module-pauses.json`, beside `modules.json`. The [registry format](modules.md#four-separate-decisions) stays at version 1, so an earlier browser can still read it.

```json
{"version": 1, "paused": [{"id": "blocking", "reason": "missing"}]}
```

| When a feature is on and | Reason |
| --- | --- |
| Its file was withdrawn | `withdrawn` |
| This build has no usable entry | `incompatible` |
| There is an entry and no shared file | `missing` |

A damaged file is a failure to repair, so it does not create a pause.

1. **To pause,** save the feature as off, then write the record. If the second step is lost, the feature is simply off.
2. **To resume,** start the service, save the feature as on, then remove the record. If a record remains, the pause wins and the person is asked again.
3. **To turn off or remove,** remove the record too.

A matching file never clears a pause. Resuming Recall never resumes recording. An older browser ignores this file and sees the feature as off.

The [profile worker](../windows/browser/profile.cc) checks missing and unsupported files on startup. The [Rust registry](../core/src/modules.rs) reads and saves the pause file, including recovery if a resume was interrupted. The [browser exercise](../windows/test-pauses.mjs) runs against a build with both packages and one with neither supported. Authenticated withdrawal delivery still belongs to the update client.

### Withdrawn versions

A release description never changes, so a withdrawal cannot live in the entry. It names the file's `sha256` in signed metadata that a browser can fetch later. The examples pass these hashes as `withdrawn`.

- Refuse to install or start that file. Stop it if it is running.
- Remember a withdrawal once it has been authenticated. It is permanent, even if a later list leaves it out.
- Bring the feature back with a new file and version in a new browser build. It then waits for **Resume**.

The [update policy](update-policy.md#withdraw-a-module) carries this list. A release already on offer may still list a withdrawn file, so a withdrawal never waits for a new browser build. A new build that lists one is refused at publication.

## Changing a module

- A version names one file and one file has one version. Any change to the bytes needs a higher version, including signing the file again. Publish the same signed file again when nothing changed, rather than rebuilding it.
- To return to old code in a new release, give it a new version.
- Going back to the saved browser uses that release's own entries, so the module file can go back too.
- Leaving a module out of a release drops support. Its profile choices and data stay.

For each shared file, an update does one of three things.

| Plan | When |
| --- | --- |
| `keep` | The new build supports the same hash |
| `update` | It supports another hash, and that file is included or can be fetched |
| `pause` | Anything else, including a withdrawn file |

A feature that was off stays off in every case.

## What the release supplies

The validator reads two fields of the release description: `build` and `modules`. It uses `target` only to know that a file can be fetched. Channel, product, platform, release version, signatures, expiry and rollback belong to the update policy. Build numbers must be unique and increase within one channel, because `host` compares them.

The [release contract](../contracts/releases/README.md) uses this schema and these checks directly. Its planner also confirms that a download is really there.

## Use the examples

You need Python 3.11 or later. Nothing else is required. Run these from the repository root.

```powershell
python contracts/modules/validate.py
python -m unittest discover -s contracts/modules
```

The first command checks every example. To check a release before publication, pass its description. Repeat `--previous` for every release already published.

```powershell
python contracts/modules/validate.py release.json --previous earlier.json --file blocking=blocking.dll
```

Each example is complete on its own. Read the inputs, apply your code and compare the result with `expect`.

| Folder | Inputs | Expected |
| --- | --- | --- |
| [supported](../contracts/modules/examples/supported) | Release, supplied `files`, `shared` files, `withdrawn` hashes, `profile` and `pauses` | Facts for each module |
| [refused](../contracts/modules/examples/refused) | The same, with one thing wrong | The refusal, and facts for everything else |
| [changes](../contracts/modules/examples/changes) | `previous` and new release, supplied `files`, `installed` hashes and `withdrawn` hashes | Publication refusals and the plan for each shared file |

`release` holds only the two fields used here. A null `profile` or `pauses` means that the file does not exist. Start with [none supplied](../contracts/modules/examples/supported/none-supplied.json), [one supplied](../contracts/modules/examples/supported/blocking-supplied.json), [both supplied](../contracts/modules/examples/supported/both-supplied.json) and [an incompatible module](../contracts/modules/examples/refused/host-too-new.json).

The hashes match the small text files in [payloads](../contracts/modules/payloads), so download tests can serve them. One is an altered copy of the same size. They are not libraries. Loading tests need real modules from [packages.py](../windows/packages.py).

## Work for later assignments

The [portable development exercise](offline-features.md) now covers one host, signed offline targets and a user-selected file. The installed preview still uses its original package format.

| File | What must change | Assignment |
| --- | --- | --- |
| [packages.py](../windows/packages.py) | Portable builds fix the number and supported entries before compiling. Add publisher signing before freezing the file hashes for distribution. | C3, E5 |
| [feature_delivery.py](../windows/feature_delivery.py) | A signed portable core can omit every optional file. Carry that separation into a supported installation and update format. | C3 |
| [distribute.py](../windows/distribute.py), [distribution_notices.py](../windows/distribution_notices.py) | The portable path includes notices for all supported modules. Integrate that build identity and notice set into the production coordinator. | C3, E7 |
| [packages.cc](../windows/browser/packages.cc) | The portable host accepts a verified local import. Add hosted delivery and a maintenance path for safely replacing a known earlier file. Keep the check on open files before loading. | C4, C5 |
| [Payload.cs](../windows/setup/Payload.cs) | Accept a supported module that is not included. Verify a shared file against its entry. Today a separately downloaded one is an unknown file, and the installation fails its check. | C5, C6 |
| [Deployment.cs](../windows/setup/Deployment.cs), [DeploymentSafety.cs](../windows/setup/DeploymentSafety.cs) | Follow the plan above. Today `RequireSources` stops an update or a return when a module file is missing. | C6 |
| [DeploymentModules.cs](../windows/setup/DeploymentModules.cs) | Recognize and remove a shared file that was downloaded separately. | C5, C6 |
| [SetupForm.cs](../windows/setup/SetupForm.cs) | Describe supported and included features separately. | C6, C7 |
| [profile.cc](../windows/browser/profile.cc) | Apply authenticated withdrawals to running services and check them during maintenance. Startup already handles missing and incompatible packages. | C6, C7 |
| [modules.rs](../core/src/modules.rs) | Keep the registry compatible with earlier readers and the pause reasons aligned with the update client. | C6, C7 |

Installed preview copies cannot take these packages. Their Setup accepts only the current `catalog.json`, and stops when an installed module is missing. Keep `catalog.json` unchanged in preview packages, or move people to the separate beta product as [planned](windows-identity.md).

## Limits

- Software running as the same Windows user can change shared files, saved choices and saved pauses. The browser still loads only files that match its compiled entries.
- A profile that was closed throughout a gap has no pause record. If the feature was left on and a matching file has returned by the next start, it starts. Setup would need to keep a record for the whole installation to prevent this.
- The contract does not cover the format of a module's data. An older module must refuse newer data without changing it.
