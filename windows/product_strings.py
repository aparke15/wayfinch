# SPDX-License-Identifier: MPL-2.0
"""Source hooks for the product name in the development browser's own text.

changes(src) validates every anchor and message and returns the files that need
new text. It never writes. The browser process renames only the messages listed
here, in whatever language is loaded, before anything reads them. Services, data
recipients, updates, legal text and engine versions keep Brave's name.
"""

import hashlib
from pathlib import Path
import re

HELPER = "brave/chromium_src/chrome/browser/chrome_resource_bundle_helper.cc"
BUNDLE = "ui/base/resource/resource_bundle.h"
BRANDED = "chrome/app/brave_strings.grd"
GENERATED = "chrome/app/generated_resources.grd"
SETTINGS = "chrome/app/settings_brave_strings.grdp"

BEGIN = "// wayfinch-product-strings: begin\n"
END = "// wayfinch-product-strings: end\n"
GUARD = "#if defined(_WIN32) && !defined(OFFICIAL_BUILD)\n"
BLOCK = re.compile(re.escape(BEGIN) + ".*?" + re.escape(END), re.DOTALL)

# Reviewed one by one. Every "Brave" in these messages means this application.
RENAMED = {
    BRANDED: """
        IDS_PRODUCT_NAME IDS_SHORT_PRODUCT_NAME IDS_TASK_MANAGER_TITLE
        IDS_CAPTIVE_PORTAL_BROWSER_WINDOW_TITLE_FORMAT IDS_WELCOME_TO_CHROME
        IDS_CUSTOMIZE_CHROME IDS_SIDE_PANEL_CUSTOMIZE_CHROME_TITLE IDS_OPEN_IN_CHROME
        IDS_CONTENT_CONTEXT_OPENLINKNEWTAB_INAPP
        IDS_CONTENT_CONTEXT_OPENLINKOFFTHERECORD_INAPP
        IDS_CONTENT_CONTEXT_OPENLINKOFFTHERECORD_INAPP_V2

        IDS_COULDNT_STARTUP_PROFILE_ERROR IDS_PROFILE_TOO_NEW_ERROR
        IDS_PREFERENCES_CORRUPT_ERROR IDS_CANT_WRITE_USER_DIRECTORY_SUMMARY
        IDS_BROWSER_HUNGBROWSER_MESSAGE IDS_ABANDON_DOWNLOAD_DIALOG_BROWSER_MESSAGE
        IDS_UNINSTALL_CLOSE_APP IDS_PENDING_CHANGE_WARNING
        IDS_CHROMELABS_RELAUNCH_FOOTER_MESSAGE
        IDS_SESSION_RESTORE_TURN_OFF_RESTORE_FROM_RESTART IDS_SESSION_RESTORE_TURN_ON

        IDS_OTHER_CHROME_PROFILES_TITLE IDS_MANAGE_CHROME_PROFILES
        IDS_PROFILE_MENU_ADD_PROFILE IDS_PROFILE_MENU_MANAGE_PROFILES
        IDS_PROFILE_MENU_PROFILES_LIST_TITLE IDS_PROFILE_MENU_PLACEHOLDER_PROFILE_NAME
        IDS_PROFILE_CUSTOMIZATION_TEXT IDS_PROFILE_CUSTOMIZATION_TITLE_V2
        IDS_PROFILE_PICKER_MAIN_VIEW_TITLE IDS_PROFILE_PICKER_MAIN_VIEW_TITLE_V2
        IDS_PROFILE_PICKER_MAIN_VIEW_SUBTITLE
        IDS_PROFILE_PICKER_PROFILE_CREATION_FLOW_PROFILE_TYPE_CHOICE_TITLE
        IDS_PROFILE_PICKER_PROFILE_SWITCH_TITLE IDS_PROFILE_PICKER_PROFILE_SWITCH_SUBTITLE
        IDS_PROFILE_SWITCH_PROMO IDS_PROFILE_SWITCH_PROMO_SCREENREADER

        IDS_SET_BROWSER_AS_DEFAULT_MENU_ITEM IDS_DEFAULT_BROWSER_CHANGED_MESSAGE
        IDS_DEFAULT_BROWSER_VISUAL_GUIDED_SETTER_PAGE_TITLE
        IDS_DEFAULT_BROWSER_VISUAL_GUIDED_SETTER_HEADER_TITLE
        IDS_DEFAULT_BROWSER_VISUAL_GUIDED_SETTER_CONTENT_TITLE
        IDS_DEFAULT_BROWSER_VISUAL_GUIDED_SETTER_INSTRUCTION_STEP_2
        IDS_DEFAULT_BROWSER_INFOBAR_TEXT IDS_DEFAULT_BROWSER_PIN_INFOBAR_TEXT
        IDS_DEFAULT_BROWSER_MODAL_TITLE_WITH_SETTINGS_ILLUSTRATION
        IDS_DEFAULT_BROWSER_MODAL_TITLE_WITHOUT_SETTINGS_ILLUSTRATION
        IDS_DEFAULT_BROWSER_BUBBLE_DIALOG_TITLE IDS_DEFAULT_BROWSER_BUBBLE_DIALOG_BODY
        IDS_DEFAULT_BROWSER_BUBBLE_DIALOG_STEPS_PINNED_COMBINED
        IDS_DEFAULT_BROWSER_SUCCESS_TOAST_BODY IDS_PDF_INFOBAR_TEXT
        IDS_PIN_INFOBAR_TEXT IDS_PIN_INFOBAR_BUTTON
        IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_1 IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_2
        IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_3 IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_4
        IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_6 IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_9
        IDS_PIN_INFOBAR_EXPERIMENTAL_MESSAGE_10 IDS_PIN_INFOBAR_EXPERIMENTAL_BUTTON_3
        IDS_PIN_INFOBAR_EXPERIMENTAL_BUTTON_8 IDS_PIN_INFOBAR_EXPERIMENTAL_BUTTON_10

        IDS_STATUS_TRAY_KEEP_CHROME_RUNNING_IN_BACKGROUND
        IDS_STATUS_TRAY_KEEP_CHROME_RUNNING_IN_BACKGROUND_SETTING
        IDS_STARTUP_LAUNCH_INFOBAR_OPT_IN_TITLE IDS_STARTUP_LAUNCH_INFOBAR_OPT_OUT_TITLE
        IDS_SETTINGS_FOREGROUND_LAUNCH_ON_STARTUP_LABEL
        IDS_SETTINGS_FOREGROUND_LAUNCH_ON_STARTUP_SUB_LABEL
        IDS_WIN_NOTIFICATION_SETTINGS_CONTEXT_MENU_ITEM_NAME
        IDS_MEDIA_STREAM_STATUS_TRAY_TEXT_AUDIO_AND_VIDEO
        IDS_MEDIA_STREAM_STATUS_TRAY_TEXT_AUDIO_ONLY
        IDS_MEDIA_STREAM_STATUS_TRAY_TEXT_VIDEO_ONLY
        IDS_DESKTOP_MEDIA_PICKER_SOURCE_TYPE_TAB
        IDS_DESKTOP_MEDIA_PICKER_TITLE_WEB_CONTENTS_ONLY
        IDS_SERIAL_DEVICE_CHOOSER_AUTHORIZE_BLUETOOTH
        IDS_PASSWORDS_PAGE_AUTHENTICATION_PROMPT IDS_PASSWORDS_PAGE_COPY_AUTHENTICATION_PROMPT
        IDS_PASSWORDS_PAGE_EDIT_AUTHENTICATION_PROMPT
        IDS_PASSWORDS_PAGE_EXPORT_AUTHENTICATION_PROMPT
        IDS_PASSWORDS_PAGE_IMPORT_AUTHENTICATION_PROMPT
        IDS_PASSWORDS_PAGE_DELETE_ALL_DATA_AUTHENTICATION_PROMPT
        IDS_EXTENSION_INSTALLED_HEADING IDS_EXTENSIONS_UNINSTALL
        IDS_DOWNLOAD_STATUS_CRX_INSTALL_RUNNING
        IDS_CREATE_SHORTCUT_NOT_APPS_DIALOG_SUBTITLE IDS_CLEAR_BROWSING_DATA_TOAST_BODY
        """.split(),
    GENERATED: """
        IDS_APP_MENU_SEARCH_PLACEHOLDER IDS_SHOW_CUSTOMIZE_CHROME_SIDE_PANEL
        IDS_BAD_FLAGS_FROM_FILE_WARNING_MESSAGE IDS_INTENT_PICKER_BUBBLE_VIEW_STAY_IN_CHROME
        IDS_DEV_TOOLS_CONNECTION_DIALOG_MESSAGE_PART_1 IDS_CHROME_TIP
        IDS_MEDIA_TAB_CAPTURE_NOTIFICATION_TEXT IDS_MEDIA_TAB_CAPTURE_WITH_AUDIO_NOTIFICATION_TEXT
        """.split(),
    SETTINGS: """
        IDS_RELAUNCH_CONFIRMATION_DIALOG_TITLE IDS_SETTINGS_RESTART_TO_APPLY_CHANGES
        IDS_SETTING_NAME_YOUR_PROFILE
        IDS_SETTINGS_DEFAULT_BROWSER_DEFAULT_THANK_YOU
        IDS_SETTINGS_DEFAULT_BROWSER_MAKE_DEFAULT_USER_VALUE
        IDS_SETTINGS_DEFAULT_BROWSER_MAKE_DEFAULT_AND_PIN_USER_VALUE
        IDS_SETTINGS_DEFAULT_BROWSER_ERROR IDS_SETTINGS_DEFAULT_BROWSER_SECONDARY
        """.split(),
}

