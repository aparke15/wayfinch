// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/profile.h"

#include <algorithm>
#include <memory>
#include <optional>
#include <utility>

#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/string_number_conversions.h"
#include "base/task/single_thread_task_runner.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/browser_context.h"
#include "wayfinch/capture.h"
#include "wayfinch/hooks.h"
#include "wayfinch/packages.h"
#include "wayfinch/rules.h"

namespace wayfinch {
namespace {
constexpr char kProfileKey[] = "wayfinch.profile";
constexpr size_t kEditorLimit = 128 * 1024;

Profile* ExistingProfile(content::BrowserContext* context) {
  if (!context || context->IsOffTheRecord()) {
    return nullptr;
  }
  return static_cast<Profile*>(context->GetUserData(kProfileKey));
}

struct RecordingResult {
  base::DictValue status;
  std::u16string extract;
  std::u16string password;
};

struct ChangeResult {
  base::DictValue status;
  bool publish;
  std::unique_ptr<Blocking> blocking;
};

}  // namespace

class Worker {
 public:
  explicit Worker(base::FilePath directory)
      : directory_(std::move(directory)), profile_(directory_.AsUTF8Unsafe()) {}

  bool HasNoProfileData() const { return !base::PathExists(directory_); }

  std::unique_ptr<Blocking> StartBlocking() {
    const int state = RestoreState(kBlocking);
    if (state == WAYFINCH_DISABLED || state == WAYFINCH_ENABLED) {
      rules_.emplace(directory_);
    }
    auto engine = state == WAYFINCH_ENABLED ? rules_->Restore() : nullptr;
    blocking_active_ = !!engine;
    return engine;
  }

  void StartRecall() {
    if (RestoreState(kRecall) == WAYFINCH_ENABLED) {
      recall_ = Recall::Start();
    }
  }

  base::DictValue Inspect() {
    base::DictValue result;
    if (*PortableCatalog()) {
      result.Set("portable", PortableCatalog());
    }
    result.Set("coreUnavailable", !core_);
    result.Set("appearance", Appearance({}));
    result.Set("blocking", Status(kBlocking, blocking_active_));
    result.Set("recall", Status(kRecall, !!recall_));
    if (recall_) {
      result.Set("capture", recall_->Review(profile_));
      if (!capture_error_.empty()) {
        result.Set("captureError", capture_error_);
      }
    }
    result.Set("revision", base::NumberToString(revision_));
    if (rules_ && State(kBlocking) > WAYFINCH_ABSENT) {
      rules_->Inspect(result);
    }
    return result;
  }

  base::DictValue Appearance(base::DictValue change) const {
    // CSS resolves system appearance live. Only the saved mode is needed.
    base::DictValue choice;
    if (core_) {
      std::unique_ptr<char, decltype(&wayfinch_free)> json(
          core_->load(profile_.c_str(), 0), core_->free_string);
      if (json) {
        auto data = base::JSONReader::ReadDict(json.get(), base::JSON_PARSE_RFC);
        if (data && data->FindDict("appearance")) {
          choice = std::move(*data->FindDict("appearance"));
        }
      }
    }
    if (choice.empty()) {
      choice.Set("palette", "Saffron");
      choice.Set("mode", "system");
      choice.Set("unreadable", true);
    } else if (core_ && !change.empty()) {
      // Serialize the read, merge and save on this worker. A mode change
      // cannot undo a newer palette from another window, or vice versa.
      auto updated = choice.Clone();
      updated.Merge(std::move(change));
      auto encoded = base::WriteJson(updated);
      if (encoded && core_->save(profile_.c_str(), encoded->c_str()) == 0) {
        choice = std::move(updated);
      }
    }
    // A damaged appearance file must never hide a live recording indicator.
    choice.Set("recording", recall_ && recall_->Recording());
    choice.Set("blocking", blocking_active_);
    choice.Set("recall", !!recall_);
    return choice;
  }

