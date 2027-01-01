// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_PACKAGES_H_
#define WAYFINCH_PACKAGES_H_

#include <memory>
#include <string>
#include <string_view>

#include "base/scoped_native_library.h"
#include "base/values.h"
#include "wayfinch/wayfinch.h"

namespace wayfinch {

// The browser owns the entire catalog, including all filenames and hashes.
struct Package {
  const char* id;
  const char* filename;
  const char* digest;
  int bytes;
  uint32_t mask;
  bool Available() const;
  WayfinchPauseReason StartupIssue() const;
  bool CanInstall() const;
  bool Install() const;
  // Only portable test builds offer a local file chooser. The caller can
  // supply bytes, never a path, module identity, or replacement digest.
  size_t ImportLength() const;
  bool CanImport() const;
  std::string Import(std::string_view encoded) const;
  base::ScopedNativeLibrary Load() const;
};
extern const Package kBlocking;
extern const Package kRecall;
const char* PortableCatalog();

// Only regular profiles in the browser process need the Rust core. Do not
// introduce an import in the engine DLL shared with sandboxed child processes.
class Core {
 public:
  Core();
  ~Core();
  static std::unique_ptr<Core> Start();

  decltype(&wayfinch_module_state) state = nullptr;
  decltype(&wayfinch_module_reconcile) reconcile = nullptr;
  decltype(&wayfinch_module_pause_reason) pause_reason = nullptr;
  decltype(&wayfinch_module_change) change = nullptr;
  decltype(&wayfinch_appearance_load) load = nullptr;
  decltype(&wayfinch_appearance_save) save = nullptr;
  decltype(&wayfinch_free) free_string = nullptr;

 private:
  base::ScopedNativeLibrary library_;
};

// Each handle is destroyed using the exact library that created it, before
// releasing the library itself.
class Blocking {
 public:
  enum class Mode { kCheck, kSave, kRestore };
  struct Verdict {
    int decision;
    uint32_t line;
  };
  Blocking();
  ~Blocking();
  // A check or a refused list returns only the review, without a live engine.
  static std::unique_ptr<Blocking> Prepare(const std::string& rules,
                                           Mode mode,
                                           base::DictValue& review);
  bool SetException(const std::string& origin, bool allow);
  Verdict Check(const std::string& url,
                const std::string& top,
                const std::string& kind,
                const std::string& method) const;

 private:
  base::ScopedNativeLibrary library_;
  decltype(&wayfinch_block_decide) check_ = nullptr;
  decltype(&wayfinch_block_exception) exception_ = nullptr;
  std::unique_ptr<WayfinchBlocker, decltype(&wayfinch_block_close)> engine_{
      nullptr, nullptr};
};

class Recall {
 public:
  Recall();
  ~Recall();
  static std::unique_ptr<Recall> Start();
  std::string Search(const std::string& profile,
                     const std::string& query) const;
  base::DictValue Review(const std::string& profile) const;
  std::u16string Extractor(bool password_only) const;
  bool StartRecording(const std::string& profile,
                      const std::string& sensitive,
                      const std::string& excluded);
  void StopRecording() { recorder_.reset(); }
  bool Recording() const { return !!recorder_; }
  bool Permits(const std::string& address) const;
  bool Capture(const base::DictValue& report);
  bool Forget(const std::string& profile, const std::string& address);

 private:
  base::ScopedNativeLibrary library_;
  decltype(&wayfinch_recall_open_profile) open_ = nullptr;
  decltype(&wayfinch_recall_search) search_ = nullptr;
  decltype(&wayfinch_recall_close) close_ = nullptr;
  decltype(&wayfinch_free) free_ = nullptr;
  decltype(&wayfinch_recall_review) review_ = nullptr;
  decltype(&wayfinch_recall_extractor) extractor_ = nullptr;
  decltype(&wayfinch_recall_start_reviewed) start_ = nullptr;
  decltype(&wayfinch_recall_permits) permits_ = nullptr;
  decltype(&wayfinch_recall_capture) capture_ = nullptr;
  decltype(&wayfinch_recall_stop) stop_ = nullptr;
  decltype(&wayfinch_recall_forget) forget_ = nullptr;
  std::unique_ptr<WayfinchRecorder, decltype(stop_)> recorder_{nullptr,
                                                               nullptr};
};

}  // namespace wayfinch
#endif
