// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_CAPTURE_H_
#define WAYFINCH_CAPTURE_H_

#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/memory/raw_ref.h"
#include "base/memory/weak_ptr.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "content/public/browser/weak_document_ptr.h"
#include "content/public/browser/web_contents_observer.h"
#include "url/gurl.h"

namespace wayfinch {
class Profile;

// Exists only while this regular profile has a reviewed recording session.
// The UI sequence owns the document checks. The profile worker owns the
// exclusions and the writer, and never sees a WebContents or renderer handle.
class CaptureSession final : public content::WebContentsObserver {
 public:
  CaptureSession(Profile& profile,
                 std::u16string extract,
                 std::u16string password);
  ~CaptureSession() override;

 private:
  struct Visit {
    content::WeakDocumentPtr document;
    GURL address;
  };
  void Tick();
  bool Paused() const;
  void Reset();
  void DidStartNavigation(content::NavigationHandle* handle) override;
  void DidFinishNavigation(content::NavigationHandle* handle) override;
  void OnVisibilityChanged(content::Visibility visibility) override;
  void WebContentsDestroyed() override;
  content::RenderFrameHost* ActiveFrame() const;
  bool Current() const;
  void Allowed(bool permitted);
  enum class Password { kUnknown, kPresent, kAbsent };
  bool CollectChildren(std::vector<Visit>& children) const;
  bool FramesUnchanged() const;
  void CheckChildren(bool allowed);
  void ChildrenChecked(std::vector<Password> results);
  void Defer();
  void Received(bool password_only, base::Value result);
  void Submit(bool password, std::string title, std::string text, int scroll);

  const raw_ref<Profile> profile_;
  const std::u16string extract_;
  const std::u16string password_;
  const std::string session_id_;
  base::RepeatingTimer timer_;
  base::CallbackListSubscription lock_;
  base::CallbackListSubscription inactive_;
  base::CallbackListSubscription deactivated_;
  Visit current_;
  std::vector<Visit> children_;
  std::vector<Visit> captured_;
  base::TimeTicks since_;
  base::TimeTicks last_tick_;  // Reset() keeps it. It belongs to the timer.
  base::TimeTicks next_scan_;
  base::TimeTicks deadline_;
  bool pending_ = false;
  bool refused_ = false;
  bool recorded_ = false;
  int document_id_ = 0;
  // A tab change cancels extraction. Stopping the session also cancels
  // finished reports that are still waiting on the profile worker.
  base::WeakPtrFactory<CaptureSession> session_{this};
  base::WeakPtrFactory<CaptureSession> read_{this};
};
}  // namespace wayfinch
#endif
