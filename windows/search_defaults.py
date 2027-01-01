# SPDX-License-Identifier: MPL-2.0
r"""Proposed search defaults for new Windows profiles. Not used by prepare.py yet.

docs/own-services.md explains the change and what to test in a built browser.

- A profile created by a build with these hooks starts on DuckDuckGo wherever
  Brave's table would start it on Brave Search. Other countries keep their
  engine.
- A new profile's private windows also start on DuckDuckGo.
- Search addresses no longer carry Brave's partner codes.

A profile remembers the data version it was created with. Wayfinch versions
start at 10000, so an older profile never matches and keeps its engine.

changes(src) validates every hook and returns the files that need new text.
It never writes. Other platforms keep the upstream code.
"""

from pathlib import Path

VERSION = "brave/components/search_engines/brave_prepopulated_engines.h"
ENGINES = "brave/components/search_engines/brave_prepopulated_engines.cc"
REGIONS = "brave/chromium_src/components/regional_capabilities/regional_capabilities_utils.cc"
PRIVATE = "brave/browser/search_engines/search_engine_provider_util.cc"

GUARD = "#if defined(_WIN32)  // Wayfinch\n"

PRIVATE_LOOKUP = """\
  const auto template_url_data =
      prepopulate_data_resolver->GetPrepopulatedEngine(
          TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_BRAVE);
"""

# Upstream text and its Windows replacement. Each must appear exactly once, so
# an upstream change to an address or to the data version stops for a review.
HOOKS = {
    VERSION: [
        ("inline constexpr int kBraveCurrentDataVersion = 35;\n",
         "// Only profiles created by this build or later reach this version.\n"
         "inline constexpr int kWayfinchFirstDataVersion = 10000;\n"
         "inline constexpr int kBraveCurrentDataVersion =\n"
         "    kWayfinchFirstDataVersion + 35;\n"),
    ],
    REGIONS: [
        ("  return *content;\n",
         "  if (version >= TemplateURLPrepopulateData::kWayfinchFirstDataVersion &&\n"
         "      *content == TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_BRAVE) {\n"
         "    // Use the DuckDuckGo entry in each country's own list.\n"
         '    if (country_id == country_codes::CountryId("DE")) {\n'
         "      return TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_DUCKDUCKGO_DE;\n"
         "    }\n"
         '    if (country_id == country_codes::CountryId("AU")) {\n'
         "      return TemplateURLPrepopulateData::\n"
         "          PREPOPULATED_ENGINE_ID_DUCKDUCKGO_AU_NZ_IE;\n"
         "    }\n"
         "    return TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_DUCKDUCKGO;\n"
         "  }\n"
         "  return *content;\n"),
    ],
    PRIVATE: [
        (PRIVATE_LOOKUP,
         "  std::unique_ptr<TemplateURLData> template_url_data;\n"
         "  if (prefs.GetInteger(prefs::kBraveDefaultSearchVersion) >=\n"
         "      TemplateURLPrepopulateData::kWayfinchFirstDataVersion) {\n"
         "    // Each country lists at most one of these.\n"
         "    for (int id :\n"
         "         {TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_DUCKDUCKGO,\n"
         "          TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_DUCKDUCKGO_DE,\n"
         "          TemplateURLPrepopulateData::\n"
         "              PREPOPULATED_ENGINE_ID_DUCKDUCKGO_AU_NZ_IE}) {\n"
         "      template_url_data =\n"
         "          prepopulate_data_resolver->GetPrepopulatedEngine(id);\n"
         "      if (template_url_data) {\n"
         "        break;\n"
         "      }\n"
         "    }\n"
         "  }\n"
         "  if (!template_url_data) {\n"
         "    template_url_data = prepopulate_data_resolver->GetPrepopulatedEngine(\n"
         "        TemplateURLPrepopulateData::PREPOPULATED_ENGINE_ID_BRAVE);\n"
         "  }\n"),
    ],
    ENGINES: [
        ('    "https://duckduckgo.com/?q={searchTerms}&t=brave",\n',
         '    "https://duckduckgo.com/?q={searchTerms}",\n'),
        ('                       "https://duckduckgo.com/?q={searchTerms}&t=bravened",\n',
         '                       "https://duckduckgo.com/?q={searchTerms}",\n'),
        ('                       "https://duckduckgo.com/?q={searchTerms}&t=braveed",\n',
         '                       "https://duckduckgo.com/?q={searchTerms}",\n'),
        ('                       "https://www.ecosia.org/search?tt="\n'
         '#if BUILDFLAG(IS_ANDROID)\n'
         '                       "42b8ae98"\n'
         '#elif BUILDFLAG(IS_IOS)\n'
         '                       "d188c5da"\n'
         '#else\n'
         '                       "e8eb07a6"\n'
         '#endif\n'
         '                       "&q={searchTerms}&addon=brave",\n',
         '                       "https://www.ecosia.org/search?q={searchTerms}",\n'),
        ('    "https://www.qwant.com/?q={searchTerms}&client=brz-brave",\n',
         '    "https://www.qwant.com/?q={searchTerms}",\n'),
        ('                       "https://www.startpage.com/do/"\n'
         '                       "search?q={searchTerms}&segment=startpage.brave",\n',
         '                       "https://www.startpage.com/do/"\n'
         '                       "search?q={searchTerms}",\n'),
        ('                       "https://yandex.ru/search/?clid="\n'
         '#if BUILDFLAG(IS_ANDROID) || BUILDFLAG(IS_IOS)\n'
         '                       "2423859"\n'
         '#else\n'
         '                       "2353835"\n'
         '#endif\n'
         '                       "&text={searchTerms}",\n'
         '                       "https://suggest.yandex.ru/suggest-ff.cgi?"\n'
         '                       "part={searchTerms}&v=3&sn=5&srv=brave_desktop",\n',
         '                       "https://yandex.ru/search/?text={searchTerms}",\n'
         '                       "https://suggest.yandex.ru/suggest-ff.cgi?"\n'
         '                       "part={searchTerms}&v=3&sn=5",\n'),
        # The suggestion address needs an application ID issued to Brave, so
        # this leaves suggestions out.
        ('    "https://search.yahoo.co.jp/search?p={searchTerms}&ei={inputEncoding}&fr="\n'
         '#if BUILDFLAG(IS_ANDROID) || BUILDFLAG(IS_IOS)\n'
         '    "brave-mobile_ext",\n'
         '#else\n'
         '    "brave-desktop_ext",\n'
         '#endif\n'
         '    // suggest url\n'
         '    "https://search.yahooapis.jp/AssistSearchService/V2/"\n'
         '    "webassistSearch?p={searchTerms}&appid="\n'
         '    "dj00aiZpPXVyZmc2WDgzWnA5SSZzPWNvbnN1bWVyc2VjcmV0Jng9MTE-"\n'
         '    "&output=fxjson&fr="\n'
         '#if BUILDFLAG(IS_ANDROID) || BUILDFLAG(IS_IOS)\n'
         '    "brave-mobile_ext",\n'
         '#else\n'
         '    "brave-desktop_ext",\n'
         '#endif\n'
         '    // image url\n'
         '    "https://search.yahoo.co.jp/image/"\n'
         '    "search?p={searchTerms}&ei={inputEncoding}&fr="\n'
         '#if BUILDFLAG(IS_ANDROID) || BUILDFLAG(IS_IOS)\n'
         '    "brave-mobile_ext",\n'
         '#else\n'
         '    "brave-desktop_ext",\n'
         '#endif\n',
         '    "https://search.yahoo.co.jp/search?p={searchTerms}&ei={inputEncoding}",\n'
         '    "",\n'
         '    "https://search.yahoo.co.jp/image/"\n'
         '    "search?p={searchTerms}&ei={inputEncoding}",\n'),
    ],
}

