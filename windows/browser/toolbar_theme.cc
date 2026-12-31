// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/toolbar_theme.h"

#include <algorithm>
#include <array>
#include <memory>
#include <optional>
#include <string_view>

#include "base/feature_list.h"
#include "base/functional/bind.h"
#include "base/memory/ref_counted.h"
#include "base/no_destructor.h"
#include "base/supports_user_data.h"
#include "brave/browser/ui/color/brave_color_id.h"
#include "brave/browser/ui/darker_theme/features.h"
#include "brave/browser/ui/darker_theme/pref_names.h"
#include "cc/paint/paint_flags.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/themes/theme_service.h"
#include "chrome/browser/themes/theme_service_factory.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/common/pref_names.h"
#include "components/prefs/pref_service.h"
#include "third_party/skia/include/core/SkColor.h"
#include "third_party/skia/include/core/SkRect.h"
#include "ui/base/class_property.h"
#include "ui/base/models/image_model.h"
#include "ui/color/color_id.h"
#include "ui/color/color_mixer.h"
#include "ui/color/color_provider.h"
#include "ui/color/color_provider_key.h"
#include "ui/color/color_recipe.h"
#include "ui/color/color_transform.h"
#include "ui/gfx/canvas.h"
#include "ui/gfx/color_utils.h"
#include "ui/gfx/favicon_size.h"
#include "ui/gfx/geometry/rect_f.h"
#include "ui/gfx/geometry/size.h"
#include "ui/gfx/image/image_skia.h"
#include "ui/views/widget/widget.h"
#include "wayfinch/hooks.h"
#include "wayfinch/page.h"
#include "wayfinch/toolbar_art.h"
#include "wayfinch/toolbar_colors.h"

namespace wayfinch {
struct WindowChoice {
  size_t palette = 0;
  std::optional<ui::ColorProviderKey::ColorMode> mode;

  bool operator==(const WindowChoice&) const = default;
};
struct WindowState {
  WindowChoice choice;
  bool enabled;
  bool using_palette = false;
};
}  // namespace wayfinch

DEFINE_UI_CLASS_PROPERTY_TYPE(wayfinch::WindowState*)

namespace wayfinch {
namespace {

using Key = ui::ColorProviderKey;
DEFINE_OWNED_UI_CLASS_PROPERTY_KEY(WindowState, kWindowState)

// A detached tab needs the previous window's colors before its new toolbar
// finishes loading. Store just the last choice and the two finch variants in
// memory. No disk writes or browser theme preferences are needed.
constexpr char kThemeCacheKey[] = "wayfinch.window_theme";

// Toolbar and bookmark button tints. test_window_colors.py checks their
// contrast against every palette.
constexpr SkAlpha kHoverAlpha = 0x1A;
constexpr SkAlpha kPressedAlpha = 0x29;

size_t PaletteIndex(std::string_view name) {
  for (size_t i = 0; i < std::size(kToolbarPalettes); ++i) {
    if (name == kToolbarPalettes[i].name) {
      return i;
    }
  }
  return 0;
}

class ThemeCache : public base::SupportsUserData::Data {
 public:
  using Marks = base::RefCountedData<std::array<gfx::ImageSkia, 2>>;

  explicit ThemeCache(WindowChoice initial = {}) { Update(initial); }

  void Update(WindowChoice next) {
    if (choice.palette != next.palette || marks->data[0].isNull()) {
      const auto& palette = kToolbarPalettes[next.palette];
      marks->data[0] =
          ToolbarMark(gfx::kFaviconSize, palette.name, false, false);
      marks->data[1] =
          ToolbarMark(gfx::kFaviconSize, palette.name, true, false);
    }
    choice = next;
  }

