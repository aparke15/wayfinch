# Signing and hosting

This is the owner's guide to choosing a publisher identity, a signing service and a place to host downloads. **Nothing here has been set up.** No account exists, no terms were accepted and no money was spent. The owner makes every choice and does the onboarding.

Prices and rules were read from the linked pages on 31 December 2026, in US dollars before tax. "Updated" is the date a page gives for itself. Paragraphs marked **Inference** are our reading, not a provider's statement.

[Recommendation](#recommendation) · [Decisions](#decisions-for-the-owner) · [Signing options](#signing-options) · [Hosting](#hosting) · [Who can do what](#who-can-do-what) · [Recovery](#recover-or-revoke-access) · [Onboarding](#onboarding-steps) · [Unknowns](#what-we-could-not-establish)

## Recommendation

| Need | Choice | Approximate cost |
| --- | --- | --- |
| Publisher signature | Microsoft Artifact Signing, Basic tier | $9.99 a month |
| Update signing key | A separate hardware-protected key in Azure Key Vault Premium | $5 a month per key |
| Downloads | Cloudflare R2 with separate staging and production buckets on a project domain | Under $1 a month at the sizes below |
| Fallback downloads | GitHub Releases, with immutable releases turned on | $0 |

That is about $180 a year plus a domain, which we did not price.

**This path depends on location.** An individual must be in the United States or Canada. An organization has a [longer country list](#eligibility-for-artifact-signing). If neither fits, use the [fallback](#if-artifact-signing-is-not-available).

**Use an existing eligible company if there is one. Otherwise verify as an individual.** An individual certificate shows the owner's legal name, city, state or province, and country to anyone who inspects a signed file. If that is unacceptable, form the company first. Switching later means a new identity and probably a fresh start on SmartScreen reputation.

**Start identity verification first.** Microsoft quotes 1 to 30 business days and does not expedite requests. [E5](windows-mvp-work.md#2e--signed-delivery) needs the result.

No option removes the SmartScreen warning from the first downloads. Plan for it in the trial instructions.

## Decisions for the owner

1. **Publisher.** Individual or company, given that the name becomes public.
2. **Location.** Is that person or company eligible for Artifact Signing?
3. **Second person.** Who can stop downloads and hold recovery material? [This is needed before the public beta](#where-a-second-person-is-needed).
4. **Domain.** Which name will serve downloads? Wait for the product name from [B1](windows-mvp-work.md#2b--everyday-browsing), because installed copies will depend on the address.
5. **Budget.** Approve the monthly costs and a spending alert.

## Signing options

Wayfinch needs two kinds of signature. They answer different questions and should not share a key.

| Signature | Who checks it | What it proves |
| --- | --- | --- |
| Publisher signature | Windows | Who published Setup, the launcher and the DLLs |
| Update signature | The installed Setup | That a package belongs to this Wayfinch channel |

[Today's development key](distribution.md#1-create-a-signing-key-once) is an update key only. E1 owns the rules for release metadata, key rotation and expiry. This page covers who holds the keys.

### Compare publisher signatures

| Option | Price | Who can get it | Identity check and lead time | Fit |
| --- | --- | --- | --- | --- |
| [Artifact Signing](https://learn.microsoft.com/en-us/azure/artifact-signing/quickstart) (updated 20 Nov 2026) | [$9.99 a month for 5,000 signatures](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-change-sku), then $0.005 each | Individuals in the US and Canada, organizations in listed countries | Government ID and face check. Organizations also need business records. 1–30 business days, or longer if documents are requested | **Recommended** |
| [Certum Open Source, cloud](https://certum.store/open-source-code-signing-on-simplysign.html) | $58, [one year](https://www.certum.eu/en/cert_offer_code_signing/). Limit of 5,000 signatures a month | [Individuals only](https://support.certum.eu/en/code-signing-required-documents/), with a public open source project linked to them | ID, utility bill and project address. 1–5 days | First fallback |
| [SSL.com Individual](https://www.ssl.com/products/software-integrity/code-signing/iv/) | $129 a year, plus key storage. Use with Azure Key Vault adds $75 | Individuals, with no business required | [Government ID and a photo holding it](https://www.ssl.com/faqs/ssl-ov-validation-requirements/). 3–5 days | Second fallback |
| [Certum Standard, cloud](https://certum.store/standard-code-signing-in-the-cloud.html) | $249 | Listing refers to organization verification | Not checked in detail | Company fallback |
| Extended Validation (EV) | [$400 or more a year](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) (updated 10 Nov 2026) | Mostly registered businesses | Stricter checks | No SmartScreen advantage |
| [SignPath Foundation](https://signpath.org/terms) | Free | Open source projects it accepts | Reviews the project and its reputation | Does not fit yet |
| [Microsoft Store](https://learn.microsoft.com/en-us/windows/apps/publish/publish-your-app/msi/app-package-requirements) | [No registration fee](https://learn.microsoft.com/en-us/windows/apps/publish/partner-center/open-a-developer-account) | Individuals and companies | Government ID and selfie, or business documents | Does not fit today's installer |

Notes behind the table:

- **SSL.com's own cloud signing** starts at [20 signatures for $20 a month](https://www.ssl.com/guide/esigner-pricing-for-code-signing/), and each file counts as one. That is a poor match for a browser with many DLLs.
- **SignPath** wants a project that is already released in the form to be signed, with every component open source and a build that can be traced to source. Signing a modified upstream program requires a visible fork whose upstream publishes signed builds. Its certificate names SignPath Foundation as publisher.
- **The Store's EXE route** needs one standalone, silent `.exe` or `.msi`. Wayfinch ships Setup beside a separate package. Microsoft's comparison also marks Artifact Signing as not eligible for the Store, so that route would need another certificate.
- **Ordinary certificates** issued since 1 March 2026 last [at most 460 days](https://cabforum.org/working-groups/code-signing/requirements/). Multi-year offers involve reissuing.

### Eligibility for Artifact Signing

Microsoft's setup page lists these places for public certificates:

- **Organizations.** United States, Canada, the European Union, United Kingdom, Australia, New Zealand, Japan, South Korea, Singapore, Switzerland, Norway and Israel.
- **Individuals.** United States and Canada only.

Another Microsoft page gives a shorter list for organizations: the US, Canada, EU and UK. The setup page is newer and more specific, so we used it. A company elsewhere on the longer list should confirm in the portal before relying on it.

Other conditions Microsoft states:

- The Azure subscription must be [paid](https://learn.microsoft.com/en-us/azure/artifact-signing/faq). Free, trial and sponsored subscriptions are refused.
- An individual needs a billing account of type **Individual**. Its legal name and address must match the ID, or for the address a utility bill or bank statement.
- An organization needs a website, two email addresses on its own domain and a business identifier. A named representative also verifies with government ID.
- Signing resources cannot move to another subscription or tenant. **Choose individual or company before creating anything.**

### What SmartScreen will do

[Microsoft's SmartScreen page](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) (updated 17 Aug 2026) says:

- New signed files can still warn, showing the verified publisher name. Standard and EV certificates behave the same.
- There is no exact threshold. Clearing the warning can take several weeks and hundreds of clean installs.
- Signing every release with the same identity can carry reputation forward. Unsigned files start again each time.
- Consumers' reputation cannot be requested or bought.

**Inference.** A small private trial will probably see warnings throughout. Smart App Control on Windows 11 can block unsigned files outright, so sign the DLLs as well as Setup and the launcher.

### How the recommended service protects the key

Microsoft [generates and holds the key in certified hardware](https://learn.microsoft.com/en-us/azure/artifact-signing/concept-certificate-management) (updated 24 Nov 2026). Nobody can export it. Certificates renew daily and last 72 hours, so each signature needs a timestamp to stay valid.

Two limits matter:

- **Trust outside Windows.** Microsoft says these certificate authorities are leaving the common CA database and are no longer in its Trusted Root Program. Windows still trusts them through a separate platform list. **Inference:** a non-Windows tool may not recognize the signature.
- **Quota.** All profiles in the account share 5,000 signatures a month. We had no kit to count. E5 should count the files to sign before choosing how often to sign. A build with 300 files would allow about 16 full signings. Leave files already signed by Microsoft alone.

Use the **Public Trust Test** profile for routine pipeline tests. Windows does not trust it. Use the **Public Trust** profile for staging candidates and releases. Basic includes one of each.

### Where the update key lives

Create a separate RSA key of at least 3,072 bits in Azure Key Vault Premium. Azure lists it as [hardware-protected](https://learn.microsoft.com/en-us/azure/key-vault/keys/about-keys). The [public price list](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20'Key%20Vault'%20and%20armRegionName%20eq%20'eastus') shows $5 a month per key in East US, plus $0.15 per 10,000 operations. Use a different key, in a different vault, for staging. A staging-only software key is cheaper and acceptable if the production build never trusts it.

Setup already requires RSA keys of 3,072 bits or more. The build command reads a local protected file today, so [E5](windows-mvp-work.md#2e--signed-delivery) must add remote signing and test it.

**Keep a recovery key outside Azure.** Key Vault backups [restore only to the same subscription and geography](https://learn.microsoft.com/en-us/azure/key-vault/general/backup). Losing the Azure account would therefore take the publisher identity and the update key together. Put an offline recovery key on two hardware tokens in separate places, if E1's policy lets installed copies trust one. That trust must ship in the first signed release. It cannot be added after the main key is lost.

Turn on [purge protection](https://learn.microsoft.com/en-us/azure/key-vault/general/soft-delete-overview) for the production vault. It is off by default, and without it a deleted key can be erased early.

### If Artifact Signing is not available

1. **An individual elsewhere** can try Certum Open Source. The certificate shows the person's name with "Open Source Developer". Ask Certum about country limits and whether a browser built on Brave qualifies.
2. **If Certum refuses,** use SSL.com Individual with the key in Azure Key Vault. Ask whether the $75 charge recurs.
3. **A company elsewhere** can use a standard organization certificate. Microsoft estimates $150–300 a year.

The hosting and access plan stays the same.

## Hosting

### Size the downloads

A full package is about 580 MB. These figures assume four updates a month for every active user, with no smaller update files.

| Active users | Data a month | R2 | Bunny, Europe and North America | Azure Blob in East US |
| ---: | ---: | ---: | ---: | ---: |
| 100 | 232 GB | $0 | $2 | $11 |
| 1,000 | 2.3 TB | $0 | $23 | $178 |
| 10,000 | 23.2 TB | $0 | $232 | $1,652 |

This is transfer only. Sources: [R2](https://developers.cloudflare.com/r2/pricing/), [Bunny standard network](https://bunny.net/pricing/cdn/) at $0.01 per GB, and [Azure's price list](https://prices.azure.com/api/retail/prices?$filter=serviceName%20eq%20'Bandwidth'%20and%20armRegionName%20eq%20'eastus'%20and%20priceType%20eq%20'Consumption') for internet routing after 100 free GB.

**Storage is small.** Keeping both the ZIP and the `.wfu` uses about 1.16 GB per release. Twenty retained releases use 23.2 GB, which costs about $0.26 a month on R2 after its 10 GB allowance. R2 storage rises from $0.015 to $0.0185 per GB on 1 January 2027 for new subscriptions. The estimate uses the new price, and the difference is not worth rushing for.

**Requests are small too.** R2 includes 10 million reads a month. Even 100 partial requests per download at 10,000 users makes 4 million.

If all 10,000 users updated within one day, the average rate would be about 540 megabits a second. R2's default account limit is up to 100 gigabits. On a 25 Mbps connection, one package takes a little over three minutes.

### Compare hosts

| Host | In its favor | Against it |
| --- | --- | --- |
| **Cloudflare R2** | No transfer charge, tokens limited to chosen buckets, [locks against overwriting](https://developers.cloudflare.com/r2/buckets/bucket-locks/) | One more account to protect |
| **GitHub Releases** | Free, already used by the project, [2 GiB per file with no stated bandwidth limit](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases), [immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases) | [Excessive use can be throttled](https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies). Shares its fate with the source account |
| **Bunny** | Simple prices | Transfer costs grow with users |
| **Azure Blob** | Same account as signing | Highest cost, and one lost account stops everything |

GitHub Releases alone is enough for a small private trial if its public visibility is acceptable. R2 is the better main host because staging can be private, and because stopping downloads does not need access to the source repository.

### Staging and production

| Location | Contents | Access |
| --- | --- | --- |
| Staging packages | Test and candidate builds | Private, on a staging address |
| Staging metadata | Staging channel description | Private |
| Production packages | Released files, never overwritten | Public to read, locked after upload |
| Production metadata | The current release and any pause | Public to read, replaceable |
| GitHub Releases | A copy of each production package | Public, immutable |

Use a separate bucket for each R2 row. R2 tokens can be limited to buckets, so the token that uploads packages cannot change the current release.

Points for [E3](windows-mvp-work.md#2e--signed-delivery):

- **Use a project domain for R2.** Cloudflare says the free `r2.dev` address is for testing and is rate limited. Turn it off on every bucket, because it bypasses access rules on the project domain.
- **Expect no edge caching for full packages.** The [cache limit is 512 MB](https://developers.cloudflare.com/cache/concepts/default-cache-behavior/) on Free, Pro and Business plans. A 580 MB file will be read from R2 each time. That adds no transfer charge but may be slower far from the bucket.
- **Keep staging files out of the cache.** Cloudflare warns that cached private files can become public if an access rule is later removed. Send `Cache-Control: no-store`.
- **Plan how a staging copy signs in.** A browser login page will not work for the updater. E3 and E4 need another form of access.
- **Decide on the fallback address before the first signed release.** Installed copies can only use GitHub if they already know to look there.

The host is not trusted to decide what is genuine. Installed copies must reject anything without a valid update signature, whichever address it came from.

## Who can do what

Four permissions stay separate: approving code, signing, publishing and pausing. One person may hold several, but each uses its own credential.

| Role | Can | Cannot | Held by |
| --- | --- | --- | --- |
| **Account owner** | Manage billing, assign access, revoke certificates | Sign by default. Azure's Owner role [does not include signing](https://learn.microsoft.com/en-us/azure/artifact-signing/tutorial-assign-roles) | Owner, on an account used for nothing else |
| **Identity verifier** | Submit and renew the publisher identity | Sign | Owner, assigned only when needed |
| **Release approver** | Approve one signing job | Change the files in that job | Owner, plus the second person when available |
| **Signing job** | Sign publisher files and the update package | Publish, assign access or read a key | Automation only |
| **Package publisher** | Add packages to R2 | Sign or change the current release | Automation only |
| **Release publisher** | Upload signed metadata | Sign or replace packages | Automation after approval |
| **Emergency contact** | Stop downloads | Sign, publish or change code | Second person |
| **Build machine, contributors and coding agents** | Prepare unsigned builds | Hold any credential above | — |

An account owner can grant themselves the other permissions, so this separation limits mistakes and stolen automation credentials. It does not stop a stolen owner account. Protect that account with two hardware security keys, no SMS codes and no daily use.

### How signing should run

1. The build machine uploads an unsigned candidate to the staging bucket. Do not use GitHub Actions files for this, since [read access to the repository is enough to download them](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts).
2. A signing job starts from a protected release tag in a protected GitHub environment. The approver compares the candidate's hash with the build record.
3. After approval, GitHub gets a [short-lived Azure sign-in](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-azure). No Azure password is stored. Limit it to this repository and environment.
4. The job signs, checks every signature, records the hashes and stops. A separate job publishes.

E5 must sign the module DLLs before the host is built with their hashes, then sign the host and Setup before sealing the package. That means at least two approvals per release.

In the environment settings, turn off administrator bypass. Pin every third-party action to a commit. [Required reviewers](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments) are available for this public repository on any plan.

Send [signing records](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-sign-history) to storage the signing job cannot delete. After each release, compare the count with the files you expected to sign.

### Where a second person is needed

One person can complete onboarding, build, sign, publish and run the private trial. Asking for two approvals from one person adds nothing.

| Need | Without a second person | When it matters |
| --- | --- | --- |
| **Someone else can stop downloads** | A bad release keeps spreading while the owner is asleep or unreachable | **Before the public beta** |
| **Someone else holds recovery material** | Illness or a lost device can end updates for everyone | **Before the public beta** |
| **Independent release approval** | A stolen owner account can approve its own malicious release. GitHub can block self-approval only when another reviewer exists | Strongly advised for the beta, needed before wide release |
| **Independent security review** | The project checks its own work | Already required by [F2](windows-mvp-work.md#2f--trial-and-public-beta) |

The emergency contact need not be a developer. They need a tested instruction sheet, their own account and a second way to reach the owner. Until someone accepts, keep the release to a trial small enough to contact directly.

**An individual identity cannot be handed over.** This is an inference from the personal ID and face check. A second person could keep updates running with the recovery key, but new files would need their own publisher name. A company can name another representative, which is the strongest practical reason to use one.

## Recover or revoke access

### Prepare before the first signed release

- Create [two emergency Microsoft accounts](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-emergency-access), as Microsoft recommends. Give each a hardware key stored in a different place.
- Save Cloudflare, GitHub and domain registrar recovery codes offline. Use two security keys on each account.
- Record the subscription, vault, bucket and domain names in a private runbook. Do not put them in this repository.
- Turn on domain auto-renewal and transfer lock. Whoever controls the domain controls where installed copies look for updates.
- Give the emergency contact a sealed copy of the runbook and one set of recovery material.
- Rehearse stopping downloads, removing the signing job's access and restoring an owner sign-in. Repeat every six months.

Microsoft starts reminders 60 days before an identity check expires. Signing stops if it lapses. Put the date in two calendars.

### If something goes wrong

| Event | First action | Then |
| --- | --- | --- |
| **Bad release, keys safe** | Publish a signed pause under E1's policy | Ship a fixed build with a higher number |
| **Pause cannot be signed** | Disable the production package address in Cloudflare | Remove the GitHub copy too if the release is harmful |
| **Signing job misused** | Remove its signing roles and its GitHub trust in Azure | Stop downloads, compare signing records and revoke affected certificates |
| **R2 token leaked** | Revoke the token | Compare every production file with the release record |
| **Update key exposed** | Disable it in Key Vault and stop downloads | Follow E1's key rotation rules with the recovery key |
| **Owner account stolen** | Use an emergency account to block it and end its sessions | Treat signing, publishing and source as compromised until checked |
| **Azure account lost or suspended** | Keep existing downloads available if they are safe | Use the recovery key for updates and a fallback certificate for new files |
| **Cloudflare account lost** | Point installed copies to GitHub, if the client supports it | Rebuild hosting and move the domain |

Disabling the package address also stops new feature downloads. Installed browsers keep working. Copies already downloaded are unaffected.

**Revoking a certificate is a last resort.** Microsoft says it [cannot be reversed](https://learn.microsoft.com/en-us/azure/artifact-signing/how-to-cert-revocation) and invalidates every file signed with that certificate from the chosen time. It needs the subscription Owner role and the portal. Daily certificates limit the damage, but a good release signed with the same certificate would fail too. Sign unrelated releases on different days where practical.

Deleting a signing profile does not revoke past signatures. Revoking a publisher certificate does not disable the update key. A serious compromise needs both responses.

## Onboarding steps

The owner does these in order. Steps 1–6 can start now.

1. **Choose the publisher** and confirm eligibility. Preview what the certificate will show before submitting.
2. **Ask someone to be the emergency contact.** Agree what they can do and how to reach each other.
3. **Create a dedicated Azure account and paid subscription.** For an individual, set the billing account type to Individual and match the ID exactly. Add two hardware keys and a spending alert.
4. **Create the emergency accounts** and test each once.
5. **Create the Artifact Signing account** on Basic. Billing starts now and the first month is not prorated. Give yourself the Identity Verifier role.
6. **Submit the public identity request.** Do the ID and face check promptly. Email links expire after seven days, and an organization gets three attempts at extra documents. Do not submit duplicates.
7. **After approval, create two certificate profiles:** Public Trust Test and Public Trust. Remove the Identity Verifier role.
8. **Create the production and staging vaults and keys.** Turn on purge protection in production. Make the offline recovery key once E1's policy is agreed.
9. **Set up Cloudflare R2** with the four buckets, locks on production packages and separate tokens. Connect the domain when the product name is settled.
10. **Protect GitHub.** Turn on immutable releases, protect release tags and create the signing environment with a required reviewer.
11. **Connect the signing job** with the test profile first. Sign one harmless file, check it on a clean PC and confirm the record appears.
12. **Rehearse** a stop, an access removal and a recovery. Record the results, then hand the names and settings to E3 and E5 privately.

**Done means** a clean Windows PC shows the expected publisher on a timestamped test file, the emergency contact has stopped a staging download, and an emergency account has signed in.

If identity verification fails, delete the signing account to stop the charge and use the [fallback](#if-artifact-signing-is-not-available).

## What we could not establish

- **The owner's eligibility.** This page does not record a location or company status.
- **The real verification time.** Microsoft's setup page says 1–30 business days. Another of its pages says a few.
- **How long SmartScreen will warn.** Microsoft gives no threshold.
- **How many files need signing.** No release kit was available to count.
- **Whether remote update signing works.** The key type should fit Setup's check. Nothing was run.
- **Certum's country limits** and its view of a Brave-based browser. The page does not say.
- **Whether SSL.com's Key Vault charge recurs.** Its checkout page does not make this clear.
- **DigiCert's current price.** Its page blocked our request.
- **Company formation and tax costs.** These depend on location and need local advice.
- **Real download speeds.** We calculated sizes and costs but tested no host.
- **Rights to distribute the Brave-based build.** A certificate or host does not settle this. See [before a public release](distribution.md#before-a-public-release).
