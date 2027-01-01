// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_H
#define WAYFINCH_H
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Browser process only. Each handle has one owner. The compiled blocker may
 * transfer to a dedicated request sequence before use. Do not use a handle
 * concurrently, after close, or across library versions. All paths and input
 * strings are borrowed NUL-terminated UTF-8. An output string is owned by the
 * caller, must be left unchanged and released exactly once with wayfinch_free.
 * NULL signals failure for pointer-returning functions. Closing NULL is safe.
 * Render returned text as data, never as HTML. */
#define WAYFINCH_ABI_VERSION 2u
uint32_t wayfinch_abi_version(void);
void wayfinch_free(char *owned);

/* Check ABI and mask before resolving any optional symbols. The mask describes
 * this library only. A base library has mask zero. */
#define WAYFINCH_BLOCKING 1u
#define WAYFINCH_RECALL 2u
uint32_t wayfinch_module_mask(void);

/* Profile choices for first-party IDs "blocking", "recall", "scripts", "vault".
 * Both calls return the saved state or -1 on error. The browser supplies
 * availability (0/1). Install starts disabled. Enable only after preparation.
 * Enabled is a preference, never permission to capture, fill or run a script.
 * Disable and remove work even if a package has gone missing. The host stops
 * pending work and frees services. Remove keeps personal data. */
enum WayfinchModuleState {
    WAYFINCH_ABSENT = 0,
    WAYFINCH_DISABLED = 1,
    WAYFINCH_ENABLED = 2
};
enum WayfinchModuleAction {
    WAYFINCH_INSTALL = 0,
    WAYFINCH_ENABLE = 1,
    WAYFINCH_DISABLE = 2,
    WAYFINCH_REMOVE = 3
};
int32_t wayfinch_module_state(const char *profile, const char *id);
int32_t wayfinch_module_change(const char *profile, const char *id,
                               uint32_t action, uint8_t available);
enum WayfinchPauseReason {
    WAYFINCH_NO_PAUSE = 0,
    WAYFINCH_PAUSE_MISSING = 1,
    WAYFINCH_PAUSE_INCOMPATIBLE = 2,
    WAYFINCH_PAUSE_WITHDRAWN = 3
};
/* Reconcile once at startup on the profile worker before attempting a load.
 * The host supplies a reason or NO_PAUSE. An existing pause always wins.
 * Returns the effective module state or -1 on error. Only use WITHDRAWN
 * after authenticating a withdrawal. A pause alone is not a revocation list. */
int32_t wayfinch_module_reconcile(const char *profile, const char *id,
                                  uint32_t reason);
/* Read the outstanding reason, NO_PAUSE, or -1 if preferences are unreadable. */
int32_t wayfinch_module_pause_reason(const char *profile, const char *id);

/* The host supplies a trusted profile directory and a 0/1 OS theme flag.
 * Load returns {"appearance":{...},"theme":{...}} with relative resource paths.
 * Save takes only the appearance object, e.g. {"palette":"Iris","mode":"dark"}.
 * Returns 0 on save and -1 on failure. */
char *wayfinch_appearance_load(const char *profile, uint8_t system_dark);
int32_t wayfinch_appearance_save(const char *profile, const char *json);

/* Only exported with WAYFINCH_RECALL. */
typedef struct WayfinchRecall WayfinchRecall;
enum WayfinchOpenResult {
    WAYFINCH_ERROR = -1,
    WAYFINCH_OK = 0,
    WAYFINCH_MISSING = 1,
    WAYFINCH_UNREADABLE = 2, /* Wrong key, invalid data or only a leftover journal.
                              * Never replace the files. */
    WAYFINCH_UNKNOWN_SCHEMA = 3,
    WAYFINCH_MISSING_KEY = 4
};
/* Search only. key must point to exactly 32 raw bytes, which the host wipes
 * after the call. out is set to NULL on failure. No creation or migration. */
int32_t wayfinch_recall_open(const char *path, const uint8_t *key,
                            size_t key_len, WayfinchRecall **out);
#ifdef _WIN32
/* Search an enabled profile's existing recall.db using its Windows account
 * protected recall.key. This call never creates either file. */
int32_t wayfinch_recall_open_profile(const char *profile, WayfinchRecall **out);
#endif
/* Returns a JSON array. now_ms is Unix time in milliseconds. */
char *wayfinch_recall_search(WayfinchRecall *store, const char *query,
                             uint32_t limit, int64_t now_ms);
void wayfinch_recall_close(WayfinchRecall *store);
#ifdef _WIN32
/* Permanently delete saved history of an enabled profile. Call only after a
 * separate explicit confirmation, with the profile's recorder stopped, on the
 * worker that owns its Recall handles.
 * A nonempty address must be an absolute HTTP(S) URL. It deletes that page and
 * all its fragment variants, with their visits, closed tabs and search text. The
 * path and query must match. Exactly "" deletes everything recorded.
 * Returns 0 on success, including no match or no saved files, and -1 on error with
 * nothing deleted. NULL, an invalid address, a profile without Recall enabled,
 * a missing or unreadable key and an unreadable index are errors. Never creates
 * or replaces recall.key or recall.db, changes the saved rules or starts
 * recording. Logical deletion only: backups and storage media may keep traces. */
