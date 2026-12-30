// SPDX-License-Identifier: MPL-2.0
#ifndef WAYFINCH_H
#define WAYFINCH_H
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Browser process only. Each handle belongs to a single worker. Do not use it
 * concurrently, after close, or across library versions. All paths and input
 * strings are borrowed NUL-terminated UTF-8. An output string is owned by the
 * caller, must be left unchanged and released exactly once with wayfinch_free.
 * NULL signals failure for pointer-returning functions. Closing NULL is safe.
 * Render returned text as data, never as HTML. */
#define WAYFINCH_ABI_VERSION 1u
uint32_t wayfinch_abi_version(void);
void wayfinch_free(char *owned);

/* The host supplies a trusted profile directory and a 0/1 OS theme flag.
 * Load returns {"appearance":{...},"theme":{...}} with relative resource paths.
 * Save takes only the appearance object, e.g. {"palette":"Iris","mode":"dark"}.
 * Returns 0 on save and -1 on failure. */
char *wayfinch_appearance_load(const char *profile, uint8_t system_dark);
int32_t wayfinch_appearance_save(const char *profile, const char *json);

typedef struct WayfinchRecall WayfinchRecall;
enum WayfinchOpenResult {
    WAYFINCH_ERROR = -1,
    WAYFINCH_OK = 0,
    WAYFINCH_MISSING = 1,
    WAYFINCH_UNREADABLE = 2, /* Wrong key or invalid data. Never replace the file. */
    WAYFINCH_UNKNOWN_SCHEMA = 3
};
/* Search only. key must point to exactly 32 raw bytes, which the host wipes
 * after the call. out is set to NULL on failure. No creation or migration. */
int32_t wayfinch_recall_open(const char *path, const uint8_t *key,
                            size_t key_len, WayfinchRecall **out);
/* Returns a JSON array. now_ms is Unix time in milliseconds. */
char *wayfinch_recall_search(WayfinchRecall *store, const char *query,
                             uint32_t limit, int64_t now_ms);
void wayfinch_recall_close(WayfinchRecall *store);

typedef struct WayfinchBlocker WayfinchBlocker;
WayfinchBlocker *wayfinch_block_new(const char *rules);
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