  WindowChoice choice;
  const scoped_refptr<Marks> marks = base::MakeRefCounted<Marks>();
  // Keep model equality stable across tab updates. Only the images need to
  // outlive the profile if a tab drag or preview holds onto the model.
  const ui::ImageModel icon = ui::ImageModel::FromImageGenerator(
      base::BindRepeating(
          [](const scoped_refptr<Marks>& icons,
             const ui::ColorProvider* provider) {
            const bool dark =
                provider && color_utils::IsDark(provider->GetColor(
                                kColorTabBackgroundActiveFrameActive));
            return icons->data[dark ? 1 : 0];
          },
          marks),
      gfx::Size(gfx::kFaviconSize, gfx::kFaviconSize));
};

WindowChoice LastChoice(const ::Profile& profile) {
  const auto* cache =
      static_cast<const ThemeCache*>(profile.GetUserData(kThemeCacheKey));
  return cache ? cache->choice : WindowChoice{};
}

ThemeCache& CacheFor(::Profile& profile) {
  auto* cache = static_cast<ThemeCache*>(profile.GetUserData(kThemeCacheKey));
  if (!cache) {
    auto owned = std::make_unique<ThemeCache>();
    cache = owned.get();
    profile.SetUserData(kThemeCacheKey, std::move(owned));
  }
  return *cache;
}

bool HasSystemColors(const Key& key) {
  return key.contrast_mode != Key::ContrastMode::kNormal ||
         key.forced_colors != Key::ForcedColors::kNone;
}

// Contrast themes give hovered and selected suggestions the same highlight, but
// hovered ones keep the unselected text color, which can vanish on it. Adjust
// each fill only until its own text is readable. Hovering blends toward the
// resting row so that it still shows.
void MixContrastRows(ui::ColorMixer& m) {
  m[kColorOmniboxResultsBackgroundHovered] = ui::BlendForMinContrast(
      ui::kColorNativeHighlight, kColorOmniboxText,
      ui::ColorTransform(kColorOmniboxResultsBackground));
  m[kColorOmniboxResultsBackgroundSelected] = ui::BlendForMinContrast(
      ui::kColorNativeHighlight, kColorOmniboxResultsTextSelected);
}

// Windows supplies the text and selection colors in contrast themes. The
// regular omnibox and vertical tab mixers can leave their dark fills in place
// even when the system has chosen black text. Use the matching system surfaces
// whether or not profile tinting is enabled.
class ContrastMixer final : public Key::InitializerSupplier {
 public:
  void AddColorMixers(ui::ColorProvider* provider,
                      const Key& key) const override {
    if (!HasSystemColors(key)) {
      return;
    }
    auto& m = provider->AddPostprocessingMixer();
    m[kColorLocationBarBackground] = {ui::kColorTextfieldBackground};
    m[kColorLocationBarBackgroundHovered] = {ui::kColorTextfieldBackground};
    m[kColorBraveVerticalTabActiveBackground] = {
        kColorTabBackgroundActiveFrameActive};
    m[kColorBraveVerticalTabInactiveBackground] = {kColorToolbar};
    m[kColorBraveVerticalTabHoveredBackground] = {
        kColorTabBackgroundInactiveHoverFrameActive};
    m[kColorTabForegroundInactiveFrameActive] = {kColorToolbarText};
    m[kColorTabForegroundInactiveFrameInactive] = {kColorToolbarText};
    // Brave uses the active tab's text here, which is the system's selected
    // text color. The bookmark bar has the toolbar's background instead.
    m[kColorBookmarkBarForeground] = {kColorToolbarText};
    // The native separators use the frame color, which here is the toolbar's.
    m[kColorBookmarkBarSeparatorChromeRefresh] = {kColorToolbarSeparator};
    m[kColorToolbarExtensionSeparatorEnabled] = {kColorToolbarSeparator};

    if (key.contrast_mode == Key::ContrastMode::kHigh) {
      MixContrastRows(m);
    }
  }
};

// Private, guest and Tor windows keep their own frame, tabs and toolbar in a
// contrast theme. Their address and suggestion text still becomes the system's,
// so only those surfaces, and the icons drawn on them, have to follow it.
class PrivateContrastMixer final : public Key::InitializerSupplier {
 public:
  void AddColorMixers(ui::ColorProvider* provider,
                      const Key& key) const override {
    // Forced colors alone leave the private text in place. It already matches
    // the private surfaces.
    if (key.contrast_mode != Key::ContrastMode::kHigh) {
      return;
    }
    // Leave kColorToolbarBackgroundSubtleEmphasis alone. The extension access
    // button paints the private toolbar's white text on it.
    auto& m = provider->AddMixer();
    m[kColorLocationBarBackground] = {ui::kColorTextfieldBackground};
    m[kColorLocationBarBackgroundHovered] = {ui::kColorTextfieldBackground};
    m[kColorOmniboxIconForeground] = {kColorOmniboxText};
    m[kColorOmniboxIconForegroundTonal] = {kColorOmniboxText};
    m[kColorOmniboxIconForegroundTonalInactive] = {ui::kColorNativeGrayText};

    // Text selected in the address bar uses the system's highlight as well.
    m[kColorOmniboxSelectionBackground] =
        ui::BlendForMinContrast(ui::kColorTextfieldSelectionBackground,
                                kColorOmniboxSelectionForeground);

    m[kColorOmniboxResultsBackground] = {ui::kColorTextfieldBackground};
    m[kColorOmniboxResultsBackgroundIph] = {ui::kColorTextfieldBackground};
    MixContrastRows(m);
    // This icon is otherwise a fixed blue, which can vanish on a hovered row.
    m[kColorOmniboxResultsStarterPackIcon] = {kColorOmniboxText};
    m[kColorOmniboxResultsFocusIndicator] = {kColorOmniboxResultsTextSelected};

    // The folder icon is black here, but the bookmark bar is still private.
    m[kColorBookmarkFolderIcon] = {kColorBookmarkBarForeground};
  }
};

void MixTabs(ui::ColorMixer& m, const WindowColors& c) {
  // A background tab must be exactly the same color as its frame. Chromium
  // uses this equality to decide which parts of the strip can drag the window.
  m[ui::kColorFrameActive] = {c.frame};
  m[ui::kColorFrameInactive] = {c.inactive_frame};
  m[kColorTabBackgroundInactiveFrameActive] = {c.frame};
  m[kColorTabBackgroundInactiveFrameInactive] = {c.inactive_frame};
  m[kColorTabBackgroundActiveFrameActive] = {c.tab};
  m[kColorTabBackgroundActiveFrameInactive] = {c.tab};
  m[kColorTabForegroundActiveFrameActive] = {c.ink};
  m[kColorTabForegroundActiveFrameInactive] = {c.ink};
  m[kColorTabBackgroundInactiveHoverFrameActive] = {c.tab_hover};
  m[kColorTabBackgroundInactiveHoverFrameInactive] = {c.tab_hover};
  m[kColorTabBackgroundSelectedFrameActive] = {c.multi_select};
  m[kColorTabBackgroundSelectedFrameInactive] = {c.multi_select};
  m[kColorTabBackgroundSelectedHoverFrameActive] = {c.multi_hover};
  m[kColorTabBackgroundSelectedHoverFrameInactive] = {c.multi_hover};
  m[kColorTabDividerFrameActive] = {c.divider};
  m[kColorTabDividerFrameInactive] = {c.divider};
  m[kColorNewTabButtonCRForegroundFrameActive] = {c.ink};
  m[kColorNewTabButtonCRForegroundFrameInactive] = {c.tab_text};
  m[kColorNewTabButtonFocusRing] = {c.focus};
  m[kColorTabFocusRingActive] = {c.focus};
  m[kColorTabFocusRingInactive] = {c.focus};
  m[kColorTabCloseButtonFocusRingActive] = {c.focus};
  m[kColorTabCloseButtonFocusRingInactive] = {c.focus};

  m[kColorBraveVerticalTabInactiveBackground] = {c.toolbar};
  m[kColorBraveVerticalTabActiveBackground] = {c.vertical_tab};
  m[kColorBraveVerticalTabHoveredBackground] = {c.tab_hover};
  m[kColorBraveVerticalTabSeparator] = {c.divider};
  m[kColorBraveVerticalTabNTBIconColor] = {c.ink};
  m[kColorBraveVerticalTabNTBTextColor] = {c.ink};
  m[kColorBraveVerticalTabNTBShortcutTextColor] = {c.dimmed};
}

void MixToolbar(ui::ColorMixer& m, const WindowColors& c) {
  m[kColorToolbar] = {c.toolbar};
  m[kColorToolbarText] = {c.ink};
  m[kColorToolbarButtonIcon] = {c.ink};
  m[kColorToolbarButtonIconHovered] = {c.ink};
  m[kColorToolbarButtonIconPressed] = {c.ink};
  m[kColorToolbarSeparator] = {c.divider};
  m[kColorToolbarFocusRing] = {c.focus};
  m[kColorToolbarContentAreaSeparator] = {c.divider};

  // The security chip derives its contrast from the subtle-emphasis colors.
  // Give it the actual field backgrounds and keep its status colors intact.
  m[kColorToolbarBackgroundSubtleEmphasis] = {c.field};
  m[kColorToolbarBackgroundSubtleEmphasisHovered] = {c.field_hover};
  m[kColorLocationBarBackground] = {c.field};
  m[kColorLocationBarBackgroundHovered] = {c.field_hover};
  m[kColorLocationBarFocusRing] = {c.focus};
  m[kColorOmniboxText] = {c.ink};
  m[kColorOmniboxTextDimmed] = {c.dimmed};
  m[kColorOmniboxSelectionBackground] = {c.highlight};
  m[kColorOmniboxSelectionForeground] = {c.highlighted_text};
  m[kColorOmniboxActionIcon] = {c.ink};
  m[kColorOmniboxChipBackground] = {c.row_selected};
  m[kColorOmniboxChipForegroundNormalVisibility] = {c.ink};
  m[kColorOmniboxChipForegroundLowVisibility] = {c.dimmed};

  // The focused field and popup share a background. Keep native URL
  // formatting, result matching, keyboard selection and warning paint.
  m[kColorOmniboxResultsBackground] = {c.popup};
  m[kColorOmniboxResultsBackgroundHovered] = {c.row_hover};
  m[kColorOmniboxResultsBackgroundSelected] = {c.row_selected};
  m[kColorOmniboxResultsTextSelected] = {c.ink};
  m[kColorOmniboxResultsTextDimmed] = {c.dimmed};
  m[kColorOmniboxResultsTextDimmedSelected] = {c.dimmed};
  m[kColorOmniboxResultsTextSecondary] = {c.dimmed};
  m[kColorOmniboxResultsTextSecondarySelected] = {c.dimmed};
  m[kColorOmniboxResultsIcon] = {c.dimmed};
  m[kColorOmniboxResultsIconSelected] = {c.ink};
  m[kColorOmniboxResultsFocusIndicator] = {c.focus};
  m[kColorBraveOmniboxResultViewSeparator] = {c.divider};
}

// The bookmark bar takes its background, text and icons from the toolbar.
void MixBookmarks(ui::ColorMixer& m, const WindowColors& c) {
  m[kColorBookmarkBarForeground] = {c.ink};
  m[kColorBookmarkFavicon] = {c.dimmed};
  // The native separators use the frame color, which is too close to ours.
  m[kColorBookmarkBarSeparatorChromeRefresh] = {c.divider};
  m[kColorToolbarExtensionSeparatorEnabled] = {c.divider};
  m[kColorBookmarkBarInstructionsText] = {c.ink};
  m[kColorBookmarkBarInstructionsLink] = {c.focus};

  // Bookmark and toolbar buttons share these. The ink drop is painted over
  // the label, so it must stay translucent.
  m[kColorToolbarInkDropHover] = {SkColorSetA(c.ink, kHoverAlpha)};
  m[kColorToolbarInkDropRipple] = {SkColorSetA(c.ink, kPressedAlpha)};
  m[kColorToolbarButtonText] = {c.ink};
  m[kColorToolbarButtonActivated] = {c.focus};
}

// Menus inherit the window's key. Set only menu colors, because dialogs and
// page popups share the more general surface, text and focus colors.
void MixMenus(ui::ColorMixer& m, const WindowColors& c) {
  // Autofill and other dropdowns derive their selection from the menu
  // background. Keep it on their own native background instead.
  m[ui::kColorMenuSelectionBackground] = ui::GetResultingPaintColor(
      ui::kColorSysStateHoverOnSubtle, ui::kColorPrimaryBackground);

  m[ui::kColorMenuBackground] = {c.popup};
  m[ui::kColorMenuBorder] = {c.menu_border};
  m[ui::kColorMenuSeparator] = {c.menu_border};
  m[ui::kColorMenuDropmarker] = {c.focus};
  m[ui::kColorMenuIcon] = {c.dimmed};
  m[ui::kColorMenuIconDisabled] = {c.menu_disabled};
  m[ui::kColorMenuItemForeground] = {c.ink};
  m[ui::kColorMenuItemForegroundSecondary] = {c.dimmed};
  m[ui::kColorMenuItemForegroundDisabled] = {c.menu_disabled};
  m[ui::kColorMenuItemForegroundSelected] = {c.ink};
  m[ui::kColorMenuItemBackgroundSelected] = {c.menu_selected};
  m[ui::kColorMenuItemForegroundHighlighted] = {c.ink};
  m[ui::kColorMenuItemBackgroundHighlighted] = {c.row_hover};
  m[ui::kColorMenuItemBackgroundAlertedInitial] = {c.row_hover};
  m[ui::kColorMenuItemBackgroundAlertedTarget] = {c.menu_selected};
  m[kColorMenuItemSubText] = {c.ink};

  // The edit and zoom buttons rest on the menu itself. The profile and update
  // rows have a fill of their own and use the row hover color when selected.
  m[ui::kColorMenuButtonBackgroundSelected] = {c.menu_selected};
  m[ui::kColorAppMenuRowBackgroundHovered] = {c.menu_selected};
  m[ui::kColorAppMenuProfileRowBackground] = {c.row_hover};
  m[ui::kColorAppMenuProfileRowChipBackground] = {c.row_selected};
  m[ui::kColorAppMenuProfileRowChipHovered] = {c.popup};
  m[ui::kColorAppMenuUpgradeRowBackground] = {c.row_selected};
  m[ui::kColorAppMenuUpgradeRowSubstringForeground] = {c.ink};
  m[ui::kColorMenuIconOnEmphasizedBackground] = {c.ink};
}

class PaletteMixer final : public Key::InitializerSupplier {
 public:
  explicit PaletteMixer(size_t palette) : palette_(palette) {}