# Text the hooks rely on, with its expected count in the unhooked source.
UPSTREAM = {
    VERSION: [("PREPOPULATED_ENGINE_ID_DUCKDUCKGO,\n", 1),
              ("PREPOPULATED_ENGINE_ID_DUCKDUCKGO_DE,\n", 1),
              ("PREPOPULATED_ENGINE_ID_DUCKDUCKGO_AU_NZ_IE,\n", 1)],
    REGIONS: [("  if (version > 30) {\n    content = base::FindOrNull(kContentV31, country_id);\n", 1),
              ("    version = prefs.GetInteger(::prefs::kBraveDefaultSearchVersion);\n", 1)],
    PRIVATE: [("void SetBraveAsDefaultPrivateSearchProvider(Profile& profile) {\n"
               "  auto& prefs = *profile.GetPrefs();\n", 1),
              ("  DCHECK(template_url_data);\n", 1)],
    # Brave Search describes its own client here. It is not a partner code.
    ENGINES: [("brave_desktop", 1), ("brave-desktop_ext", 3), ("&t=brave", 4)],
}


def guarded(original, replacement):
    return GUARD + replacement + "#else\n" + original + "#endif\n"


def integrate(name, source):
    """Return source with this module's current hooks, or raise on any drift."""
    plain = source
    for old, new in HOOKS[name]:
        plain = plain.replace(guarded(old, new), old)
    # Anything left is an outdated, edited or duplicated hook.
    if "wayfinch" in plain.lower():
        raise ValueError(f"Unexpected existing Wayfinch hook in {name}")
    for text, count in [*UPSTREAM[name], *((old, 1) for old, _ in HOOKS[name])]:
        if plain.count(text) != count:
            raise ValueError(f"Review upstream search defaults in {name} near {text.strip()}")
    for old, new in HOOKS[name]:
        plain = plain.replace(old, guarded(old, new))
    return plain


def changes(src: Path) -> dict[Path, str]:
    """Return the new text of each file under src that is not up to date."""
    result = {}
    for name in HOOKS:
        path = Path(src) / name
        original = path.read_text(encoding="utf-8")
        updated = integrate(name, original)
        if updated != original:
            result[path] = updated
    return result
