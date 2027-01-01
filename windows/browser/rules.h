// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_RULES_H_
#define WAYFINCH_RULES_H_

#include <memory>
#include <optional>
#include <set>
#include <string>

#include "base/files/file_path.h"
#include "base/values.h"
#include "wayfinch/packages.h"

namespace wayfinch {

// Lives only on the profile worker of a profile with blocking installed.
// The engine itself moves to the request sequence after preparation.
class RuleStore {
 public:
  explicit RuleStore(const base::FilePath& directory);
  ~RuleStore();
  void Inspect(base::DictValue& status) const;
  std::unique_ptr<Blocking> Restore();
  std::unique_ptr<Blocking> Save(const std::string& text,
                                 base::DictValue& report);
  bool ChangeException(const std::string& origin, bool allow);

 private:
  bool ApplyExceptions(Blocking& engine) const;
  const base::FilePath rules_file_;
  const base::FilePath sites_file_;
  // Missing means empty. A malformed or inaccessible file stays untouched.
  std::optional<std::string> rules_;
  std::optional<std::string> sites_;
  std::set<std::string> exceptions_;
  base::DictValue restored_review_;
};

}  // namespace wayfinch
#endif
