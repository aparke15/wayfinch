// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/packages.h"

#include <windows.h>

#include <array>
#include <optional>
#include <vector>

#include "base/base64.h"
#include "base/base_paths.h"
#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/function_ref.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "base/trace_event/trace_event.h"
#include "crypto/hash.h"
#include "crypto/random.h"
#include "wayfinch/package_hashes.h"

namespace wayfinch {
const Package kBlocking{"blocking", "blocking.dll", kBlockingHash,
                        kBlockingBytes, WAYFINCH_BLOCKING};
const Package kRecall{"recall", "recall.dll", kRecallHash, kRecallBytes,
                      WAYFINCH_RECALL};

namespace {
constexpr Package kBase{"base", "wayfinch.dll", kBaseHash, kBaseBytes, 0};

// The portable development kit has a browser/ directory and a separate
// packages/ directory. Never execute from the latter or from a profile.
base::FilePath Location(const Package& package, bool installed) {
  base::FilePath app;
  if (!*package.digest || !base::PathService::Get(base::DIR_EXE, &app)) {
    return {};
  }
  if (&package == &kBase) {
    return installed ? app.AppendASCII(package.filename) : base::FilePath();
  }
  auto directory = installed ? app.AppendASCII("wayfinch-modules")
                             : app.DirName().AppendASCII("packages");
  const auto attributes = ::GetFileAttributesW(directory.value().c_str());
  if (attributes != INVALID_FILE_ATTRIBUTES &&
      (attributes & FILE_ATTRIBUTE_REPARSE_POINT)) {
    return {};
  }
  return directory.AppendASCII(package.filename);
}

bool Matches(const Package& package, base::File& file) {
  std::array<uint8_t, crypto::hash::kSha256Size> hash;
  return file.IsValid() && file.GetLength() == package.bytes &&
         file.Seek(base::File::FROM_BEGIN, 0) == 0 &&
         crypto::hash::HashFile(crypto::hash::kSha256, &file, hash) &&
         base::HexEncodeLower(hash) == package.digest;
}

// Keep an open file denying writes and deletion from verification through load.
bool Verify(const Package& package,
            const base::FilePath& path,
            base::File& file) {
  if (path.empty() || base::IsLink(path)) {
    return false;
  }
  file = base::File(path, base::File::FLAG_OPEN | base::File::FLAG_READ |
                              base::File::FLAG_WIN_EXCLUSIVE_WRITE);
  return Matches(package, file);
}

bool Copy(base::File& from, base::File& to) {
  if (from.Seek(base::File::FROM_BEGIN, 0) != 0) {
    return false;
  }
  std::vector<uint8_t> buffer(64 * 1024);
  while (true) {
    const std::optional<size_t> read = from.ReadAtCurrentPos(buffer);
    if (!read) {
      return false;
    }
    if (!*read) {
      return true;
    }
    if (!to.WriteAtCurrentPosAndCheck(base::span(buffer).first(*read))) {
      return false;
    }
  }
}

template <typename Function>
Function Symbol(const base::ScopedNativeLibrary& library, const char* name) {
  return reinterpret_cast<Function>(library.GetFunctionPointer(name));
}
}  // namespace

bool Package::Available() const {
  base::File file;
  return Verify(*this, Location(*this, true), file);
}

WayfinchPauseReason Package::StartupIssue() const {
  if (!*digest || bytes <= 0) {
    return WAYFINCH_PAUSE_INCOMPATIBLE;
  }
  const auto target = Location(*this, true);
  if (!target.empty() &&
      ::GetFileAttributesW(target.value().c_str()) == INVALID_FILE_ATTRIBUTES) {
    const DWORD error = ::GetLastError();
    if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) {
      return WAYFINCH_PAUSE_MISSING;
    }
  }
  // A locked, redirected or damaged file remains a load failure. A negative
  // existence check alone must never authorize loading or replacement.
  return WAYFINCH_NO_PAUSE;
}

bool Package::CanInstall() const {
  const auto target = Location(*this, true);
  base::File file;
  return !target.empty() && !base::PathExists(target) &&
         Verify(*this, Location(*this, false), file);
}