  void AddColorMixers(ui::ColorProvider* provider,
                      const Key& key) const override {
    // A widget may ask for a different color mode or forced-colors map.
    if (HasSystemColors(key)) {
      return;
    }
    const auto& palette = kToolbarPalettes[palette_];
    const auto& c = key.color_mode == Key::ColorMode::kDark
                        ? palette.window_dark
                        : palette.window_light;
    auto& mixer = provider->AddMixer();
    MixTabs(mixer, c);
    MixToolbar(mixer, c);
    MixBookmarks(mixer, c);
    MixMenus(mixer, c);

    // Brave otherwise applies a second 70% opacity pass to inactive titles.
    // These tones already include the contrast against their backgrounds.
    auto& titles = provider->AddPostprocessingMixer();
    titles[kColorTabForegroundInactiveFrameActive] = {c.tab_text};
    titles[kColorTabForegroundInactiveFrameInactive] = {c.tab_text};
    titles[kColorTabForegroundInactiveHoverFrameActive] = {c.ink};
    titles[kColorTabForegroundInactiveHoverFrameInactive] = {c.ink};
  }

 private:
  const size_t palette_;
};

PaletteMixer* MixerFor(size_t index) {
  // The provider cache compares supplier addresses. Use one immutable
  // supplier per palette, shared across windows, with no profile pointers.
  static base::NoDestructor<
      std::array<std::unique_ptr<PaletteMixer>, std::size(kToolbarPalettes)>>
      mixers;
  auto& supplier = (*mixers)[index];
  if (!supplier) {
    supplier = std::make_unique<PaletteMixer>(index);
  }
  return supplier.get();
}

}  // namespace

ui::ImageModel TabMark(::Profile& profile, std::string_view host) {
  if (IsUserProfile(&profile) &&
      (host == kHomeHost || host == kFeaturesHost || host == kSettingsHost)) {
    return CacheFor(profile).icon;
  }
  if (host == kHomeHost && IsOrdinaryPrivate(&profile)) {
    // Use the private page's fixed palette, with contrast chosen from the
    // tab background. Never consult the regular profile's appearance.
    static const base::NoDestructor<ThemeCache> iris(
        WindowChoice{PaletteIndex("Iris"), std::nullopt});
    return iris->icon;
  }
  return {};
}

void PaintActiveTab(const views::Widget* widget,
                    gfx::Canvas& canvas,
                    const SkRect& bounds,
                    bool vertical,
                    bool mirrored) {
  const auto* state = widget ? widget->GetProperty(kWindowState) : nullptr;
  if (!state || !state->using_palette || bounds.width() < 24 ||
      bounds.height() < 20) {
    return;
  }
  // A short line identifies the active tab even on pale backgrounds. Work
  // inside the native path so tab hit targets and drag regions stay intact.
  const float width = std::min(30.0f, bounds.width() - 16.0f);
  const gfx::RectF marker =
      vertical ? gfx::RectF(mirrored ? bounds.right() - 4 : bounds.left() + 2,
                            bounds.centerY() - 7, 2, 14)
               : gfx::RectF(bounds.centerX() - width / 2, bounds.bottom() - 3,
                            width, 2);
  cc::PaintFlags paint;
  paint.setAntiAlias(true);
  paint.setColor(widget->GetColorProvider()->GetColor(kColorToolbarFocusRing));
  canvas.DrawRoundRect(marker, 1.0f, paint);
}

std::string_view WindowPalette(const ::Profile& profile) {
  return kToolbarPalettes[LastChoice(profile).palette].name;
}

ui::ImageModel LocationMark(const views::Widget& widget, int size) {
  const auto* state = widget.GetProperty(kWindowState);
  const auto& palette = kToolbarPalettes[state ? state->choice.palette : 0];
  const bool dark = color_utils::IsDark(
      widget.GetColorProvider()->GetColor(kColorLocationBarBackground));
  return ui::ImageModel::FromImageSkia(
      ToolbarMark(size, palette.name, dark, false));
}

void SetWindowTheme(views::Widget& widget,
                    ::Profile& profile,
                    std::string_view palette,
                    std::string_view mode,
                    bool enabled) {
  WindowChoice next{PaletteIndex(palette), std::nullopt};
  if (mode == "dark") {
    next.mode = Key::ColorMode::kDark;
  } else if (mode == "light") {
    next.mode = Key::ColorMode::kLight;
  }
  const auto* previous = widget.GetProperty(kWindowState);
  if ((previous && previous->choice == next && previous->enabled == enabled) ||
      widget.IsClosed()) {
    return;
  }
  CacheFor(profile).Update(next);
  widget.SetProperty(kWindowState, WindowState{next, enabled});
  // A color change does not require rebuilding the non-client frame. Include
  // transient owned widgets, such as an already-open suggestions popup.
  if (widget.GetNativeView()) {
    views::Widget::ForEachOwnedWidget(
        widget.GetNativeView(),
        [](views::Widget* child) { child->ScheduleThemeChanged(); });
  }
  // The finch artwork can change even when a contrast or custom theme
  // preserves the same color provider key. Repaint the tab icons then too.
  widget.ResetLastColorProviderKey();
  widget.ScheduleThemeChanged();
}

void ApplyWindowTheme(const views::Widget& widget,
                      ::Profile& profile,
                      Key& key) {
  auto* state = widget.GetProperty(kWindowState);
  if (state) {
    state->using_palette = false;
  }
  if (!IsUserProfile(&profile) || key.app_controller) {
    return;
  }
  if (HasSystemColors(key)) {
    static base::NoDestructor<ContrastMixer> contrast;
    key.app_controller = contrast.get();
    return;
  }
  if (widget.user_color_override() ||
      !profile.GetPrefs()->GetBoolean(kWindowColors) || key.custom_theme ||
      key.user_color_source != Key::UserColorSource::kGrayscale) {
    return;
  }
  const auto* service = ThemeServiceFactory::GetForProfile(&profile);
  // Brave also uses grayscale for its untouched default. Respect explicit
  // themes including an intentional choice of gray.
  if (!service || !service->UsingDefaultTheme() || !service->GetIsBaseline() ||
      service->UsingPolicyTheme() || service->UsingDeviceTheme() ||
      profile.GetPrefs()->GetBoolean(prefs::kGrayscaleThemeEnabled)) {
    return;
  }
  const auto choice = LastChoice(profile);
  if (choice.mode && !widget.color_mode_override() &&
      service->GetBrowserColorScheme() ==
          ThemeService::BrowserColorScheme::kSystem) {
    key.color_mode = *choice.mode;
    if (key.color_mode == Key::ColorMode::kLight &&
        key.scheme_variant == Key::SchemeVariant::kDarker) {
      key.scheme_variant.reset();
    }
  }
  // Brave normally sets this before our hook. Recheck after choosing a mode
  // because a Wayfinch dark window can be opened on a light desktop.
  if (key.color_mode == Key::ColorMode::kDark &&
      base::FeatureList::IsEnabled(darker_theme::features::kBraveDarkerTheme) &&
      profile.GetPrefs()->GetBoolean(darker_theme::prefs::kBraveDarkerMode)) {
    key.scheme_variant = Key::SchemeVariant::kDarker;
    return;
  }
  key.app_controller = MixerFor(choice.palette);
  if (state) {
    state->using_palette = true;
  }
}

void ApplyPrivateContrast(Key& key) {
  if (key.app_controller || !HasSystemColors(key)) {
    return;
  }
  static base::NoDestructor<PrivateContrastMixer> contrast;
  key.app_controller = contrast.get();
}

}  // namespace wayfinch