# Upstream promises synced data here. Wayfinch says only what a default browser
# does, using a sentence that is already translated.
DEFAULT_USE = "IDS_SETTINGS_DEFAULT_BROWSER_MAKE_DEFAULT_USER_VALUE"
DEFAULT_AND_PIN = "IDS_SETTINGS_DEFAULT_BROWSER_MAKE_DEFAULT_AND_PIN_USER_VALUE"
REPLACED = {
    "IDS_DEFAULT_BROWSER_VISUAL_GUIDED_SETTER_CONTENT_DESCRIPTION": DEFAULT_USE,
    "IDS_DEFAULT_BROWSER_MODAL_BODY_WITH_SETTINGS_ILLUSTRATION": DEFAULT_USE,
    "IDS_DEFAULT_BROWSER_MODAL_BODY_WITHOUT_SETTINGS_ILLUSTRATION": DEFAULT_USE,
    "IDS_DEFAULT_BROWSER_MODAL_BODY_WITH_SETTINGS_ILLUSTRATION_UNPINNED": DEFAULT_AND_PIN,
    "IDS_DEFAULT_BROWSER_MODAL_BODY_WITHOUT_SETTINGS_ILLUSTRATION_UNPINNED": DEFAULT_AND_PIN,
}

SECONDARY = "IDS_SETTINGS_DEFAULT_BROWSER_SECONDARY"
SECONDARY_ENGLISH = ("This is a secondary installation of Brave, "
                     "and cannot be made your default browser.")