  ChangeResult Change(std::string id,
                      int action,
                      std::string rules,
                      std::string revision) {
    const Package* package = id == kBlocking.id ? &kBlocking
                             : id == kRecall.id ? &kRecall
                                                : nullptr;
    if (package == &kRecall && recall_ &&
        (action == WAYFINCH_DISABLE || action == WAYFINCH_REMOVE)) {
      // A preference write can fail. Consent is revoked either way.
      recall_->StopRecording();
      capture_error_.clear();
    }
    std::unique_ptr<Blocking> next_blocking;
    base::DictValue review;
    const bool current = revision == base::NumberToString(revision_);
    const bool changed = current && core_ && package &&
                         Apply(*package, action, rules, next_blocking, review);
    const bool publish = changed && package == &kBlocking;
    if (changed) {
      ++revision_;
    }
    if (publish) {
      if (action == WAYFINCH_INSTALL) {
        rules_.emplace(directory_);
      } else if (action == WAYFINCH_REMOVE) {
        rules_.reset();
      }
      blocking_active_ = !!next_blocking;
    }
    base::DictValue result = Inspect();
    result.Set("changed", changed);
    result.Set("stale", !current);
    if (!review.empty()) {
      result.Set("review", std::move(review));
    }
    return {std::move(result), publish,
            publish ? std::move(next_blocking) : nullptr};
  }

  base::DictValue Import(std::string id,
                         std::string encoded,
                         std::string revision) {
    const Package* package = id == kBlocking.id ? &kBlocking
                             : id == kRecall.id ? &kRecall
                                                : nullptr;
    const bool current = revision == base::NumberToString(revision_);
    const int state = package ? State(*package) : -1;
    bool changed = false;
    std::string error;
    if (current && package && core_ &&
        (state == WAYFINCH_ABSENT || state == WAYFINCH_DISABLED)) {
      // Restoring a missing shared copy must never start the feature. An
      // empty payload can only request the existing, verified offline source.
      if (encoded.empty()) {
        if (state != WAYFINCH_DISABLED || !package->Install()) {
          error = "storage";
        }
      } else {
        error = package->Import(encoded);
      }
      if (error.empty()) {
        changed = state == WAYFINCH_DISABLED ||
                  core_->change(profile_.c_str(), package->id, WAYFINCH_INSTALL,
                                true) >= 0;
        if (changed) {
          ++revision_;
          if (package == &kBlocking && !rules_) {
            rules_.emplace(directory_);
          }
        } else {
          error = "profile";
        }
      }
    }
    auto result = Inspect();
    result.Set("changed", changed);
    result.Set("stale", !current);
    result.Set("importError", std::move(error));
    return result;
  }

  ChangeResult ReviewRules(std::string text, std::string revision, bool save) {
    const bool current = revision == base::NumberToString(revision_);
    base::DictValue review;
    std::unique_ptr<Blocking> engine;
    const int state = State(kBlocking);
    if (current && rules_ && state > WAYFINCH_ABSENT) {
      if (!save) {
        Blocking::Prepare(text, Blocking::Mode::kCheck, review);
      } else if (state == WAYFINCH_ENABLED) {
        engine = rules_->Save(text, review);
        if (engine) {
          ++revision_;
          blocking_active_ = true;
        }
      }
    }
    auto result = Inspect();
    result.Set("stale", !current);
    result.Set("changed", save ? !!engine : !review.empty());
    result.Set("review", std::move(review));
    return {std::move(result), !!engine, std::move(engine)};
  }

  base::DictValue ChangeException(const std::string& origin,
                                  const std::string& revision,
                                  bool allow) {
    const bool current = revision == base::NumberToString(revision_);
    const int state = State(kBlocking);
    const bool changed =
        current && rules_ && state > WAYFINCH_ABSENT &&
        (!allow || (blocking_active_ && state == WAYFINCH_ENABLED)) &&
        rules_->ChangeException(origin, allow);
    if (changed) {
      ++revision_;
    }
    auto result = Inspect();
    result.Set("stale", !current);
    result.Set("changed", changed);
    return result;
  }

  std::string Search(const std::string& query) const {
    if (!recall_ || query.empty() || query.size() > 2048 ||
        query.find('\0') != std::string::npos) {
      return "error";
    }
    return recall_->Search(profile_, query);
  }

  base::DictValue Forget(const std::string& address) {
    const bool forgotten = recall_ && recall_->Forget(profile_, address);
    auto result = Inspect();
    result.Set("forgotten", forgotten);
    return result;
  }

