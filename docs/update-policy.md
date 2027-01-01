# Update and recovery policy

**Status: proposal for the owner to sign off.** Nothing here changes the shipped preview. The [release contract](../contracts/releases/README.md) holds the schemas, signed test cases and a reference validator for these rules. Choices that need an answer are under [Decisions for the owner](#decisions-for-the-owner).

## The short version

- An installation follows one channel, fixed when it is built.
- The build number decides which release is newer. The server can never move someone to an older build.
- An installation accepts a release only if the channel authorizes it **and** the package has its own valid signature.
- A missing or broken optional feature is paused. The browser update goes ahead.
- Wayfinch never closes itself to update.
- If update checks fail, the installed browser keeps working and says that it could not check.

## Three separate kinds of trust

Each signature answers one question. None of them can stand in for another.

| Check | Question it answers | Key | Checked by |
| --- | --- | --- | --- |
| **Publisher signing** | Who made this program? | The Windows certificate | Windows, and Setup before it runs or installs a program |
| **Package verification** | Are these the exact files we packed? | A package key, RSA 3072 or longer | Setup |
| **Channel authorization** | Should this channel offer this build now? | The channel's metadata keys | The update client, then Setup again |

A stolen targets key cannot ship a new package because it lacks a trusted package signature. A stolen package key cannot reach anyone because no channel authorizes the result. The root lists both sets of keys, so a stolen threshold of root keys breaks both.

## Use TUF

[The Update Framework](https://theupdateframework.github.io/specification/latest/) already covers replayed, frozen, mixed and partly published feeds, plus key replacement. Wayfinch uses its four top-level roles, file format and client steps, with a few extra fields under `wayfinch`.

| File | It says | Key | Longest life |
| --- | --- | --- | --- |
| `root` | Which keys to trust for each job, including package keys | Offline, 2 of 3 people or places | 365 days |
| `targets` | Which release is on offer, its files, the rollout, the restore floor and withdrawn modules | Protected signing service, used with approval | 90 days |
| `snapshot` | Which targets file is current | Online | 14 days |
| `timestamp` | Which snapshot is current, and any pause | Online, signed again every day | 7 days |

This profile narrows TUF in these ways:

- Files are ASCII JSON with sorted names and no spaces. Numbers are whole and not negative. The only escape is `\n`, inside public keys.
- Metadata keys are ECDSA P-256. The .NET Framework that Setup uses can verify them, and it has no Ed25519 support. A key ID is the SHA-256 of the key's canonical JSON.
- Consistent snapshots are always on, so published files never change in place. Each listing carries a length and a SHA-256.
- Delegations are refused.
- Clients ignore unknown metadata fields, as TUF does. If ignoring a new field would be unsafe, give the release description a new schema number.

The signed bytes are the `signed` value as written in the file, with each `\n` escape replaced by one newline byte.

## Channel identity

| Channel | Product | Public | Purpose |
| --- | --- | --- | --- |
| `development` | `Wayfinch.Development` | No | Local fixtures and today's preview |
| `staging` | `Wayfinch.Staging` | No | Rehearsals in E3, E8 and E9 |
| `beta` | `Wayfinch.Beta` | Yes | Testers, then the public beta |

- Setup and the update client contain the channel, product, platform and first root. No setting, file or server response can change them. Moving to another channel means installing another product.
- Each channel has its own root and its own keys. **A key never appears in two channels.** [Publication checks](#publishing) compare the keys themselves, so giving one a new ID does not help.
- The root names the channel and product. Every other metadata file names the channel. The release description names all three, and the package manifest names the product.
- Staging rehearses with its own keys and identity. A release candidate is built once as the beta, then given to testers as a signed file with the rollout at 0%. Its bytes do not change before the public release.

## Release description

[`release.json`](../contracts/releases/examples/release.json) describes one build and never changes after publication.

| Field | Meaning |
| --- | --- |
| `schema` | 1. Unknown fields are refused. |
| `product`, `channel`, `platform` | Must match the installation. |
| `build` | Orders releases within one product. |
| `version` | Four numbers for people to read. Never compared. |
| `profile_floor` | The oldest build that may open a profile this release has used. Never decreases. |
| `urgency` | `routine`, `security` or `critical`. Changes the reminders only. |
| `publisher` | The expected signer. Required for the beta. **Its form is a placeholder until the owner chooses one.** |
| `package` | The file, its size and hash, its manifest hash and the ID of its package key |
| `modules` | Every supported module, up to 16 |

Each module item has an `entry`, defined by the [module contract](module-contract.md#module-entry), and an optional download `target`, defined here. A module without a `target` can still be included in the package.

The whole file must first be valid strict JSON. After that, a bad entry removes only its own module.

The targets file lists descriptions by schema number. To introduce schema 2, publish both until older clients have moved.

## Release order

Setup already records the highest build it has installed. That rule stays.

| Offered build | Result |
| --- | --- |
| Lower than the highest installed | Nothing to do |
| The same, with the same package | Nothing to do. After going back, someone can ask to return to it. |
| The same, with a different package | Refuse |
| Higher | Continue with the pause, rollout and package checks |

Checking for an update never raises the recorded build. Only a finished installation does.

**A withdrawn release cannot be recalled.** Offer an earlier authorized build to people who have not updated, and ship a fix with a higher build to everyone else.

## Checking and installing

1. Load the newest saved root, then fetch each newer one in order. The old keys and the new keys must both sign it.
2. Fetch the timestamp, snapshot and targets. Refuse older versions and expired files.
3. Read the release description and check its identity.
4. Decide whether it is newer, paused or waiting for its rollout group.
5. Download the package and check its hash, signature and manifest.
6. Plan each installed module separately. Save newly withdrawn modules even if no update is on offer.
7. Hand the saved files to Setup. **Setup repeats these checks** and does not take the browser's word for them. If the timestamp expired while a download was waiting, fetch the metadata again. Without a connection, treat the download as a [chosen file](#update-from-a-file).

Save a newer root even if a later step fails, so a revoked key stays revoked.

Check at startup after a short random delay, then about every six hours. Try again later with a growing delay after a failure. Metadata is small enough for metered connections. Ask before downloading a package on one.

### Expired metadata

Never disable or roll back the browser because metadata expired. Show when the last successful check was. After seven days without one, say that Wayfinch cannot confirm it is up to date and suggest checking the connection and the computer's date.

### Update from a file

A chosen file remains the recovery path when the update service is unavailable. The bundle holds the newer roots, `targets.json`, the release description, the package and any modules.

- It needs no timestamp or snapshot, because a person chose it. Everything else still applies, including the root and targets expiry.
- The rollout percentage does not apply. A pause this installation already knows about does.
- Setup says that it cannot tell whether a newer version exists.
- The beta refuses a bare `.wfu`, because its package signature does not show that the channel authorized it.

## Rollout and pause

**Rollout.** Each installation makes a random 32-digit seed and keeps it. Its group is the first 8 hexadecimal digits of `SHA-256("<seed>:<build>")` as a number, modulo 100. A release at 10% reaches groups 0 to 9. The seed and group never leave the computer. Someone who chooses **Check for updates** can skip the wait once the rollout is above 0%.

**Emergency pause.** `paused_through` in the timestamp stops every build up to that number.

1. Set it to the bad build and publish a new timestamp. Clients see it at their next check. It applies to automatic and manual checks, and to a downloaded update that is not installed yet.
2. Sign new targets that withdraw the release or offer a fix with a higher build. The fix is above the pause, so it is not held back.
3. Raise the restore floor if the bad build must not be used again.

The online key can lift a pause, so step 1 only buys time. That key can already freeze a feed, which means pausing gives a thief no new power.

## Restart

Download in the background, then wait until every Wayfinch window is closed. Never close windows, and never restart without a click.

| Urgency | Reminder |
| --- | --- |
| `routine` | A quiet mark on the menu, then a message after 7 days |
| `security` | A message when ready, then once a day |
| `critical` | A message that stays visible until the update is installed |

**Restart to update** warns that private windows will not come back. Recall recording needs fresh approval after any restart.

## Going back

Setup keeps one earlier version. There are two different cases:

- **An installation that did not finish.** Setup restores the earlier files itself, as it does today.
- **A finished update that someone wants to undo.** This always needs a person to choose it.

Setup refuses the second case in three situations:

| Reason | Check |
| --- | --- |
| The saved build has a serious known flaw | It is below the highest `restore_floor` seen |
| It may not be able to read the profile | It is below the highest `profile_floor` of any release that has run here |
| Its package key was revoked | The key is missing from the current root |

Then offer to repair the current version or install a newer one from a file. Keep the profile. The restore floor never stops an installed browser from running. Do not raise it above the newest build known to work.

## Optional features

**No module problem can refuse a browser update.** The validator plans modules only after it has accepted the browser. The plan follows the [module contract](module-contract.md#changing-a-module), and its examples run through both validators.

| Situation | Installed module |
| --- | --- |
| Its hash is unchanged and it supports the new build | Keep |
| A matching file is available | Update |
| It is missing, damaged, incompatible, listed twice or no longer supported | Pause |
| Its entry has an unknown ID, the wrong privileges or another error | Pause |
| The new build's file was withdrawn | Pause, even if the installed file is the same |

A matching file can come from the signed package at `packages/<id>.dll` or from the entry's `target`. Use the included copy first. If one source is damaged, use the other.

A paused feature keeps its data and its profile choices. When a compatible file arrives, the person must turn the feature back on. Other features and profiles are unaffected. The browser contains the hash of each module it can load, so a changed module needs a new browser build.

### Withdraw a module

Add the file's SHA-256 to `withdrawn_modules` in the targets file. Clients then refuse to install or start that file, and stop it if it is running. They save the hash permanently, so publication refuses a list that leaves out an earlier entry.

**Withdrawal does not wait for a new browser build.** The release already on offer can keep listing the withdrawn file, because its description cannot change and clients pause the feature. A **new** build that lists a withdrawn file is refused at publication. A fixed module needs a new file, a new version and a new browser build.

Going back to an earlier browser does not bring a withdrawn module back.

## Changing and revoking keys

Publish a new root signed by enough old **and** new root keys. Remove a key to revoke it. Clients learn about it at their next check, so an offline computer keeps trusting the old key until then or until the root expires.

| Stolen | What the thief can do | Response |
| --- | --- | --- |
| Online key | Hide new releases, or lift a pause | New root with new snapshot and timestamp keys. Clients then reset their version counters. |
| Targets key | Offer any package we already signed, change the rollout, raise the restore floor or withdraw modules permanently. Reaches people through the feed only with the online key too, or through a file they choose. | New root with new targets, snapshot and timestamp keys. Publish clean targets. |
| Package key | Nothing alone | New root without it. Sign a new build with a new key. |
| Targets, online and package keys | Ship a malicious update | Pause, replace every key and publish a clean higher build. Tell people how to check their installation. |
| One root key | Nothing alone | Replace it soon |
| Enough root keys | Everything | People must download a new Setup from the publisher |
| Publisher certificate | Sign programs that look like ours. The update client still refuses them. | Revoke it with the issuer and update `publisher` |

An installed version whose package key was revoked keeps running and can still update. Setup must recognize it by the manifest hash it recorded at installation.

Add a new package key at least one root before its first use. To retire the old one, wait until the saved earlier versions signed with it no longer matter.

## Publishing

Upload the package and modules first, then the release description, targets and snapshot. Replace the timestamp last. A client that arrives early sees the previous release or a missing file, and tries again later.

Before replacing the timestamp, run the publication checks in [releases.py](../contracts/releases/releases.py). They refuse:

- any release a client would refuse, or one with any problem the module contract names
- a reused or lowered module version, compared with earlier releases
- a new build that lists a withdrawn module, or a list that drops an earlier withdrawal
- one key used for two jobs. Snapshot and timestamp may share one.
- any key from another channel
- a public root with fewer than three keys or a threshold below two
- metadata that would last too long
- a beta release without a publisher, or a lower profile floor

Setup and the packaged programs must be publisher-signed before the package is sealed. Their signatures change the bytes that the package lists.

The [loopback update rehearsal](offline-features.md#rehearse-an-update-on-loopback) exercises publication, rollout, pause, retry and partial feature delivery with real portable development packages. Hosted staging and the installed updater remain separate work.

## Answers for B1

These answer [What B1 needs from E1](windows-identity.md#what-b1-needs-from-e1).

| Field | Answer |
| --- | --- |
| `product_id` | Yes, one product is one channel. Metadata also carries a separate `channel` name. Both must match the values compiled into Setup and the client. |
| `build_order` | Confirmed. Builds are ordered within one product. Preview numbers never apply to the beta. |
| `trusted_keys` | Each key ID is the SHA-256 of its public key object. The channel root lists them: four metadata roles, plus `wayfinch.package_keys`. Beta Setup contains only the beta root. Real IDs come from E5. |
| `feed_identity` | `wayfinch.channel`: `beta` for the beta. The root also carries the product. Both are checked before anything else is downloaded. |
| `update_state` | In an `Update` folder inside `install_root`, never in the profile or the registry. Leave `update_state_key` unused. Setup's `state.txt` remains the record of installed builds. |
| `profile_floor` | Yes, as a build number rather than a version. See [Going back](#going-back). |
| `signer` | `publisher` in the release description, once the owner chooses it. `version_company_name` and `listed_publisher` should use the same name. |

B1's table has no staging identity. `Wayfinch.Staging` is this document's placeholder for one.

## With signing and hosting

[Signing and hosting](signing-and-hosting.md) recommends the services. This policy adds these details:

- Its single **update signing key** becomes three service keys: the RSA package key and two P-256 keys, one for targets and one online. Its cost estimate covers one.
- Its **offline recovery key** becomes the root keys. They must be in the first signed release.
- `publisher` names the certificate's identity, never one certificate. The recommended service issues new certificates every day.
- Its emergency contact can stop downloads but cannot sign. That holds back an update without a pause. Installations then report failed checks.

## What later assignments must change

This assignment changes none of these files.

| File | Change | Assignment |
| --- | --- | --- |
| [release_package.py](../windows/release_package.py) | Take the product from the channel. Accept a protected signing service. Write the release description from the finished package. Allow a supported module with no file. | C3, E5 |
| [distribute.py](../windows/distribute.py) | Compile the channel identity and root into Setup in place of one key. Sign programs before sealing. Build the file bundle. Keep the development path separate. | E5, E7 |
| [Payload.cs](../windows/setup/Payload.cs) | Check the package with a key from the channel root. Read TUF metadata, which needs booleans, the `\n` escape and more nesting than its parser allows. Recognize an installed version by its recorded manifest hash. Separate supported modules from supplied files. | C6, E4, E5 |
| [Deployment.cs](../windows/setup/Deployment.cs) | Repeat the update checks before installing. Apply the restore and profile floors before going back. Keep the release description with each version. | C6, E4, E8 |
| [DeploymentSafety.cs](../windows/setup/DeploymentSafety.cs) | Replace `RequireSources`, which stops an update when a module is missing, with the pause above. | C6 |
| [DeploymentState.cs](../windows/setup/DeploymentState.cs) | Record the manifest hash, both floors and withdrawn modules. Pauses stay in each profile, as the module contract says. Read existing records. | C6, E8 |
| [DeploymentModules.cs](../windows/setup/DeploymentModules.cs) | Accept a verified module that was downloaded separately. | C5, C6 |
| [DeploymentSetup.cs](../windows/setup/DeploymentSetup.cs) | Check the publisher before replacing Setup. | E5 |
| [Contracts.cs](../windows/setup/Contracts.cs) | Take the identity from the channel. Add the `Update` folder, which uninstall removes. | B2, E4 |

Two more changes prevent gaps. A new Setup should refuse a package older than itself, because uninstalling erases the recorded build. It should also use whichever root is newer, its own or the saved one.

## Limits

- Software running as the same Windows user can change the installed files, the saved state and the clock. This policy does not defend against it.
- Setting the clock back can hide an expired file. Version checks still refuse older ones.
- Someone who blocks the network can delay an update. Expiry limits how long that goes unnoticed.
- A valid signature says who approved a release. It does not say the browser is free of flaws.

## Decisions for the owner

| Decision | Recommendation | Why |
| --- | --- | --- |
| **Design** | TUF with the profile above | It is reviewed, and existing tools can read our files. The cost is a second small parser in Setup. |
| **Root keys** | Three hardware keys in separate places, any two to sign. At least one held by a second trusted person. | One lost or stolen key is then recoverable. Losing two ends the channel. |
| **Targets key** | One key in the signing service, with approval for each use | The separate package key is a second barrier. Require two signatures if a second approver is available. |
| **Expiry** | 365, 90, 14 and 7 days, with the timestamp signed daily | Shorter periods notice a blocked feed sooner but leave less time to repair ours. |
| **Files with an expired timestamp** | Accept after a person chooses the file, while its targets are current | Recovery must work without our server. A file stops working after 90 days at most. |
| **Manual check during a rollout** | Offer the release above 0% | People who ask get fixes sooner. The first group then includes volunteers beyond the percentage. |
| **Forced restart** | Never, in the beta | Losing someone's work is worse than a visible reminder. Revisit if critical fixes stay uninstalled. |
| **Going back to a flawed build** | Refuse below the restore floor, with no override | An override would undo security fixes. The person can still install a fixed version. |
| **Going back below the profile floor** | Refuse and keep the profile | An older browser could damage it. A separate, empty profile could be offered later. |
| **Who can pause** | The owner and a second named person, through an approved job that uses the online key | Pausing is safe to do early. Until then, the emergency contact can only stop downloads. |

The owner also needs to choose the publisher from E2's options.