namespace {
bool Publish(const Package& package,
             base::FunctionRef<bool(base::File&)> write) {
  const auto target = Location(package, true);
  // Look at the directory again once it exists, so a link is never followed.
  if (target.empty() || base::PathExists(target) ||
      !base::CreateDirectory(target.DirName()) ||
      Location(package, true).empty()) {
    return package.Available();
  }
  // Setup recognizes exactly this name, <package>.dll.<32 lowercase hex>.tmp,
  // as an abandoned copy. Keep DeploymentSafety.cs in step with any change.
  const auto temp = target.AddExtensionASCII(
      base::HexEncodeLower(crypto::RandBytesAsArray<16>()) + ".tmp");
  base::File staged(temp, base::File::FLAG_CREATE | base::File::FLAG_READ |
                              base::File::FLAG_WRITE |
                              base::File::FLAG_WIN_EXCLUSIVE_WRITE |
                              base::File::FLAG_CAN_DELETE_ON_CLOSE);
  if (!staged.IsValid()) {
    return package.Available();
  }
  // Until the copy is verified, Windows discards it even if the browser dies.
  const bool ready = staged.DeleteOnClose(true) && write(staged) &&
                     Matches(package, staged) && staged.Flush() &&
                     staged.DeleteOnClose(false);
  staged.Close();
  // Two profiles may select the same package. Publish a complete verified
  // copy without replacing any existing file, then check the actual winner.
  if (!ready || !::MoveFileExW(temp.value().c_str(), target.value().c_str(),
                               MOVEFILE_WRITE_THROUGH)) {
    base::DeleteFile(temp);
  }
  return package.Available();
}
}  // namespace

bool Package::Install() const {
  if (Available()) {
    return true;
  }
  base::File source;
  if (!Verify(*this, Location(*this, false), source)) {
    return Available();
  }
  return Publish(*this,
                 [&](base::File& staged) { return Copy(source, staged); });
}

const char* PortableCatalog() {
#if defined(WAYFINCH_PORTABLE_CATALOG)
  return WAYFINCH_PORTABLE_CATALOG;
#else
  return "";
#endif
}

size_t Package::ImportLength() const {
  // Bound the development WebUI message before copying or decoding it. The
  // module contract allows larger files on disk than this transfer method.
  if (!*PortableCatalog() || !*digest || bytes < 1 || bytes > 8 * 1024 * 1024 ||
      (this != &kBlocking && this != &kRecall)) {
    return 0;
  }
  return 4 * ((static_cast<size_t>(bytes) + 2) / 3);
}

bool Package::CanImport() const {
  if (!ImportLength()) {
    return false;
  }
  const auto target = Location(*this, true);
  return !target.empty() && !base::PathExists(target);
}

std::string Package::Import(std::string_view encoded) const {
  if (encoded.empty() || encoded.size() != ImportLength()) {
    return "mismatch";
  }
  auto data = base::Base64Decode(encoded);
  if (!data || data->size() != static_cast<size_t>(bytes) ||
      base::HexEncodeLower(crypto::hash::Sha256(*data)) != digest) {
    return "mismatch";
  }
  if (!Publish(*this, [&](base::File& staged) {
        return staged.WriteAtCurrentPosAndCheck(*data);
      })) {
    return "storage";
  }
  return {};
}

base::ScopedNativeLibrary Package::Load() const {
  const auto path = Location(*this, true);
  base::File file;
  if (!Verify(*this, path, file)) {
    return {};
  }
  // The core uses the C runtime shipped beside the executable. Optional
  // packages must never search their own writable folder for dependencies.
  DWORD flags = LOAD_LIBRARY_SEARCH_SYSTEM32;
  if (this == &kBase) {
    flags |= LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR;
  }
  base::ScopedNativeLibrary lib(
      ::LoadLibraryExW(path.value().c_str(), nullptr, flags));
  if (!lib.is_valid()) {
    return {};
  }
  auto version =
      Symbol<decltype(&wayfinch_abi_version)>(lib, "wayfinch_abi_version");
  auto features =
      Symbol<decltype(&wayfinch_module_mask)>(lib, "wayfinch_module_mask");
  if (!version || version() != WAYFINCH_ABI_VERSION || !features ||
      features() != mask) {
    return {};
  }
  return lib;
}