  RecordingResult Recording(bool start,
                            const std::string& sensitive,
                            const std::string& excluded) {
    RecordingResult result;
    capture_error_.clear();
    if (recall_ && !start) {
      recall_->StopRecording();
    } else if (start && recall_ && !recall_->Recording() &&
               sensitive.size() <= kEditorLimit &&
               excluded.size() <= kEditorLimit) {
      result.extract = recall_->Extractor(false);
      result.password = recall_->Extractor(true);
      if (result.extract.empty() || result.password.empty() ||
          !recall_->StartRecording(profile_, sensitive, excluded)) {
        result.extract.clear();
        result.password.clear();
        capture_error_ =
            "Recording could not start. Check the site lists and the protected "
            "files in this profile.";
      }
    }
    result.status = Inspect();
    return result;
  }

  bool MayCapture(const std::vector<std::string>& addresses) const {
    return recall_ && recall_->Recording() &&
           std::ranges::all_of(addresses, [this](const auto& address) {
             return recall_->Permits(address);
           });
  }

  bool Capture(base::DictValue report, base::WeakPtr<CaptureSession> session) {
    // Never dereference a UI weak pointer on this worker. A revoked session
    // invalidates reports already queued behind other worker requests.
    if (!session.MaybeValid() || !recall_ || !recall_->Recording()) {
      return true;
    }
    if (recall_->Capture(report)) {
      return true;
    }
    recall_->StopRecording();
    capture_error_ =
        "Recording stopped because Recall could not update the encrypted "
        "index.";
    return false;
  }

 private:
  int RestoreState(const Package& package) const {
    return core_ ? core_->reconcile(profile_.c_str(), package.id,
                                    package.StartupIssue())
                 : -1;
  }

  int State(const Package& package) const {
    return core_ ? core_->state(profile_.c_str(), package.id) : -1;
  }

  base::DictValue Status(const Package& package, bool active) const {
    base::DictValue result;
    const int state = State(package);
    result.Set("state", state);
    if (state == WAYFINCH_DISABLED) {
      switch (core_->pause_reason(profile_.c_str(), package.id)) {
        case WAYFINCH_PAUSE_MISSING:
          result.Set("pause", "missing");
          break;
        case WAYFINCH_PAUSE_INCOMPATIBLE:
          result.Set("pause", "incompatible");
          break;
        case WAYFINCH_PAUSE_WITHDRAWN:
          result.Set("pause", "withdrawn");
          break;
      }
    }
    bool available = package.Available();
    result.Set("available", available);
    result.Set("damaged",
               !available && package.StartupIssue() == WAYFINCH_NO_PAUSE);
    result.Set("bytes", package.bytes);
    result.Set("canInstall", core_ && !available && package.CanInstall());
    result.Set("canImport", core_ && !available && package.CanImport());
    result.Set("active", active);
    return result;
  }

  bool Apply(const Package& package,
             int action,
             const std::string& rules,
             std::unique_ptr<Blocking>& next_blocking,
             base::DictValue& review) {
    std::unique_ptr<Recall> next_recall;
    if (action == WAYFINCH_INSTALL &&
        (State(package) != WAYFINCH_ABSENT || !package.Install())) {
      return false;
    }
    if (action == WAYFINCH_ENABLE) {
      if (State(package) != WAYFINCH_DISABLED) {
        return false;
      }
      // Compile before publishing a successful enable. A failed load cannot
      // turn the preference on or replace a working service.
      if (&package == &kBlocking) {
        if (!rules_ || !(next_blocking = rules_->Save(rules, review))) {
          return false;
        }
      } else if (!(next_recall = Recall::Start())) {
        return false;
      }
    }
    const bool prepared =
        action == WAYFINCH_INSTALL || action == WAYFINCH_ENABLE;
    if (core_->change(profile_.c_str(), package.id, action, prepared) < 0) {
      return false;
    }
    if (&package == &kRecall) {
      recall_ = std::move(next_recall);
    }
    return true;
  }

