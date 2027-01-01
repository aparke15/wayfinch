// SPDX-License-Identifier: MPL-2.0
#include "wayfinch/rules.h"

#include <utility>

#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/string_util.h"
#include "url/gurl.h"
#include "url/origin.h"

namespace wayfinch {
namespace {
constexpr size_t kFileLimit = 128 * 1024;

// Only an absent file is safe to create. A zero-length file isn't a valid
// saved list of either kind. The writer uses [] for the last exception.
std::optional<std::string> Read(const base::FilePath& path) {
  if (base::IsLink(path)) {
    return std::nullopt;
  }
  base::File file(path, base::File::FLAG_OPEN | base::File::FLAG_READ |
                            base::File::FLAG_WIN_EXCLUSIVE_WRITE);
  if (file.error_details() == base::File::FILE_ERROR_NOT_FOUND) {
    return std::string();
  }
  if (!file.IsValid()) {
    return std::nullopt;
  }
  const int64_t bytes = file.GetLength();
  if (bytes <= 0 || bytes > static_cast<int64_t>(kFileLimit)) {
    return std::nullopt;
  }
  std::string text(static_cast<size_t>(bytes), '\0');
  if (!file.ReadAndCheck(0, base::as_writable_byte_span(text)) ||
      text.find('\0') != std::string::npos || !base::IsStringUTF8(text) ||
      text.find_first_not_of(" \t\r\n") == std::string::npos) {
    return std::nullopt;
  }
  return text;
}

bool ValidOrigin(const std::string& text) {
  const GURL url(text);
  return text.size() < 8192 && url.is_valid() && url.SchemeIsHTTPOrHTTPS() &&
         url::Origin::Create(url).Serialize() == text;
}

base::ListValue Sites(const std::set<std::string>& origins) {
  base::ListValue list;
  for (const auto& origin : origins) {
    list.Append(origin);
  }
  return list;
}
}  // namespace

RuleStore::RuleStore(const base::FilePath& directory)
    : rules_file_(directory.AppendASCII("blocking.txt")),
      sites_file_(directory.AppendASCII("blocking-exceptions.json")),
      rules_(Read(rules_file_)),
      sites_(Read(sites_file_)) {
  if (!sites_ || sites_->empty()) {
    return;
  }
  auto list = base::JSONReader::ReadList(*sites_, base::JSON_PARSE_RFC);
  if (!list) {
    sites_.reset();
    return;
  }
  for (const auto& site : *list) {
    if (!site.is_string() || !ValidOrigin(site.GetString()) ||
        !exceptions_.insert(site.GetString()).second) {
      exceptions_.clear();
      sites_.reset();
      return;
    }
  }
}

RuleStore::~RuleStore() = default;

void RuleStore::Inspect(base::DictValue& status) const {
  if (rules_) {
    status.Set("rules", *rules_);
  } else {
    status.Set("rulesUnreadable", true);
  }
  if (sites_) {
    status.Set("exceptions", Sites(exceptions_));
  } else {
    status.Set("exceptionsUnreadable", true);
  }
  if (!restored_review_.empty()) {
    status.Set("savedReview", restored_review_.Clone());
  }
}

bool RuleStore::ApplyExceptions(Blocking& engine) const {
  for (const auto& site : exceptions_) {
    if (!engine.SetException(site, true)) {
      return false;
    }
  }
  return true;
}

std::unique_ptr<Blocking> RuleStore::Restore() {
  if (!rules_ || rules_->empty()) {
    return nullptr;
  }
  auto engine =
      Blocking::Prepare(*rules_, Blocking::Mode::kRestore, restored_review_);
  if (!engine || !ApplyExceptions(*engine)) {
    return nullptr;
  }
  return engine;
}

std::unique_ptr<Blocking> RuleStore::Save(const std::string& text,
                                          base::DictValue& report) {
  if (!rules_ || Read(rules_file_) != rules_) {
    return nullptr;
  }
  auto engine = Blocking::Prepare(text, Blocking::Mode::kSave, report);
  if (!engine || !ApplyExceptions(*engine) ||
      (text != *rules_ &&
       !base::ImportantFileWriter::WriteFileAtomically(rules_file_, text))) {
    return nullptr;
  }
  rules_ = text;
  restored_review_.clear();
  return engine;
}

bool RuleStore::ChangeException(const std::string& origin, bool allow) {
  if (!sites_ || !ValidOrigin(origin) ||
      exceptions_.contains(origin) == allow || Read(sites_file_) != sites_) {
    return false;
  }
  auto next = exceptions_;
  if (allow) {
    next.insert(origin);
  } else {
    next.erase(origin);
  }
  auto text = base::WriteJson(Sites(next));
  if (!text || text->size() > kFileLimit ||
      !base::ImportantFileWriter::WriteFileAtomically(sites_file_, *text)) {
    return false;
  }
  sites_ = std::move(text);
  exceptions_ = std::move(next);
  return true;
}

}  // namespace wayfinch
