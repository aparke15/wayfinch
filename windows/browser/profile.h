// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_PROFILE_H_
#define WAYFINCH_PROFILE_H_

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/supports_user_data.h"
#include "base/threading/sequence_bound.h"
#include "base/values.h"
#include "chrome/browser/ui/browser_window/public/browser_collection_observer.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"

namespace content {
class BrowserContext;
}

namespace wayfinch {
class Blocking;
class Worker;
class CaptureSession;

// The browser context owns this adapter. Calls arrive on the UI sequence.
// The worker serializes changes and Recall. A separate sequence owns the
// active blocker so network decisions never queue behind a database search.
class Profile : public base::SupportsUserData::Data,
                public BrowserCollectionObserver {
 public:
  using Reply = base::OnceCallback<void(base::DictValue)>;
  static base::WeakPtr<Profile> For(content::BrowserContext* context);
  ~Profile() override;

  void Inspect(Reply reply);
  base::CallbackListSubscription ObserveChanges(
      base::RepeatingClosure callback);
  void Appearance(base::DictValue change, Reply reply);
  // Only the first visible New Tab of a fresh profile gets automatic setup.
  bool TakeWelcome();
  void Change(std::string id,
              int action,
              std::string rules,
              std::string revision,
              Reply reply);
  void Import(std::string id,
              std::string encoded,
              std::string revision,
              Reply reply);
  void ReviewRules(std::string rules,
                   std::string revision,
                   bool save,
                   Reply reply);
  void ChangeException(std::string origin,
                       std::string revision,
                       bool allow,
                       Reply reply);
  bool BlockingActive() const { return !blocking_.is_null(); }
  const base::DictValue& LastBlock() const { return last_block_; }
  void Search(std::string query, base::OnceCallback<void(std::string)> reply);
  void Forget(std::string address, Reply reply);
  uint64_t ResultsEpoch() const { return results_epoch_; }
  bool RecordingActive() const { return starting_ || !!capture_; }
  void Recording(bool start,
                 std::string sensitive,
                 std::string excluded,
                 Reply reply);
  bool Owns(content::BrowserContext* context) const;
  void MayCapture(std::vector<std::string> addresses,
                  base::OnceCallback<void(bool)> reply);
  void Capture(base::DictValue report, base::WeakPtr<CaptureSession> session);
  bool MayBlock() const { return !filter_ready_ || !blocking_.is_null(); }
  void Check(std::string url,
             std::string top,
             std::string kind,
             std::string method,
             base::OnceCallback<void(bool)> done);

 private:
  explicit Profile(content::BrowserContext* context);
  void Publish(std::unique_ptr<Blocking> blocking);
  void CancelRecording();
  bool HasRegularWindow() const;
  void OnBrowserClosed(BrowserWindowInterface* browser) override;

  base::SequenceBound<Worker> worker_;
  bool welcome_available_ = false;
  // Queue the first check behind startup. An enabled profile must never
  // bypass a rule merely because the engine is still compiling it.
  bool filter_ready_ = false;
  base::OnceClosureList initial_checks_;
  base::SequenceBound<std::unique_ptr<Blocking>> blocking_;
  uint64_t filter_epoch_ = 0;
  base::DictValue last_block_;
  bool starting_ = false;
  uint64_t generation_ = 0;
  uint64_t results_epoch_ = 0;
  std::unique_ptr<CaptureSession> capture_;
  base::ScopedObservation<GlobalBrowserCollection, BrowserCollectionObserver>
      windows_{this};
  base::RepeatingClosureList changed_;
  base::WeakPtrFactory<Profile> weak_factory_{this};
};
}  // namespace wayfinch
#endif