  const base::FilePath directory_;
  const std::string profile_;
  const std::unique_ptr<Core> core_ = Core::Start();
  uint64_t revision_ = 0;
  std::optional<RuleStore> rules_;
  bool blocking_active_ = false;
  std::unique_ptr<Recall> recall_;
  std::string capture_error_;
};

bool IsUserProfile(content::BrowserContext* context) {
  if (!context || context->IsOffTheRecord()) {
    return false;
  }
  auto* profile = ::Profile::FromBrowserContext(context);
  return profile->IsRegularProfile() && !profile->IsAIChatAgent();
}

base::WeakPtr<Profile> Profile::For(content::BrowserContext* context) {
  if (!IsUserProfile(context) || context->GetPath().empty()) {
    return {};
  }
  auto* profile = ExistingProfile(context);
  if (!profile) {
    auto owned = std::unique_ptr<Profile>(new Profile(context));
    profile = owned.get();
    context->SetUserData(kProfileKey, std::move(owned));
  }
  return profile->weak_factory_.GetWeakPtr();
}

bool IsRecording(content::BrowserContext* context) {
  auto* profile = ExistingProfile(context);
  return profile && profile->RecordingActive();
}

void StopRecording(content::BrowserContext* context) {
  auto* profile = ExistingProfile(context);
  if (profile && profile->RecordingActive()) {
    profile->Recording(false, {}, {}, base::DoNothing());
  }
}

Profile::Profile(content::BrowserContext* context)
    // Independent sequences avoid queueing a new profile's first request
    // behind another profile's search, without a thread per inactive profile.
    : worker_(base::ThreadPool::CreateSequencedTaskRunner(
                  {base::MayBlock(), base::TaskPriority::USER_VISIBLE}),
              context->GetPath().AppendASCII("Wayfinch")) {
  // A new preferences store can still belong to a seeded sample or a profile
  // with existing Wayfinch data. Check on the worker before any writes. Its
  // reply runs on this sequence before the first Appearance reply.
  if (::Profile::FromBrowserContext(context)
          ->GetPrefs()
          ->GetInitializationStatus() ==
      PrefService::INITIALIZATION_STATUS_CREATED_NEW_PREF_STORE) {
    worker_.AsyncCall(&Worker::HasNoProfileData)
        .Then(base::BindOnce(
            [](base::WeakPtr<Profile> self, bool fresh) {
              if (self) {
                self->welcome_available_ = fresh;
              }
            },
            weak_factory_.GetWeakPtr()));
  }
  worker_.AsyncCall(&Worker::StartBlocking)
      .Then(base::BindOnce(&Profile::Publish, weak_factory_.GetWeakPtr()));
  worker_.AsyncCall(&Worker::StartRecall);
}

Profile::~Profile() {
  // Let any request waiting for this profile's startup finish unwinding.
  filter_ready_ = true;
  initial_checks_.Notify();
}

void Profile::Publish(std::unique_ptr<Blocking> engine) {
  ++filter_epoch_;
  last_block_.clear();
  if (engine) {
    blocking_.emplace(base::ThreadPool::CreateSingleThreadTaskRunner(
                          {base::MayBlock(), base::TaskPriority::USER_BLOCKING},
                          base::SingleThreadTaskRunnerThreadMode::DEDICATED),
                      std::move(engine));
  } else {
    blocking_.Reset();
  }
  filter_ready_ = true;
  initial_checks_.Notify();
}

void Profile::Inspect(Reply reply) {
  worker_.AsyncCall(&Worker::Inspect).Then(std::move(reply));
}

bool Profile::TakeWelcome() {
  return std::exchange(welcome_available_, false);
}

base::CallbackListSubscription Profile::ObserveChanges(
    base::RepeatingClosure callback) {
  return changed_.Add(std::move(callback));
}

void Profile::Appearance(base::DictValue change, Reply reply) {
  const bool writing = !change.empty();
  worker_.AsyncCall(&Worker::Appearance)
      .WithArgs(std::move(change))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, bool writing, Reply reply,
             base::DictValue result) {
            if (self && writing) {
              self->changed_.Notify();
            }
            std::move(reply).Run(std::move(result));
          },
          weak_factory_.GetWeakPtr(), writing, std::move(reply)));
}

