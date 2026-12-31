// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/distribution.h"

#include <windows.h>

#include <array>
#include <string>
#include <string_view>

#include "base/base_paths.h"
#include "base/command_line.h"
#include "base/files/file.h"
#include "base/files/file_path.h"
#include "base/path_service.h"
#include "base/process/launch.h"
#include "base/process/process.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/win/registry.h"

namespace wayfinch {
namespace {
// These names must match windows/setup/Contracts.cs and WindowsShell.cs.
constexpr wchar_t kFolder[] = L"Wayfinch Development";
constexpr wchar_t kApplications[] = L"Software\\RegisteredApplications";
constexpr wchar_t kApplication[] = L"Wayfinch Development";
constexpr wchar_t kClient[] =
    L"Software\\Clients\\StartMenuInternet\\Wayfinch Development";
constexpr wchar_t kCapabilities[] =
    L"Software\\Clients\\StartMenuInternet\\Wayfinch Development\\Capabilities";
constexpr wchar_t kAssociations[] =
    L"Software\\Clients\\StartMenuInternet\\Wayfinch Development\\Capabilities"
    L"\\URLAssociations";
constexpr wchar_t kClass[] = L"Software\\Classes\\WayfinchDevelopmentHTML";
constexpr wchar_t kClassCommand[] =
    L"Software\\Classes\\WayfinchDevelopmentHTML\\shell\\open\\command";
constexpr wchar_t kUninstall[] =
    L"Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\"
    L"Wayfinch.Development";
constexpr wchar_t kProgId[] = L"WayfinchDevelopmentHTML";
constexpr wchar_t kMarker[] = L"WayfinchInstall";
constexpr wchar_t kOwner[] = L"Wayfinch.Development|";
constexpr wchar_t kOpenArguments[] =
    L" --no-first-run --no-default-browser-check -- \"%1\"";

struct Layout {
  explicit Layout(const base::FilePath& local)
      : programs(local.Append(L"Programs")),
        root(programs.Append(kFolder)),
        current(root.Append(L"Current")),
        browser(current.Append(L"browser")),
        executable(browser.Append(L"wayfinch.exe")),
        setup(root.Append(L"WayfinchSetup.exe")) {}

