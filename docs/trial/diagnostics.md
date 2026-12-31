# Opt-in diagnostics

**Draft. Awaiting owner approval and qualified review.**

**Wayfinch has no diagnostics export and sends no trial report.** A tester copies the values they choose into the form below, reads it back and sends it through the [private channel](reporting.md#send-a-private-report). Agreeing in the consent form doesn't mean agreeing to every report. A blank answer is always fine.

Engine services are a separate matter. The [privacy disclosure](privacy.md#what-leaves-your-pc) covers those. Brave's own broken-site form isn't a trial route. It sends the site's address to Brave (S19), so don't use it.

## Allowed fields

This list is complete. If a value isn't here, leave it out.

| Field | Allowed value | Where to find it |
| --- | --- | --- |
| Tester code | `T-` and the assigned number | Coordinator |
| Report date | Date only, no time | |
| Wayfinch version | Four numbers, such as `0.1.0.3` | Settings → About |
| Wayfinch build | Whole number | Settings → About → Manage installation |
| Engine versions | Brave Core and Chromium numbers | Settings → About |
| Copy type | Installed or portable | |
| Windows version | Release and build number, such as `25H2`, `26200` | Run `winver`. Leave out the registered owner shown there. |
| PC type | x64, and memory rounded to 8, 16, 32 or 64+ GB | Windows Settings |
| Display | Number of screens and scale percentage | Windows Settings |
| Window type | Regular or private | |
| Area | One choice from the form | |
| Site category | One choice from the form. Never the site's name | |
| Feature state | For each feature, not added, off, on, or could not start | Manage features |
| Recall recording | Not recording or recording | Manage features |
| Shields | Up or down when the problem happened | Shields button |
| Protection component | Component name and version | Settings → About → Browser components |
| Network sandbox | The **Sandbox** value and whether **Lowbox/AppContainer** has an entry | `brave://sandbox/`, Network Service row |
| Setup step | Install, update, go back, change choices or uninstall, and the window's main heading | Setup. Leave out the details below the heading, which can include folder names. |
| Error code | Code only, such as `ERR_CONNECTION_RESET` | Error page |
| Result | Wrong display, didn't work, froze, closed, data missing or other | |
| Frequency | Once, sometimes or every time | |
| Steps | Up to 10 short steps using neutral words and `SITE-A`, `SITE-B` | Your own words |
| Assistive technology | Only if it matters to the problem and you want to say | Your own words |

## Never leaves the PC

Don't include these in a report, attachment, screenshot, public issue or follow-up, even if someone asks.

- **Addresses.** Full or partial web addresses, domain and site names, IP addresses.
- **Page content.** Page text, titles, images, form entries, search terms, downloaded files and their names.
- **Recall data.** Search terms, results, saved pages, visit times, page counts, sensitive and excluded site lists, `recall.db` and related files, `recall.key`, `recall.rules`.
- **Rules.** Request blocking rules, `blocking.txt` and any site exception.
- **Browsing records.** History, bookmarks, open or closed tabs, cookies, passwords, passkeys, account names, site permissions.
- **Raw captures.** Screenshots, screen recordings, copied `brave://version` pages, network logs, HAR files, crash dumps, `debug.log`, installation records, registry exports, profile files or folders.
- **Identifiers.** PC name, Windows user name, folder paths, serial numbers, advertising or installation IDs, exact times.

Encryption or hashing doesn't make an item on this list acceptable. A tester can't waive the list for one report. Changing it means updating the disclosure and asking for new consent.

## Diagnostic form

Copy this into the private channel. Delete lines you don't want to answer.

```text
Tester code:
Report date:
Wayfinch version and build:
Brave Core and Chromium versions:
Installed or portable:
Windows release and build:
Memory (8 / 16 / 32 / 64+ GB):
Screens and scale:
Window (regular / private):
Area (tabs / search / sign-in / permissions / downloads / media / printing /
      settings / blocking / Recall / protection / setup / accessibility / other):
Site category (news / shopping / video / social / documents / games /
      reference / other / not a site problem):
Request blocking (not added / off / on / could not start):
Recall (not added / off / on / could not start):
Recall recording (no / yes):
Shields (up / down):
Protection component and version:
Network sandbox value and AppContainer entry (yes / no):
Setup step and main heading:
Error code:
Result (wrong display / didn't work / froze / closed / data missing / other):
Frequency (once / sometimes / every time):
Steps, using SITE-A for any site:
Assistive technology, if relevant:

[ ] I chose to send this report.
[ ] I read it and found no address, title, page text, search term, Recall
    data, rule, folder path or name.
```

## When support receives too much

1. Don't open attachments, forward the message or copy its contents into another system.
2. Tell the privacy lead that it happened, without repeating the content.
3. Ask the tester for a clean report. Explain what kind of item needs to go.
4. Delete the original from the channel, including its trash, and confirm this to the tester. Tell them about any copies the provider keeps.
5. Record the date, type of data and deletion. Don't record the data.

For a public issue, a repository administrator should remove the content and its edit history. Hiding a comment isn't enough. If a password or access token was exposed, the tester should change it immediately.

## When the allowed fields aren't enough

Reproduce the problem with a synthetic profile and a page from the test pack. The engineering owner can collect logs from that test environment. If it can't be reproduced, record it as unreproduced with its frequency and version. Don't ask the tester for a forbidden item.