void Profile::Change(std::string id,
                     int action,
                     std::string rules,
                     std::string revision,
                     Reply reply) {
  if (id == kRecall.id &&
      (action == WAYFINCH_DISABLE || action == WAYFINCH_REMOVE)) {
    ++results_epoch_;
    CancelRecording();
  }
  worker_.AsyncCall(&Worker::Change)
      .WithArgs(std::move(id), action, std::move(rules), std::move(revision))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, Reply reply, ChangeResult result) {
            if (!self) {
              return;
            }
            if (result.publish) {
              self->Publish(std::move(result.blocking));
            }
            self->changed_.Notify();
            std::move(reply).Run(std::move(result.status));
          },
          weak_factory_.GetWeakPtr(), std::move(reply)));
}

void Profile::Import(std::string id,
                     std::string encoded,
                     std::string revision,
                     Reply reply) {
  worker_.AsyncCall(&Worker::Import)
      .WithArgs(std::move(id), std::move(encoded), std::move(revision))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, Reply reply, base::DictValue status) {
            if (self) {
              if (status.FindBool("changed").value_or(false)) {
                self->changed_.Notify();
              }
              std::move(reply).Run(std::move(status));
            }
          },
          weak_factory_.GetWeakPtr(), std::move(reply)));
}

void Profile::ReviewRules(std::string rules,
                          std::string revision,
                          bool save,
                          Reply reply) {
  worker_.AsyncCall(&Worker::ReviewRules)
      .WithArgs(std::move(rules), std::move(revision), save)
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, Reply reply, ChangeResult result) {
            if (!self) {
              return;
            }
            if (result.publish) {
              self->Publish(std::move(result.blocking));
              self->changed_.Notify();
            }
            std::move(reply).Run(std::move(result.status));
          },
          weak_factory_.GetWeakPtr(), std::move(reply)));
}

void Profile::ChangeException(std::string origin,
                              std::string revision,
                              bool allow,
                              Reply reply) {
  worker_.AsyncCall(&Worker::ChangeException)
      .WithArgs(origin, std::move(revision), allow)
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, std::string origin, bool allow,
             Reply reply, base::DictValue result) {
            if (!self) {
              return;
            }
            if (result.FindBool("changed").value_or(false)) {
              self->changed_.Notify();
              if (self->BlockingActive()) {
                // No rebuild. The next request queues behind the change.
                self->blocking_.AsyncCall(&Blocking::SetException)
                    .WithArgs(std::move(origin), allow)
                    .Then(base::BindOnce(
                        [](Reply reply, base::DictValue status, bool applied) {
                          status.Set("exceptionFailed", !applied);
                          std::move(reply).Run(std::move(status));
                        },
                        std::move(reply), std::move(result)));
                return;
              }
            }
            std::move(reply).Run(std::move(result));
          },
          weak_factory_.GetWeakPtr(), std::move(origin), allow,
          std::move(reply)));
}

void Profile::Search(std::string query,
                     base::OnceCallback<void(std::string)> reply) {
  worker_.AsyncCall(&Worker::Search)
      .WithArgs(std::move(query))
      .Then(std::move(reply));
}

void Profile::Forget(std::string address, Reply reply) {
  // Serialize with starts and recheck the actual writer in the worker, even
  // when the settings tab has stale state from another window.
  worker_.AsyncCall(&Worker::Forget)
      .WithArgs(std::move(address))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, Reply reply, base::DictValue status) {
            if (self && status.FindBool("forgotten").value_or(false)) {
              ++self->results_epoch_;
              self->changed_.Notify();
            }
            std::move(reply).Run(std::move(status));
          },
          weak_factory_.GetWeakPtr(), std::move(reply)));
}

bool Profile::Owns(content::BrowserContext* context) const {
  return context && !context->IsOffTheRecord() &&
         context->GetUserData(kProfileKey) == this;
}

void Profile::CancelRecording() {
  ++generation_;
  starting_ = false;
  windows_.Reset();
  capture_.reset();
}

bool Profile::HasRegularWindow() const {
  bool found = false;
  GlobalBrowserCollection::GetInstance()->ForEach(
      [&](BrowserWindowInterface* browser) {
        found = browser->GetType() == BrowserWindowInterface::TYPE_NORMAL &&
                !browser->IsDeleteScheduled() && Owns(browser->GetProfile());
        return !found;
      });
  return found;
}

