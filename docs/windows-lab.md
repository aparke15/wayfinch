# Windows test lab

The lab gives Wayfinch testers a clean Windows 11 PC they can break and reset. Each environment is a Hyper-V virtual machine with a standard account and no network by default. Personal profiles and real default-browser choices never enter it.

**Status · Scripts ready, virtual machines not yet tried.** The checks that need no virtual machine pass. Nobody has built an image yet, because that needs [four approvals from the PC's owner](#set-up-the-host).

## Choose an environment

| Environment | Use it for | It cannot show |
| --- | --- | --- |
| **Clean VM** | Install, update, going back, uninstall, first run, recovery and each feature combination on a standard account | Windows Hello, security keys, real graphics, battery or sleep |
| **Coexistence VM** | Preview, beta and Brave side by side. Which one owns each shortcut, Windows entry and profile | The same hardware limits |
| **Windows Sandbox** | A quick look at whether a package installs and opens | Standard account behavior, restarts, updates across sessions or a different Windows build |
| **Physical PC** | Windows Hello, security keys, multiple monitors, high DPI, sleep and sandbox checks on supported hardware | Fast resets. See the [separate plan](#physical-devices) |

Windows Sandbox signs in as [an administrator account](https://learn.microsoft.com/en-us/windows/security/application-security/application-isolation/windows-sandbox/windows-sandbox-configure-using-wsb-file) and loses everything when it closes. Setup [refuses to run elevated](distribution.md#install), so it may refuse there. We have not tried it. A Sandbox result never counts as clean-account evidence.

## Set up the host

You need Windows 11 Pro, Enterprise or Education, 60 GB free on an NTFS drive other than the system drive, and 8 GB of spare memory for each running VM. This command changes nothing and shows what is missing.

```powershell
powershell -ExecutionPolicy Bypass -File .\windows\lab\lab.ps1 Check
```

The owner of the PC then does four things.

1. **Turn on Hyper-V.** Run this in an elevated PowerShell window, then restart Windows.

   ```powershell
   Enable-WindowsOptionalFeature -Online -FeatureName Microsoft-Hyper-V-All -All
   ```

2. **Download a Windows 11 x64 ISO** and check that its terms cover this testing. The Enterprise evaluation from the [Microsoft Evaluation Center](https://www.microsoft.com/en-us/evalcenter/evaluate-windows-11-enterprise) lasts 90 days and needs no product key. It requires registration.

   That page also says Windows 11 Enterprise needs a Microsoft account sign-in. The lab makes local accounts instead, so read the terms with that in mind. An ISO for an edition you already have a license to run in a VM is the alternative.
3. **Accept the Windows license and build the image.** Run this elevated. The switch accepts the terms on your behalf, because Windows won't show them again.

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\windows\lab\lab.ps1 Build -Root E:\WayfinchLab -WindowsIso E:\iso\windows11.iso -AcceptWindowsLicense
   ```

   If the ISO holds several editions, the command lists them. Pick one with `-Edition`.
4. **Choose who runs the lab.** Use an elevated window, or add the tester's account to **Hyper-V Administrators** and sign in again. Membership gives full control of every VM on the PC. The account that ran Build must also run the other commands, because Windows encrypts the VM passwords for it.

Build creates `lab-admin` for the scripts and `lab-tester`, a member of Users only, for every test. Their passwords are random and stay in the lab folder. The VM signs in to `lab-tester` by itself, so that password is also readable inside the VM.

## Run a test

The examples below leave out `powershell -ExecutionPolicy Bypass -File`. Use a copy of a [finished bundle folder](distribution.md#3-build-the-zip) for `-Package`.

```powershell
.\windows\lab\lab.ps1 New -Root E:\WayfinchLab -Name clean-1
.\windows\lab\lab.ps1 Run -Root E:\WayfinchLab -Name clean-1 -Scenario Install -Package E:\packages\0.1.0.2
.\windows\lab\lab.ps1 Run -Root E:\WayfinchLab -Name clean-1 -Scenario Update -Package E:\packages\0.1.0.3
.\windows\lab\lab.ps1 Run -Root E:\WayfinchLab -Name clean-1 -Scenario Uninstall
.\windows\lab\lab.ps1 Reset -Root E:\WayfinchLab -Name clean-1
```

| Command | What it does |
| --- | --- |
| `New` | Makes an environment from the image and saves a checkpoint named **Ready** |
| `Run` | Sends the package, operates the shipped Setup window as `lab-tester`, opens the browser once, then checks and collects |
| `Collect` | Records the state after you have tested something by hand |
| `Reset` | Discards everything since **Ready**, including uncollected results, and leaves the VM off |
| `Remove` | Deletes one environment. Collected results stay |
| `List` | Shows this lab's environments |

Make several environments to work in parallel, such as one for each of the four feature combinations. Run one test at a time in each. Add `-NetworkSwitch "Default Switch"` to `New` when a test needs the internet, such as protection updates.

The commands act only on VMs that carry this lab's ID and keep their disks in its folder. They refuse the system drive, a Git checkout and any folder with other files in it.

### Read the results

Every run gets its own folder under `results\<name>` in the lab folder.

- `result.json` has each check, the Windows build, the package version and hashes, and the state before and after. It records names, versions and Windows entries, never profile contents.
- `environment.json` has the image details, the Windows license state and any app crashes.
- `failure.png` shows the desktop if a run stopped early.

`Run` fails unless the account is standard, the default app choices are unchanged and other browsers are left alone. After an uninstall it also checks that the program files and Windows entries are gone and the profile folder is still there.

## Preview, beta and Brave together

```powershell
.\windows\lab\lab.ps1 New -Root E:\WayfinchLab -Name side-by-side -Preview E:\packages\0.1.0.3 -Brave E:\packages\BraveBrowserStandaloneSilentSetup.exe
```

Get Brave's offline installer yourself, accept its terms and keep its file name. The lab checks Brave's signature before using it. If the installer asks for an administrator, the run stops after ten minutes.

**The beta slot is empty.** The [proposed beta identity](windows-identity.md) awaits the owner's approval, and no beta package exists yet. Once both are ready, add its names, folders and Windows IDs to [products.json](../windows/lab/products.json) and teach [run.ps1](../windows/lab/guest/run.ps1) to install that package. Until then `-Beta` is refused, and the environment records what is missing.

### Default browser choices

Automated runs only read the defaults and fail if they change. To test a real choice, open a VM in Hyper-V Manager, choose the browser in Windows Settings as a person would, open a link from another app, and use `Collect`. Reset it afterwards. Never do this on a PC someone uses.

## Physical devices

Use a spare PC with no personal account, or erase one first. Keep it separate from the VMs and record its model, Windows build, graphics card, TPM, camera or fingerprint reader, and security key model.

Hyper-V can pass the host's Windows Hello, passkeys and security keys to a VM through [WebAuthn redirection](https://techcommunity.microsoft.com/blog/virtualization/understanding-device-redirection-changes-in-hyper-v-virtual-machine-connection-e/4563944). **Leave that box unchecked in the connection window.** It would bring someone's real credentials into a test and would not test Windows Hello on that PC.

| Setup | Try | Expected |
| --- | --- | --- |
| Standard account, test identity, PIN only | Create a passkey, sign out, sign in, then cancel once | Windows asks for the PIN. Canceling leaves the page usable |
| The same with face or fingerprint | Sign in, fail recognition, fall back to the PIN | Fallback works and nothing is saved twice |
| Security key, then a second one | Register, sign in, use the wrong key, remove it halfway | Clear errors, and a retry works |
| Private window | Create and use a passkey, close every private window, sign in again | Cookies are gone. A passkey stays with Windows or the key, and the site still asks for it |
| Preview, beta and Brave installed | Repeat one sign-in in each | Site sessions stay separate |
| Sleep, restart and a second monitor at another scale | Repeat a sign-in and move the window | Prompts appear in front of the right window |

Use throwaway test accounts, and never a personal passkey. B9 owns sign-in results. A7 and B10 can book the same PC for sandbox and display checks. Between testers, delete the test accounts' passkeys from Windows Settings, reset the security keys and remove the Windows account.

**Still needed:** one PC with a TPM and a Windows Hello camera or fingerprint reader, two FIDO2 security keys from different makers, and a second monitor. Someone also has to own the bookings.

## Keep it current

- Rebuild with a new ISO in a new folder at least monthly. A disconnected VM gets no Windows fixes, and an evaluation image expires.
- Check `license` in `image\image.json` after building. We have not confirmed that an evaluation activates offline, or that its activation carries over to each environment. If it does not, build with `-NetworkSwitch`.
- Free space first. Each environment can grow to 80 GB.

## Test the lab

```powershell
powershell -ExecutionPolicy Bypass -File .\windows\lab\test-lab.ps1
```

The [tests](../windows/lab/test-lab.ps1) take under a minute and need no Hyper-V or elevation. They check the refusals, the generated files, the order of VM operations against recorded stand-ins, and whether snapshots notice a bad install. They also drive the real Setup window through install, update, uninstall and a failure, with simulated actions on a hidden desktop. That part needs what [building a bundle](distribution.md#build-a-bundle) needs.

They cannot show that Windows installs from the answer file, that the VM commands work, that the tester's desktop opens or that Brave installs without asking for an administrator. The first real build has to prove those.