Core::Core() = default;
Core::~Core() = default;

std::unique_ptr<Core> Core::Start() {
  auto core = std::make_unique<Core>();
  auto& lib = core->library_;
  lib = kBase.Load();
  if (!lib.is_valid()) {
    return nullptr;
  }
  core->state = Symbol<decltype(state)>(lib, "wayfinch_module_state");
  core->reconcile =
      Symbol<decltype(reconcile)>(lib, "wayfinch_module_reconcile");
  core->pause_reason =
      Symbol<decltype(pause_reason)>(lib, "wayfinch_module_pause_reason");
  core->change = Symbol<decltype(change)>(lib, "wayfinch_module_change");
  core->load = Symbol<decltype(load)>(lib, "wayfinch_appearance_load");
  core->save = Symbol<decltype(save)>(lib, "wayfinch_appearance_save");
  core->free_string = Symbol<decltype(free_string)>(lib, "wayfinch_free");
  if (!core->state || !core->reconcile || !core->pause_reason ||
      !core->change || !core->load || !core->save || !core->free_string) {
    return nullptr;
  }
  return core;
}

Blocking::Blocking() = default;
Blocking::~Blocking() = default;

std::unique_ptr<Blocking> Blocking::Prepare(const std::string& rules,
                                            Mode mode,
                                            base::DictValue& review) {
  if (rules.size() > 128 * 1024 || rules.find('\0') != std::string::npos ||
      !base::IsStringUTF8(rules)) {
    return nullptr;
  }
  auto service = std::make_unique<Blocking>();
  auto& lib = service->library_;
  lib = kBlocking.Load();
  if (!lib.is_valid()) {
    return nullptr;
  }
  auto prepare =
      Symbol<decltype(&wayfinch_block_prepare)>(lib, "wayfinch_block_prepare");
  auto release = Symbol<decltype(&wayfinch_free)>(lib, "wayfinch_free");
  auto close =
      Symbol<decltype(&wayfinch_block_close)>(lib, "wayfinch_block_close");
  service->check_ =
      Symbol<decltype(&wayfinch_block_decide)>(lib, "wayfinch_block_decide");
  service->exception_ = Symbol<decltype(&wayfinch_block_exception)>(
      lib, "wayfinch_block_exception");
  if (!prepare || !close || !release || !service->check_ ||
      !service->exception_) {
    return nullptr;
  }
  WayfinchBlocker* engine = nullptr;
  std::unique_ptr<char, decltype(release)> json(
      prepare(rules.c_str(), mode == Mode::kRestore,
              mode == Mode::kCheck ? nullptr : &engine),
      release);
  service->engine_ = decltype(engine_)(engine, close);
  if (!json) {
    return nullptr;
  }
  auto report = base::JSONReader::ReadDict(json.get(), base::JSON_PARSE_RFC);
  if (!report) {
    return nullptr;
  }
  review = std::move(*report);
  return engine ? std::move(service) : nullptr;
}

bool Blocking::SetException(const std::string& origin, bool allow) {
  return exception_(engine_.get(), origin.c_str(), allow) == 0;
}

Blocking::Verdict Blocking::Check(const std::string& url,
                                  const std::string& top,
                                  const std::string& kind,
                                  const std::string& method) const {
  uint32_t line = 0;
  const auto decision = check_(engine_.get(), url.c_str(), top.c_str(),
                               kind.c_str(), method.c_str(), &line);
  // Count actual engine calls, including errors, after any startup wait.
  // Kind comes from the fixed list in filter.cc. Never trace addresses,
  // rule text, methods or other page data.
  TRACE_EVENT_INSTANT(TRACE_DISABLED_BY_DEFAULT("network"),
                      "Wayfinch.RequestChecked", "kind", kind, "decision",
                      decision);
  return {decision, line};
}

Recall::Recall() = default;
Recall::~Recall() = default;

