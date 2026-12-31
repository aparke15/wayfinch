// SPDX-License-Identifier: MPL-2.0

#[cfg(not(feature = "recall"))]
fn main() {}

#[cfg(feature = "recall")]
fn main() {
    // Use the same SQLite3 Multiple Ciphers and FTS5 configuration on every target.
    // Compiling from the locked source crate keeps clean checkouts self-contained.
    let source = sqlite3mc_src::source_dir();
    println!("cargo:rerun-if-changed=build.rs");
    let mut build = cc::Build::new();
    build
        .file(source.join(sqlite3mc_src::SOURCE_FILE))
        .include(source)
        .warnings(false)
        .opt_level(2);
    for flag in [
        "SQLITE_ENABLE_FTS5",
        "SQLITE_ENABLE_COLUMN_METADATA",
        "SQLITE_OMIT_SHARED_CACHE",
        "SQLITE_LIKE_DOESNT_MATCH_BLOBS",
        "SQLITE_OMIT_LOAD_EXTENSION",
    ] {
        build.define(flag, None);
    }
    for (flag, value) in [
        ("SQLITE_THREADSAFE", "2"),
        ("SQLITE_DEFAULT_WAL_SYNCHRONOUS", "1"),
        ("SQLITE_DEFAULT_FOREIGN_KEYS", "1"),
        ("SQLITE_DQS", "0"),
        ("SQLITE_DEFAULT_MEMSTATUS", "0"),
        ("SQLITE_USER_AUTHENTICATION", "0"),
        ("SQLITE_TEMP_STORE", "3"),
    ] {
        build.define(flag, value);
    }
    build.compile("wayfinch_sqlite3mc");
}
