// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/toolbar_button.h"

#include <string>
#include <utility>

#include "base/callback_list.h"
#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "chrome/app/vector_icons/vector_icons.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/browser/ui/singleton_tabs.h"
#include "chrome/browser/ui/views/toolbar/toolbar_button.h"
#include "components/prefs/pref_member.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/base/models/image_model.h"
#include "ui/color/color_provider.h"
#include "ui/gfx/color_utils.h"
#include "ui/views/accessibility/view_accessibility.h"
#include "url/gurl.h"
#include "wayfinch/hooks.h"
#include "wayfinch/profile.h"
#include "wayfinch/toolbar_art.h"
#include "wayfinch/toolbar_theme.h"

namespace wayfinch {
namespace {

auto OpenPage(BrowserWindowInterface* browser, const char* url) {
  return base::BindRepeating(
      [](base::WeakPtr<BrowserWindowInterface> owner, const GURL& destination) {
        if (owner && IsUserProfile(owner->GetProfile())) {
          ShowSingletonTab(owner.get(), destination);
        }
      },
      browser->GetWeakPtr(), GURL(url));
}

class FeaturesButton : public ToolbarButton {
  METADATA_HEADER(FeaturesButton, ToolbarButton)
 public:
  explicit FeaturesButton(BrowserWindowInterface* browser)
      : ToolbarButton(OpenPage(browser, kFeaturesURL)) {
    SetVectorIcon(kGridViewIcon);
    SetTooltipText(u"Wayfinch features");
    GetViewAccessibility().SetName(u"Wayfinch features");
    pinned_.Init(kShowFeaturesButton, browser->GetProfile()->GetPrefs(),
                 base::BindRepeating(&FeaturesButton::UpdateVisibility,
                                     base::Unretained(this)));
    UpdateVisibility();
  }

 private:
  void UpdateVisibility() { SetVisible(pinned_.GetValue()); }
  BooleanPrefMember pinned_;
};
BEGIN_METADATA(FeaturesButton)
END_METADATA

class SettingsButton : public ToolbarButton {
  METADATA_HEADER(SettingsButton, ToolbarButton)
 public:
  explicit SettingsButton(BrowserWindowInterface* browser)
      : ToolbarButton(OpenPage(browser, kSettingsURL)),
        palette_(WindowPalette(*browser->GetProfile())),
        owner_(browser->GetProfile()->GetWeakPtr()),
        profile_(Profile::For(browser->GetProfile())) {
    SetFlipCanvasOnPaintForRTLUI(false);
    UpdateName();
    colors_.Init(kWindowColors, browser->GetProfile()->GetPrefs(),
                 base::BindRepeating(&SettingsButton::ApplyAppearance,
                                     base::Unretained(this)));
    if (profile_) {
      changes_ = profile_->ObserveChanges(base::BindRepeating(
          &SettingsButton::Refresh, weak_factory_.GetWeakPtr()));
      Refresh();
    }
  }

  void AddedToWidget() override {
    ToolbarButton::AddedToWidget();
    ApplyAppearance();
  }

  void UpdateIcon() override {
    if (!GetColorProvider()) {
      return;
    }
    // Browser themes may use a different background from the internal pages.
    const bool dark =
        color_utils::IsDark(GetColorProvider()->GetColor(kColorToolbar));
    auto icon = ui::ImageModel::FromImageSkia(
        ToolbarMark(GetIconSize(), palette_, dark, recording_));
    for (auto state :
         {STATE_NORMAL, STATE_HOVERED, STATE_PRESSED, STATE_DISABLED}) {
      SetImageModel(state, icon);
    }
  }

 private:
  void UpdateName() {
    const std::u16string name = recording_
                                    ? u"Wayfinch settings, Recall is recording"
                                    : u"Wayfinch settings";
    SetTooltipText(name);
    GetViewAccessibility().SetName(name);
  }

  void Refresh() {
    if (profile_) {
      profile_->Appearance({}, base::BindOnce(&SettingsButton::Show,
                                              weak_factory_.GetWeakPtr()));
    }
  }

  void Show(base::DictValue state) {
    if (const auto* name = state.FindString("palette")) {
      palette_ = *name;
    }
    if (const auto* mode = state.FindString("mode")) {
      mode_ = *mode;
    }
    recording_ = state.FindBool("recording").value_or(false);
    UpdateName();
    UpdateIcon();
    ApplyAppearance();
  }

  void ApplyAppearance() {
    if (GetWidget() && owner_ && !mode_.empty()) {
      SetWindowTheme(*GetWidget(), *owner_, palette_, mode_,
                     colors_.GetValue());
    }
  }

  std::string palette_;
  std::string mode_;
  bool recording_ = false;
  BooleanPrefMember colors_;
  const base::WeakPtr<::Profile> owner_;
  const base::WeakPtr<Profile> profile_;
  base::CallbackListSubscription changes_;
  base::WeakPtrFactory<SettingsButton> weak_factory_{this};
};
BEGIN_METADATA(SettingsButton)
END_METADATA

}  // namespace

std::array<std::unique_ptr<views::View>, 2> CreateToolbarButtons(
    BrowserWindowInterface* browser) {
  return {std::make_unique<FeaturesButton>(browser),
          std::make_unique<SettingsButton>(browser)};
}

}  // namespace wayfinch