std::unique_ptr<Recall> Recall::Start() {
  auto service = std::make_unique<Recall>();
  auto& lib = service->library_;
  lib = kRecall.Load();
  if (!lib.is_valid()) {
    return nullptr;
  }
  service->open_ = Symbol<decltype(open_)>(lib, "wayfinch_recall_open_profile");
  service->search_ = Symbol<decltype(search_)>(lib, "wayfinch_recall_search");
  service->close_ = Symbol<decltype(close_)>(lib, "wayfinch_recall_close");
  service->free_ = Symbol<decltype(free_)>(lib, "wayfinch_free");
  service->review_ = Symbol<decltype(review_)>(lib, "wayfinch_recall_review");
  service->extractor_ =
      Symbol<decltype(extractor_)>(lib, "wayfinch_recall_extractor");
  service->start_ =
      Symbol<decltype(start_)>(lib, "wayfinch_recall_start_reviewed");
  service->permits_ =
      Symbol<decltype(permits_)>(lib, "wayfinch_recall_permits");
  service->capture_ =
      Symbol<decltype(capture_)>(lib, "wayfinch_recall_capture");
  service->stop_ = Symbol<decltype(stop_)>(lib, "wayfinch_recall_stop");
  service->forget_ = Symbol<decltype(forget_)>(lib, "wayfinch_recall_forget");
  if (!service->open_ || !service->search_ || !service->close_ ||
      !service->free_ || !service->review_ || !service->extractor_ ||
      !service->start_ || !service->permits_ || !service->capture_ ||
      !service->stop_ || !service->forget_) {
    return nullptr;
  }
  return service;
}

std::string Recall::Search(const std::string& profile,
                           const std::string& query) const {
  WayfinchRecall* reader = nullptr;
  int32_t status = open_(profile.c_str(), &reader);
  if (status != WAYFINCH_OK) {
    return status == WAYFINCH_MISSING ? "missing" : "unreadable";
  }
  std::unique_ptr<WayfinchRecall, decltype(close_)> store(reader, close_);
  std::unique_ptr<char, decltype(free_)> result(
      search_(store.get(), query.c_str(), 20,
              base::Time::Now().InMillisecondsSinceUnixEpoch()),
      free_);
  return result ? result.get() : "error";
}

base::DictValue Recall::Review(const std::string& profile) const {
  std::unique_ptr<char, decltype(free_)> json(review_(profile.c_str()), free_);
  base::DictValue result;
  if (json) {
    result = base::JSONReader::ReadDict(json.get(), base::JSON_PARSE_RFC)
                 .value_or(base::DictValue());
  }
  result.Set("readable",
             result.FindString("sensitive") && result.FindString("excluded"));
  result.Set("recording", Recording());
  return result;
}

std::u16string Recall::Extractor(bool password_only) const {
  std::unique_ptr<char, decltype(free_)> source(extractor_(password_only),
                                                free_);
  return source ? base::UTF8ToUTF16(source.get()) : std::u16string();
}

bool Recall::StartRecording(const std::string& profile,
                            const std::string& sensitive,
                            const std::string& excluded) {
  if (Recording() || sensitive.find('\0') != std::string::npos ||
      excluded.find('\0') != std::string::npos) {
    return false;
  }
  recorder_ = decltype(recorder_)(
      start_(profile.c_str(), sensitive.c_str(), excluded.c_str()), stop_);
  return Recording();
}

bool Recall::Permits(const std::string& address) const {
  return recorder_ && permits_(recorder_.get(), address.c_str()) == 1;
}

bool Recall::Capture(const base::DictValue& report) {
  // Unix milliseconds exceed base::Value's 32-bit integer range. Emit exact
  // whole numbers so the Rust decoder can reject fractional timestamps.
  auto json = base::WriteJsonWithOptions(
      report, base::OPTIONS_OMIT_DOUBLE_TYPE_PRESERVATION);
  return recorder_ && json && capture_(recorder_.get(), json->c_str()) >= 0;
}

bool Recall::Forget(const std::string& profile, const std::string& address) {
  return !Recording() && address.find('\0') == std::string::npos &&
         forget_(profile.c_str(), address.c_str()) == 0;
}
}  // namespace wayfinch
