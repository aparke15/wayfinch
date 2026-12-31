// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_DISTRIBUTION_H_
#define WAYFINCH_DISTRIBUTION_H_

#include <string>

namespace wayfinch {

// How this copy of the browser reached the PC, read from Windows each time.
struct Distribution {
  // Running from the per-user install folder, with its Setup present.
  bool installed = false;
  // Setup's own registration for this folder is complete. This says nothing
  // about which browser the user has chosen as the default.
  bool registered = false;
  // The release Setup recorded for this folder, as four plain numbers. Empty if
  // this copy is not installed or the record is missing or malformed.
  std::string version;
};

// The only things the browser may ask the installed Setup to do. Setup opens a
// window or the Windows picker. Neither changes anything by itself.
enum class SetupAction { kManage, kDefaults };

// Both functions block on files and the registry. Call them off the UI thread.
Distribution ReadDistribution();
// Checks the installation again, then starts Setup. False if it did not start.
bool OpenSetup(SetupAction action);

}  // namespace wayfinch
#endif