void Profile::OnBrowserClosed(BrowserWindowInterface* browser) {
  // A background service or a private window can keep this process alive.
  // Consent still ends at the last normal window of the approving profile.
  if (Owns(browser->GetProfile()) && !HasRegularWindow()) {
    Recording(false, {}, {}, base::DoNothing());
  }
}

void Profile::Recording(bool start,
                        std::string sensitive,
                        std::string excluded,
                        Reply reply) {
  if (start && (starting_ || capture_ || !HasRegularWindow())) {
    Inspect(std::move(reply));
    return;
  }
  CancelRecording();
  starting_ = start;
  if (start) {
    windows_.Observe(GlobalBrowserCollection::GetInstance());
  }
  worker_.AsyncCall(&Worker::Recording)
      .WithArgs(start, std::move(sensitive), std::move(excluded))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, uint64_t generation, bool start,
             Reply reply, RecordingResult result) {
            if (!self) {
              return;
            }
            // A start can purge excluded pages even when saving the reviewed
            // lists then fails or a stop has already revoked the session.
            if (start) {
              ++self->results_epoch_;
            }
            if (generation != self->generation_) {
              if (start) {
                self->changed_.Notify();
              }
              self->Inspect(std::move(reply));
              return;
            }
            self->starting_ = false;
            if (!result.extract.empty()) {
              self->capture_ = std::make_unique<CaptureSession>(
                  *self, std::move(result.extract), std::move(result.password));
            } else {
              self->windows_.Reset();
            }
            self->changed_.Notify();
            std::move(reply).Run(std::move(result.status));
          },
          weak_factory_.GetWeakPtr(), generation_, start, std::move(reply)));
}

void Profile::MayCapture(std::vector<std::string> addresses,
                         base::OnceCallback<void(bool)> reply) {
  worker_.AsyncCall(&Worker::MayCapture)
      .WithArgs(std::move(addresses))
      .Then(std::move(reply));
}

void Profile::Capture(base::DictValue report,
                      base::WeakPtr<CaptureSession> session) {
  const bool password = report.FindBool("password_field").value_or(false);
  worker_.AsyncCall(&Worker::Capture)
      .WithArgs(std::move(report), std::move(session))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, uint64_t generation, bool password,
             bool success) {
            if (!self) {
              return;
            }
            const bool failed = !success && self->generation_ == generation;
            if (failed) {
              self->CancelRecording();
            }
            // A deletion may have committed before a concurrent Stop.
            if (password) {
              ++self->results_epoch_;
            }
            if (failed || password) {
              self->changed_.Notify();
            }
          },
          weak_factory_.GetWeakPtr(), generation_, password));
}

void Profile::Check(std::string url,
                    std::string top,
                    std::string kind,
                    std::string method,
                    base::OnceCallback<void(bool)> done) {
  if (!filter_ready_) {
    // Owned by this profile and drained when startup completes or it closes.
    initial_checks_.AddUnsafe(base::BindOnce(
        &Profile::Check, weak_factory_.GetWeakPtr(), std::move(url),
        std::move(top), std::move(kind), std::move(method), std::move(done)));
    return;
  }
  if (blocking_.is_null()) {
    std::move(done).Run(false);
    return;
  }
  blocking_.AsyncCall(&Blocking::Check)
      .WithArgs(std::move(url), std::move(top), kind, std::move(method))
      .Then(base::BindOnce(
          [](base::WeakPtr<Profile> self, uint64_t epoch, std::string kind,
             base::OnceCallback<void(bool)> done, Blocking::Verdict verdict) {
            if (done.IsCancelled()) {
              return;
            }
            const bool block =
                self && self->BlockingActive() && verdict.decision == 1;
            if (block && epoch == self->filter_epoch_ && verdict.line) {
              // Just the most recent type and rule in this session. Never
              // retain the request URL, tab, site, timestamp or a history.
              self->last_block_.Set("kind", std::move(kind));
              self->last_block_.Set("line", static_cast<int>(verdict.line));
            }
            std::move(done).Run(block);
          },
          weak_factory_.GetWeakPtr(), filter_epoch_, std::move(kind),
          std::move(done)));
}
}  // namespace wayfinch
