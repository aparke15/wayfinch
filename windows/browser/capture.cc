// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/capture.h"

#include <algorithm>
#include <utility>

#include "base/barrier_callback.h"
#include "base/functional/bind.h"
#include "base/strings/string_number_conversions.h"
#include "base/unguessable_token.h"
#include "chrome/browser/password_manager/chrome_password_manager_client.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/global_browser_collection.h"
#include "chrome/common/chrome_isolated_world_ids.h"
#include "components/password_manager/core/browser/password_manager_interface.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_entry.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/idle/idle.h"
#include "wayfinch/profile.h"

namespace wayfinch {
namespace {
constexpr auto kMinimumTime = base::Seconds(5);
constexpr auto kRecheck = base::Seconds(10);
constexpr auto kMaximumGap = base::Seconds(2);
constexpr size_t kMaxSubframes = 32;

bool HasPassword(content::WebContents* contents) {
  // The browser's form cache also covers frames. The isolated reader checks
  // the main document again, including hidden controls and open shadow roots.
  return ChromePasswordManagerClient::FromWebContents(contents)
      ->GetPasswordManager()
      ->IsPasswordFieldDetectedOnPage();
}
}  // namespace

CaptureSession::CaptureSession(Profile& profile,
                               std::u16string extract,
                               std::u16string password)
    : profile_(profile),
      extract_(std::move(extract)),
      password_(std::move(password)),
      session_id_(base::UnguessableToken::Create().ToString()) {
  lock_ = ui::AddScreenLockCallback(
      base::BindRepeating([](CaptureSession* self, bool) { self->Reset(); },
                          base::Unretained(this)));
  timer_.Start(FROM_HERE, base::Seconds(1), this, &CaptureSession::Tick);
}

CaptureSession::~CaptureSession() = default;

void CaptureSession::Reset() {
  read_.InvalidateWeakPtrs();
  inactive_ = {};
  deactivated_ = {};
  Observe(nullptr);
  current_ = {};
  children_.clear();
  since_ = {};
  next_scan_ = {};
  deadline_ = {};
  pending_ = refused_ = recorded_ = false;
}

void CaptureSession::DidStartNavigation(content::NavigationHandle* handle) {
  if (handle->IsInPrimaryMainFrame()) {
    Reset();
  }
}

void CaptureSession::DidFinishNavigation(content::NavigationHandle* handle) {
  if (handle->IsInPrimaryMainFrame() && handle->HasCommitted()) {
    Reset();
  }
}

void CaptureSession::OnVisibilityChanged(content::Visibility visibility) {
  if (visibility != content::Visibility::VISIBLE) {
    Reset();
  }
}

void CaptureSession::WebContentsDestroyed() {
  Reset();
}

content::RenderFrameHost* CaptureSession::ActiveFrame() const {
  auto* browser = GlobalBrowserCollection::GetInstance()->GetActiveBrowser();
  if (!browser || browser->GetType() != BrowserWindowInterface::TYPE_NORMAL ||
      !profile_->Owns(browser->GetProfile())) {
    return nullptr;
  }
  auto* tab = browser->GetActiveTabInterface();
  if (!tab || !tab->IsActivated()) {
    return nullptr;
  }
  auto* contents = tab->GetContents();
  if (!contents || !profile_->Owns(contents->GetBrowserContext()) ||
      contents->GetVisibility() != content::Visibility::VISIBLE ||
      contents->IsLoading() || contents->GetController().GetPendingEntry() ||
      contents->IsBeingDestroyed()) {
    return nullptr;
  }
  auto* frame = contents->GetPrimaryMainFrame();
  const auto& url = frame->GetLastCommittedURL();
  // Source view renders markup, including values of otherwise hidden form
  // fields, as ordinary text. The committed frame URL alone looks like HTTP.
  const auto* entry = contents->GetController().GetLastCommittedEntry();
  if (!entry || entry->IsViewSourceMode() ||
      entry->GetPageType() != content::PAGE_TYPE_NORMAL ||
      !entry->GetVirtualURL().SchemeIsHTTPOrHTTPS()) {
    return nullptr;
  }
  if (!frame->IsActive() || !frame->IsRenderFrameLive() ||
      frame->IsErrorDocument() || !url.SchemeIsHTTPOrHTTPS() ||
      url.has_username() || url.has_password() || url.spec().size() > 8192 ||
      !frame->GetLastCommittedOrigin().IsSameOriginWith(url) ||
      ui::CheckIdleStateIsLocked() || ui::CalculateIdleTime() >= 120) {
    return nullptr;
  }
  // Missing browser-side password information never counts as a safe page.
  auto* client = ChromePasswordManagerClient::FromWebContents(contents);
  return client && client->GetPasswordManager() ? frame : nullptr;
}

bool CaptureSession::Current() const {
  auto* frame = current_.document.AsRenderFrameHostIfValid();
  return frame && frame == ActiveFrame() &&
         frame->GetLastCommittedURL() == current_.address;
}

bool CaptureSession::Paused() const {
  // The one-second ticks are the only evidence that this process was running.
  // TimeTicks keeps counting through sleep on Windows. An ordinary late tick
  // on a busy PC stays below the limit, and a very late one only costs time.
  return !last_tick_.is_null() &&
         base::TimeTicks::Now() - last_tick_ > kMaximumGap;
}

void CaptureSession::Tick() {
  // Nobody was watching the page during a pause, so start the wait again.
  // This also cancels a read that was in flight, but not queued reports.
  if (Paused()) {
    Reset();
  }
  const auto now = base::TimeTicks::Now();
  last_tick_ = now;
  auto* frame = ActiveFrame();
  if (!frame) {
    if (web_contents()) {
      Reset();
    }
    return;
  }
  const auto& url = frame->GetLastCommittedURL();
  if (current_.document.AsRenderFrameHostIfValid() != frame ||
      current_.address != url) {
    Reset();
    auto* browser = GlobalBrowserCollection::GetInstance()->GetActiveBrowser();
    auto* tab = browser->GetActiveTabInterface();
    Observe(tab->GetContents());
    inactive_ = browser->RegisterDidBecomeInactive(base::BindRepeating(
        [](CaptureSession* self, BrowserWindowInterface*) { self->Reset(); },
        base::Unretained(this)));
    deactivated_ = tab->RegisterWillDeactivate(base::BindRepeating(
        [](CaptureSession* self, tabs::TabInterface*) { self->Reset(); },
        base::Unretained(this)));
    current_ = {frame->GetWeakDocumentPtr(), url};
    ++document_id_;
    since_ = now;
    // Remember only live documents in this approved session. Refocusing a
    // tab should not create another visit, but a same-URL reload should.
    std::erase_if(captured_, [&](const Visit& visit) {
      auto* existing = visit.document.AsRenderFrameHostIfValid();
      return !existing || (existing == frame && visit.address != url);
    });
    recorded_ = std::ranges::any_of(captured_, [&](const Visit& visit) {
      return visit.document.AsRenderFrameHostIfValid() == frame &&
             visit.address == url;
    });
    pending_ = true;
    profile_->MayCapture({url.spec()}, base::BindOnce(&CaptureSession::Allowed,
                                                      read_.GetWeakPtr()));
    return;
  }
  if (pending_ && !deadline_.is_null() && now > deadline_) {
    Defer();
  }
  if (refused_ || pending_) {
    return;
  }
  if (HasPassword(web_contents())) {
    Submit(true, {}, {}, 0);
    return;
  }
  if (now - since_ < kMinimumTime || now < next_scan_) {
    return;
  }
  pending_ = true;
  deadline_ = now + base::Seconds(3);
  children_.clear();
  if (!CollectChildren(children_)) {
    Defer();
    return;
  }
  if (children_.empty()) {
    ChildrenChecked({});
    return;
  }
  std::vector<std::string> addresses;
  for (const auto& child : children_) {
    if (child.address.SchemeIsHTTPOrHTTPS()) {
      addresses.push_back(child.address.spec());
    }
  }
  profile_->MayCapture(
      std::move(addresses),
      base::BindOnce(&CaptureSession::CheckChildren, read_.GetWeakPtr()));
}

void CaptureSession::Allowed(bool permitted) {
  if (!Current()) {
    Reset();
    return;
  }
  pending_ = false;
  refused_ = !permitted;
}

void CaptureSession::Defer() {
  read_.InvalidateWeakPtrs();
  pending_ = false;
  children_.clear();
  deadline_ = {};
  next_scan_ = base::TimeTicks::Now() + kRecheck;
}

bool CaptureSession::CollectChildren(std::vector<Visit>& children) const {
  using Action = content::RenderFrameHost::FrameIterationAction;
  bool safe = true;
  auto* main = web_contents()->GetPrimaryMainFrame();
  main->ForEachRenderFrameHostWithAction([&](content::RenderFrameHost* frame) {
    if (frame == main) {
      return Action::kContinue;
    }
    const auto& url = frame->GetLastCommittedURL();
    if (children.size() >= kMaxSubframes || frame->GetMainFrame() != main ||
        !frame->IsRenderFrameLive() || !frame->IsActive() ||
        frame->IsErrorDocument() || frame->IsNestedWithinFencedFrame() ||
        !profile_->Owns(frame->GetBrowserContext()) ||
        url.spec().size() > 8192 ||
        !(url.SchemeIsHTTPOrHTTPS() || url.IsAboutSrcdoc() ||
          url.IsAboutBlank())) {
      safe = false;
      return Action::kStop;
    }
    children.push_back({frame->GetWeakDocumentPtr(), url});
    return Action::kContinue;
  });
  return safe;
}

bool CaptureSession::FramesUnchanged() const {
  // After a pause, a finished read can be delivered before the next tick.
  if (!Current() || Paused() || base::TimeTicks::Now() > deadline_) {
    return false;
  }
  std::vector<Visit> now;
  return CollectChildren(now) &&
         std::ranges::equal(now, children_, [](const Visit& a, const Visit& b) {
           return a.document.AsRenderFrameHostIfValid() ==
                      b.document.AsRenderFrameHostIfValid() &&
                  a.address == b.address;
         });
}

void CaptureSession::CheckChildren(bool allowed) {
  if (!allowed || !FramesUnchanged()) {
    Defer();
    return;
  }
  // A restored page can have a sign-in iframe before the browser has seen
  // its forms. Ask only about passwords, never for frame titles or text.
  auto barrier = base::BarrierCallback<Password>(
      children_.size(),
      base::BindOnce(&CaptureSession::ChildrenChecked, read_.GetWeakPtr()));
  for (const auto& child : children_) {
    child.document.AsRenderFrameHostIfValid()->ExecuteJavaScriptInIsolatedWorld(
        password_,
        base::BindOnce(
            [](const GURL& expected,
               base::RepeatingCallback<void(Password)> done,
               base::Value value) {
              auto* data = value.GetIfDict();
              auto* url = data ? data->FindString("url") : nullptr;
              if (!url || *url != expected.spec() ||
                  !data->FindBool("password").has_value()) {
                done.Run(Password::kUnknown);
                return;
              }
              done.Run(*data->FindBool("password") ? Password::kPresent
                                                   : Password::kAbsent);
            },
            child.address, barrier),
        ISOLATED_WORLD_ID_CHROME_INTERNAL);
  }
}

void CaptureSession::ChildrenChecked(std::vector<Password> results) {
  if (!FramesUnchanged()) {
    Defer();
    return;
  }
  if (std::ranges::contains(results, Password::kPresent) ||
      HasPassword(web_contents())) {
    Defer();
    Submit(true, {}, {}, 0);
    return;
  }
  if (std::ranges::contains(results, Password::kUnknown)) {
    Defer();
    return;
  }
  web_contents()->GetPrimaryMainFrame()->ExecuteJavaScriptInIsolatedWorld(
      recorded_ ? password_ : extract_,
      base::BindOnce(&CaptureSession::Received, read_.GetWeakPtr(), recorded_),
      ISOLATED_WORLD_ID_CHROME_INTERNAL);
}

void CaptureSession::Received(bool password_only, base::Value result) {
  if (!FramesUnchanged()) {
    Defer();
    return;
  }
  Defer();
  if (HasPassword(web_contents())) {
    Submit(true, {}, {}, 0);
    return;
  }
  auto* data = result.GetIfDict();
  if (!data) {
    return;
  }
  auto* address = data->FindString("url");
  auto password = data->FindBool("password");
  if (!address || *address != current_.address.spec() || !password) {
    return;
  }
  if (*password) {
    Submit(true, {}, {}, 0);
    return;
  }
  if (password_only) {
    return;
  }
  auto* title = data->FindString("title");
  auto* text = data->FindString("text");
  auto scroll = data->FindInt("scroll");
  if (!title || title->size() > 4096 || !text || text->empty() ||
      text->size() > 200 * 1024 || !scroll || *scroll < 0) {
    return;
  }
  Submit(false, std::move(*title), std::move(*text), *scroll);
}

void CaptureSession::Submit(bool password,
                            std::string title,
                            std::string text,
                            int scroll) {
  // Only the four checked content fields can originate in the renderer.
  // This callback is bound to the original document by read_, and Current()
  // checked its WeakDocumentPtr and committed address again on return.
  base::DictValue report;
  report.Set("url", current_.address.spec());
  report.Set("reported_url", current_.address.spec());
  report.Set("document", document_id_);
  report.Set("reported_document", document_id_);
  report.Set(
      "tab",
      session_id_ + "-" +
          base::NumberToString(
              sessions::SessionTabHelper::IdForTab(web_contents()).id()));
  report.Set("private", web_contents()->GetBrowserContext()->IsOffTheRecord());
  report.Set("password_field", password);
  report.Set("idle_ms", ui::CalculateIdleTime() * 1000);
  report.Set("locked", ui::CheckIdleStateIsLocked());
  report.Set("time_ms", static_cast<double>(
                            base::Time::Now().InMillisecondsSinceUnixEpoch()));
  report.Set(
      "foreground_ms",
      static_cast<double>((base::TimeTicks::Now() - since_).InMilliseconds()));
  report.Set("title", std::move(title));
  report.Set("text", std::move(text));
  report.Set("scroll_y", scroll);
  profile_->Capture(std::move(report), session_.GetWeakPtr());
  if (password) {
    refused_ = true;
  } else {
    captured_.push_back(current_);
    recorded_ = true;
  }
}
}  // namespace wayfinch
