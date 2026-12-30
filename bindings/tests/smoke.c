// SPDX-License-Identifier: MPL-2.0
// Build as C or C++ against the public header and the shared library.
#include "wayfinch.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

int main(void) {
    const char *page = "https://news.example/";
    const char *ad = "https://ads.example/banner.js";
    const uint8_t unused_key[32] = {0};
    WayfinchRecall *reader = NULL;
    assert(wayfinch_abi_version() == WAYFINCH_ABI_VERSION);
    WayfinchBlocker *blocker = wayfinch_block_new("||ads.example^$script");
    assert(blocker != NULL);
    assert(wayfinch_block_check(blocker, ad, page, "script", "GET") == 1);
    assert(wayfinch_block_exception(blocker, page, 1) == 0);
    assert(wayfinch_block_check(blocker, ad, page, "script", "GET") == 0);
    assert(wayfinch_block_check(blocker, ad, NULL, "script", "GET") == -1);
    wayfinch_block_close(blocker);

    assert(wayfinch_recall_open("absent-test-profile/none.db", unused_key,
                                sizeof unused_key, &reader) == WAYFINCH_MISSING);
    assert(reader == NULL);
    assert(wayfinch_recall_search(reader, "x", 1, 0) == NULL);
    wayfinch_recall_close(reader);

    char *result = wayfinch_appearance_load("absent-test-profile", 1);
    assert(result != NULL && strstr(result, "06-Saffron/lockup-dark.svg") != NULL);
    wayfinch_free(result);
    assert(wayfinch_appearance_save(NULL, "{}") == -1);
    puts("Wayfinch native smoke test passed");
    return 0;
}