  const base::FilePath programs;
  const base::FilePath root;
  const base::FilePath current;
  const base::FilePath browser;
  const base::FilePath executable;
  const base::FilePath setup;
};

// Links and other reparse points could lead out of the install folder.
bool IsPlain(const base::FilePath& path, bool directory) {
  const DWORD attributes = ::GetFileAttributesW(path.value().c_str());
  return attributes != INVALID_FILE_ATTRIBUTES &&
         !(attributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
         !!(attributes & FILE_ATTRIBUTE_DIRECTORY) == directory;
}

bool IsInstalled(const Layout& layout, const base::FilePath& running) {
  return layout.executable.IsAbsolute() &&
         base::FilePath::CompareEqualIgnoreCase(running.value(),
                                                layout.executable.value()) &&
         IsPlain(layout.programs, true) && IsPlain(layout.root, true) &&
         IsPlain(layout.current, true) && IsPlain(layout.browser, true) &&
         IsPlain(layout.executable, false) && IsPlain(layout.setup, false);
}

bool HasText(const base::win::RegKey& key,
             const wchar_t* name,
             const std::wstring& expected) {
  std::wstring found;
  return key.ReadValue(name, &found) == ERROR_SUCCESS &&
         base::FilePath::CompareEqualIgnoreCase(found, expected);
}

bool HasText(HKEY user,
             const wchar_t* path,
             const wchar_t* name,
             const std::wstring& expected) {
  base::win::RegKey key;
  return key.Open(user, path, KEY_QUERY_VALUE) == ERROR_SUCCESS &&
         HasText(key, name, expected);
}

std::wstring Owner(const Layout& layout) {
  return base::StrCat({kOwner, layout.root.value()});
}

// The same form Setup accepts in a release: four decimal numbers up to 65535,
// without signs, spaces or leading zeros.
bool IsVersion(std::string_view text) {
  const auto parts = base::SplitStringPiece(text, ".", base::KEEP_WHITESPACE,
                                            base::SPLIT_WANT_ALL);
  if (parts.size() != 4) {
    return false;
  }
  for (const auto part : parts) {
    unsigned number = 0;
    if (!base::StringToUint(part, &number) || number > 65535 ||
        base::NumberToString(number) != part) {
      return false;
    }
  }
  return true;
}

// Any program run by this user can write here, so the result is only text to
// show. It never decides what the browser may do.
std::string ReadVersion(const Layout& layout, HKEY user) {
  base::win::RegKey key;
  if (key.Open(user, kUninstall, KEY_QUERY_VALUE) != ERROR_SUCCESS ||
      !HasText(key, kMarker, Owner(layout)) ||
      !HasText(key, L"InstallLocation", layout.root.value())) {
    return {};
  }
  // Room for the longest version and its terminator. Windows refuses to return
  // anything longer.
  std::array<wchar_t, sizeof("65535.65535.65535.65535")> data = {};
  DWORD size = sizeof(data);
  DWORD type = REG_NONE;
  if (key.ReadValue(L"DisplayVersion", data.data(), &size, &type) !=
          ERROR_SUCCESS ||
      type != REG_SZ || size % sizeof(wchar_t)) {
    return {};
  }
  std::wstring_view text(data.data(), size / sizeof(wchar_t));
  if (text.ends_with(L'\0')) {
    text.remove_suffix(1);
  }
  if (!base::IsStringASCII(text)) {
    return {};
  }
  std::string version(text.begin(), text.end());
  return IsVersion(version) ? version : std::string();
}

// Another program could hold the same names, and a portable copy could run
// beside an installed one. Require Setup's owner marker and this exact path.
bool IsRegistered(const Layout& layout, HKEY user) {
  const std::wstring owner = Owner(layout);
  const std::wstring command =
      base::StrCat({L"\"", layout.executable.value(), L"\"", kOpenArguments});
  return HasText(user, kApplications, kApplication, kCapabilities) &&
         HasText(user, kClient, kMarker, owner) &&
         HasText(user, kClass, kMarker, owner) &&
         HasText(user, kAssociations, L"http", kProgId) &&
         HasText(user, kAssociations, L"https", kProgId) &&
         HasText(user, kClassCommand, L"", command);
}

Distribution Inspect(const Layout& layout,
                     const base::FilePath& running,
                     HKEY user) {
  Distribution result;
  result.installed = IsInstalled(layout, running);
  if (result.installed) {
    result.registered = IsRegistered(layout, user);
    result.version = ReadVersion(layout, user);
  }
  return result;
}

bool Start(const Layout& layout,
           const base::FilePath& running,
           HKEY user,
           SetupAction action) {
  // Deny writes, deletion and renaming from the checks until Windows has mapped
  // the program.
  const base::File pinned(layout.setup,
                          base::File::FLAG_OPEN | base::File::FLAG_READ |
                              base::File::FLAG_WIN_EXCLUSIVE_WRITE);
  const Distribution state = Inspect(layout, running, user);
  if (!pinned.IsValid() || !state.installed ||
      (action == SetupAction::kDefaults && !state.registered)) {
    return false;
  }
  base::CommandLine command(layout.setup);
  command.AppendSwitch(action == SetupAction::kManage ? "manage" : "defaults");
  base::LaunchOptions options;
  // The default would be the browser's own folder, which Setup must be able to
  // replace.
  if (!base::PathService::Get(base::DIR_SYSTEM, &options.current_directory)) {
    return false;
  }
  options.grant_foreground_privilege = true;
  return base::LaunchProcess(command, options).IsValid();
}

bool Locate(base::FilePath& local, base::FilePath& running) {
  return base::PathService::Get(base::DIR_LOCAL_APP_DATA, &local) &&
         base::PathService::Get(base::FILE_EXE, &running);
}
}  // namespace

Distribution ReadDistribution() {
  base::FilePath local;
  base::FilePath running;
  return Locate(local, running)
             ? Inspect(Layout(local), running, HKEY_CURRENT_USER)
             : Distribution();
}

bool OpenSetup(SetupAction action) {
  base::FilePath local;
  base::FilePath running;
  return Locate(local, running) &&
         Start(Layout(local), running, HKEY_CURRENT_USER, action);
}
}  // namespace wayfinch