int32_t wayfinch_recall_forget(const char *profile, const char *address);
#endif

/* The built-in sensitive list as editable text, one rule per line, for example
 * to reset an edited list. Release with wayfinch_free. */
char *wayfinch_recall_default_rules(void);
#ifdef _WIN32
/* Show these lists for review before each recording session. Returns
 * {"sensitive":"...","excluded":"..."} for an enabled profile: the lists from the
 * last successful start, or the built-in list and "" if there are none. Never
 * writes. NULL if Recall is not enabled or the saved recall.rules is unreadable.
 * Do not fall back to the defaults then, because the person's exclusions would
 * be missing. Saved lists are not approval. Release with wayfinch_free. */
char *wayfinch_recall_review(const char *profile);
/* JavaScript expression to run in an isolated world of an approved document.
 * password_only: 0 reads the page, 1 only checks for password fields. Any other
 * value returns NULL. Both return {url, password, title, text, scroll}, or null
 * when unknown. Never store a password-only result. Release with wayfinch_free. */
char *wayfinch_recall_extractor(uint8_t password_only);
/* Recording is separate from search and never starts by itself. Approval covers
 * one handle and is not saved. Stop it, drop pending reports and cancel page
 * extraction on disable, removal, profile teardown and exit. An open handle does
 * not notice a later module change. Keep one recorder per profile. */
typedef struct WayfinchRecorder WayfinchRecorder;
/* Call only after the person approves these exact lists for this session, on a
 * profile with Recall enabled. "" is an empty list. Each list holds at most
 * 128 KiB of UTF-8. A bad list rejects the call before anything is read or
 * written. Success saves both lists in recall.rules, protected by the Windows
 * account, for the next review. An unreadable recall.rules is never replaced and
 * refuses the start. Creates recall.key and recall.db if both
 * are absent, or a new recall.db for an existing readable key. Never replaces
 * an unreadable key or index. Deletes saved pages that match the new rules.
 * Returns NULL on failure. If only the final save fails, the old lists stay but
 * the key and index may already exist and matching pages are already deleted. */
WayfinchRecorder *wayfinch_recall_start_reviewed(const char *profile,
                                                 const char *sensitive,
                                                 const char *excluded);
/* Check the committed URL before extraction. 1 allowed, 0 refused, -1 error.
 * This covers the address only. Capture checks everything again. */
int32_t wayfinch_recall_permits(const WayfinchRecorder *recorder, const char *url);
/* 1 indexed or unchanged, 0 refused, -1 error. The report is one JSON object
 * with exactly these fields, all required, and integers without a decimal point:
 *   url, reported_url, title, text, tab            string
 *   document, reported_document, idle_ms           unsigned 64-bit integer
 *   time_ms, foreground_ms, scroll_y               signed 64-bit integer
 *   private, password_field, locked                boolean
 * url and document are the browser's current values when extraction finishes.
 * The reported pair identifies the extracted document. tab is a host-generated
 * ID of 1 to 256 bytes, never page data. Each accepted report counts as a new
 * visit, so foreground_ms must not include time from an earlier report. Under
 * 5000 is refused. A password field also deletes that page's saved copy. */
int32_t wayfinch_recall_capture(WayfinchRecorder *recorder, const char *report_json);
void wayfinch_recall_stop(WayfinchRecorder *recorder);
#endif

/* Only exported with WAYFINCH_BLOCKING. */
typedef struct WayfinchBlocker WayfinchBlocker;
WayfinchBlocker *wayfinch_block_new(const char *rules);
/* Review a local list up to 128 KiB. Returns owned JSON with accepted, errors,
 * hints and up to 12 issues {line,code,hint}. Pass NULL for out to review only,
 * or the address of an empty slot to also compile the list when valid.
 * Only for a previously saved list, restore=1 retains the accepted lines.
 * Always check *out separately. A refusal returns a report but no blocker. */
char *wayfinch_block_prepare(const char *rules, uint8_t restore, WayfinchBlocker **out);
/* A single check. 2 site exception, 1 block, 0 allow, -1 error.
 * line receives the matched one-based rule position, or 0 when unavailable. */
int32_t wayfinch_block_decide(const WayfinchBlocker *blocker, const char *url,
                              const char *top, const char *kind, const char *method,
                              uint32_t *line);
/* 1 block, 0 allow, -1 error. top is the committed top-level page URL. */
int32_t wayfinch_block_check(const WayfinchBlocker *blocker, const char *url,
                             const char *top, const char *kind, const char *method);
/* 1 exempts this exact origin, 0 revokes. Returns 0 on success or -1 on error. */
int32_t wayfinch_block_exception(WayfinchBlocker *blocker, const char *top, uint8_t allow);
void wayfinch_block_close(WayfinchBlocker *blocker);

#ifdef __cplusplus
}
#endif
#endif