SECONDARY_TEXT = "Install Wayfinch to make it your default browser."

# These show the name beside Brave's version or on Brave's own pages, so they
# use a message with the same text that is never renamed.
ENGINE_NAME = "IDS_FRIENDLY_COMPANY_NAME"
ENGINE = {
    "chrome/browser/ui/webui/version/version_ui.cc":
        "      {version_ui::kApplicationLabel, IDS_PRODUCT_NAME},\n",
    "chrome/browser/ui/webui/settings/settings_localized_strings_provider.cc":
        '      {"aboutProductTitle", IDS_PRODUCT_NAME},\n',
    "chrome/browser/ui/webui/policy/policy_ui_handler.cc":
        "          /*application_name=*/l10n_util::GetStringUTF8(IDS_PRODUCT_NAME)));\n",
    "chrome/browser/profile_resetter/resettable_settings_snapshot.cc":
        "          l10n_util::GetStringUTF16(IDS_PRODUCT_NAME),\n          version);\n",
    "chrome/common/extensions/manifest_handlers/minimum_chrome_version_checker.cc":
        "        l10n_util::GetStringUTF8(IDS_PRODUCT_NAME), *minimum_version_string);\n",
    "chrome/browser/ui/views/location_bar/location_icon_state_helper.cc":
        "    return l10n_util::GetStringUTF16(IDS_SHORT_PRODUCT_NAME);\n",
}

# The wording that was reviewed. A new sentence may also name a service.
REVIEWED = {
    BRANDED:
        "d2a93e9d500e005d0e7b3cb33fe0ebc3308f07966d727a930613b07dbd511aa0",
    GENERATED:
        "4a264171896fc74db49ae1abb8d5dd5cd0fdd2c38cb63cfd1c7a55bd3d61a6df",
    SETTINGS:
        "2f45573ff58b74d86b6eb5d760d8a468306a0ecd000387ebe2c772e1fb92912d",
}

INCLUDE = '#include "brave/common/resource_bundle_helper.h"\n'
CALL = "  brave::InitializeResourceBundle();\n"
# Both calls work on the raw text. GetLocalizedString() would block later overrides.
UPSTREAM_API = [
    "  std::string LoadLocalizedResourceString(int resource_id) const;\n",
    "  void OverrideLocaleStringResource(int resource_id,\n"
    "                                    const std::u16string& string);\n",
]


def block(code):
    return f"{BEGIN}{GUARD}{code}#endif\n{END}"


def table():
    """List each message with the message that supplies its text."""
    rows = {name: name for names in RENAMED.values() for name in names} | REPLACED
    return "".join(f"    {{{name},\n     {source}}},\n" for name, source in rows.items())


def helper():
    return f"""\
#include <string>

#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "chrome/grit/branded_strings.h"
#include "chrome/grit/generated_resources.h"
#include "ui/base/resource/resource_bundle.h"

namespace {{

struct WayfinchString {{
  int id;
  int source;
}};

constexpr WayfinchString kWayfinchStrings[] = {{
{table()}}};

// Runs before any window, menu or page reads its text.
void NameWayfinchStrings() {{
  auto& bundle = ui::ResourceBundle::GetSharedInstance();
  for (const auto& [id, source] : kWayfinchStrings) {{
    // Locale packs are UTF-8. This read ignores overrides, so order is free.
    std::u16string text;
    if (!base::UTF8ToUTF16(bundle.LoadLocalizedResourceString(source), &text) ||
        text.empty()) {{
      continue;
    }}
    if (id == {SECONDARY} &&
        text == u"{SECONDARY_ENGLISH[:36]}"
                u"{SECONDARY_ENGLISH[36:]}") {{
      text = u"{SECONDARY_TEXT}";
    }}
    base::ReplaceSubstringsAfterOffset(&text, 0, u"Brave", u"Wayfinch");
    bundle.OverrideLocaleStringResource(id, text);
  }}
}}

}}  // namespace
"""


def clean(name, source):
    """Remove this module's blocks and refuse anything that resembles one."""
    source = BLOCK.sub("", source)
    if "wayfinch-product-strings" in source or "NameWayfinchStrings" in source:
        raise ValueError(f"Damaged Wayfinch product name hook in {name}")
    return source


def override(source):
    source = clean(HELPER, source)
    if "wayfinch" in source.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {HELPER}")
    for anchor in (INCLUDE, CALL):
        if source.count(anchor) != 1:
            raise ValueError(f"Review upstream hook in {HELPER} near {anchor.strip()}")
    return (source.replace(INCLUDE, INCLUDE + block(helper()))
            .replace(CALL, CALL + block("  NameWayfinchStrings();\n")))


def engine(name, source):
    """Use the engine's name on Windows and keep the upstream line elsewhere."""
    anchor = ENGINE[name]
    named = re.sub(r"IDS_(SHORT_)?PRODUCT_NAME", ENGINE_NAME, anchor)
    hook = f"{BEGIN}{GUARD}{named}#else\n{anchor}#endif\n{END}"
    source = clean(name, source.replace(hook, anchor))
    if source.count(anchor) != 1:
        raise ValueError(f"Review upstream engine name in {name}")
    return source.replace(anchor, hook)


def reviewed(name, source):
    """Hash the English text of this module's messages in one upstream file."""
    ids = list(RENAMED[name])
    if name == BRANDED:
        ids += [*REPLACED, ENGINE_NAME]
    digest = hashlib.sha256()
    for message in ids:
        # Some platforms have their own wording of the same message.
        found = [" ".join(text.split()) for text in
                 re.findall(rf'<message\b[^>]*?\bname="{message}"[^>]*>(.*?)</message>',
                            source, re.DOTALL)]
        if not any("Brave" in text for text in found):
            raise ValueError(f"Review upstream message {message} in {name}")
        if message == ENGINE_NAME and found != ["Brave"]:
            raise ValueError(f"Review upstream engine name {message} in {name}")
        if message == SECONDARY and SECONDARY_ENGLISH not in found:
            raise ValueError(f"Review upstream message {message} in {name}")
        digest.update("\0".join([message, *found, ""]).encode())
    return digest.hexdigest()


def changes(src: Path) -> dict[Path, str]:
    """Return the new text of each file under src that is not up to date."""
    src = Path(src)
    for name, expected in REVIEWED.items():
        if reviewed(name, (src / name).read_text(encoding="utf-8")) != expected:
            raise ValueError(f"Review the reworded messages in {name}, then update REVIEWED")
    api = (src / BUNDLE).read_text(encoding="utf-8")
    for anchor in UPSTREAM_API:
        if api.count(anchor) != 1:
            raise ValueError(f"Review upstream text in {BUNDLE} near {anchor.strip()}")
    result = {}
    for name in (HELPER, *ENGINE):
        original = (src / name).read_text(encoding="utf-8")
        updated = override(original) if name == HELPER else engine(name, original)
        if updated != original:
            result[src / name] = updated
    return result
