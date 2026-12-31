// SPDX-License-Identifier: MPL-2.0
//! Recovery through the C interface with real Windows key protection. The kill
//! tests run this same binary as a separate process and terminate it.
#![cfg(all(windows, feature = "recall"))]

use serde_json::{Value, json};
use std::{
    env,
    ffi::{CStr, CString},
    fs,
    io::{self, BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    ptr,
};
use wayfinch::*;
use wayfinch_core::{
    modules::{Action, Module, Modules},
    recall::Recorder,
};

const NOW: i64 = 1_767_225_600_000;

fn c(text: &str) -> CString {
    CString::new(text).unwrap()
}

fn path(profile: &Path) -> CString {
    c(profile.to_str().unwrap())
}

fn enabled_profile() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for action in [Action::Install, Action::Enable] {
        Modules::change(dir.path(), Module::Recall, action, true).unwrap();
    }
    dir
}

fn start(profile: &Path, excluded: &str) -> *mut Recorder {
    let (profile, excluded) = (path(profile), c(excluded));
    // SAFETY: The strings outlive the call. Each handle is stopped once.
    unsafe { wayfinch_recall_start_reviewed(profile.as_ptr(), c"".as_ptr(), excluded.as_ptr()) }
}

fn stop(recorder: *mut Recorder) {
    // SAFETY: Tests stop each handle once and do not use it again.
    unsafe { wayfinch_recall_stop(recorder) }
}

fn capture(recorder: *mut Recorder, n: i64) -> i32 {
    let url = format!("https://garden.example/{n}");
    let report = c(&json!({
        "url": url, "reported_url": url, "document": 1, "reported_document": 1,
        "private": false, "password_field": false, "locked": false, "idle_ms": 0,
        "time_ms": NOW + n, "foreground_ms": 5000, "title": "Marigold",
        "text": format!("crocus{n}"), "scroll_y": 0, "tab": "tab",
    })
    .to_string());
    // SAFETY: The handle is live and the string outlives the call.
    unsafe { wayfinch_recall_capture(recorder, report.as_ptr()) }
}

fn forget(profile: &Path, address: &str) -> i32 {
    let (profile, address) = (path(profile), c(address));
    // SAFETY: Both strings outlive the call.
    unsafe { wayfinch_recall_forget(profile.as_ptr(), address.as_ptr()) }
}

/// The status of a search, and the hits if the index opened.
fn search(profile: &Path, query: &str) -> (i32, Vec<Value>) {
    let (profile, query, mut reader) = (path(profile), c(query), ptr::null_mut());
    // SAFETY: Inputs are live. The reader and the result are released once.
    unsafe {
        let status = wayfinch_recall_open_profile(profile.as_ptr(), &mut reader);
        if status != 0 {
            return (status, Vec::new());
        }
        let text = wayfinch_recall_search(reader, query.as_ptr(), 20, NOW);
        assert!(!text.is_null());
        let hits = serde_json::from_str(CStr::from_ptr(text).to_str().unwrap()).unwrap();
        wayfinch_free(text);
        wayfinch_recall_close(reader);
        (status, hits)
    }
}

fn saved_exclusions(profile: &Path) -> Option<String> {
    let profile = path(profile);
    // SAFETY: The path outlives the call and a fresh string is released once.
    unsafe {
        let text = wayfinch_recall_review(profile.as_ptr());
        if text.is_null() {
            return None;
        }
        let lists: Value = serde_json::from_str(CStr::from_ptr(text).to_str().unwrap()).unwrap();
        wayfinch_free(text);
        Some(lists["excluded"].as_str().unwrap().to_owned())
    }
}

fn files(profile: &Path) -> Vec<(std::ffi::OsString, Vec<u8>)> {
    let mut files: Vec<_> = fs::read_dir(profile)
        .unwrap()
        .map(|entry| entry.unwrap())
        .map(|entry| (entry.file_name(), fs::read(entry.path()).unwrap()))
        .collect();
    files.sort();
    files
}

#[test]
fn a_journal_without_its_index_is_reported_and_kept() {
    let dir = enabled_profile();
    let profile = dir.path();
    let recorder = start(profile, "");
    assert_eq!(capture(recorder, 1), 1);
    // Copy the journal while it is in use, as a crash would leave it.
    let (index, wal) = (profile.join("recall.db"), profile.join("recall.db-wal"));
    let (main, left) = (fs::read(&index).unwrap(), fs::read(&wal).unwrap());
    stop(recorder);
    fs::remove_file(&index).unwrap();
    fs::write(&wal, &left).unwrap();
    let key = fs::read(profile.join("recall.key")).unwrap();
    let refused = |status| {
        let before = files(profile);
        assert_eq!(search(profile, "").0, status);
        assert!(start(profile, "").is_null());
        assert_eq!(forget(profile, ""), -1);
        assert!(files(profile) == before);
    };
    refused(2);
    fs::remove_file(profile.join("recall.key")).unwrap();
    refused(4);
    // Returning both files recovers the page.
    fs::write(profile.join("recall.key"), key).unwrap();
    fs::write(&index, main).unwrap();
    assert_eq!(search(profile, "crocus1").1.len(), 1);
}

/// Does nothing unless another test started this binary for it.
#[test]
fn child_process() {
    let Ok(work) = env::var("WAYFINCH_RECOVERY_WORK") else {
        return;
    };
    // Leave no process behind if the parent test ends without killing this one.
    std::thread::spawn(|| {
        let _ = io::copy(&mut io::stdin(), &mut io::sink());
        std::process::exit(1);
    });
    let profile = PathBuf::from(env::var_os("WAYFINCH_RECOVERY_DIR").unwrap());
    let recorder = (work == "record").then(|| start(&profile, "old.example"));
    for n in 1..=i64::MAX {
        match recorder {
            Some(recorder) => assert_eq!(capture(recorder, n), 1),
            None => {
                let recorder = start(&profile, &format!("site{n}.example"));
                assert!(!recorder.is_null());
                stop(recorder);
            }
        }
        // The test runner prints its own text without a line break first.
        let mut out = io::stdout().lock();
        writeln!(out, "\ndone {n}").unwrap();
        out.flush().unwrap();
    }
}

/// Terminate a working child once it reports this many steps. Returns the last
/// step whose report arrived.
fn kill_after(work: &str, profile: &Path, steps: i64) -> i64 {
    let mut child = Command::new(env::current_exe().unwrap())
        .args(["--exact", "child_process", "--nocapture"])
        .env("WAYFINCH_RECOVERY_WORK", work)
        .env("WAYFINCH_RECOVERY_DIR", profile)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut done = 0;
    for line in BufReader::new(child.stdout.take().unwrap()).lines() {
        let line = line.unwrap();
        if let Some(n) = line.strip_prefix("done ").and_then(|n| n.parse().ok()) {
            done = n;
            if done == steps {
                child.kill().unwrap();
            }
        }
    }
    child.wait().unwrap();
    assert!(done >= steps, "the child stopped early");
    done
}

/// Includes anything a killed process left under a temporary name.
fn no_plaintext(dir: &Path) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            no_plaintext(&path);
            continue;
        }
        let data = fs::read(&path).unwrap();
        for word in ["garden", "Marigold", "crocus", ".example", "SQLite format"] {
            assert!(
                !data.windows(word.len()).any(|w| w == word.as_bytes()),
                "{word} is readable in {path:?}"
            );
        }
    }
}

#[test]
fn recorded_pages_survive_a_killed_process() {
    for steps in [1, 9, 25] {
        let dir = enabled_profile();
        let done = kill_after("record", dir.path(), steps);
        no_plaintext(dir.path());
        let key = fs::read(dir.path().join("recall.key")).unwrap();
        for n in 1..=done {
            let hits = search(dir.path(), &format!("crocus{n}")).1;
            let url = format!("https://garden.example/{n}");
            assert!(
                hits.iter().any(|hit| hit["url"] == url),
                "lost {n} of {done}"
            );
        }
        assert_eq!(saved_exclusions(dir.path()).unwrap(), "old.example");
        // Clearing and recording work again with the same key.
        assert_eq!(forget(dir.path(), ""), 0);
        assert_eq!(search(dir.path(), ""), (0, Vec::new()));
        let recorder = start(dir.path(), "");
        assert_eq!(capture(recorder, 1), 1);
        stop(recorder);
        assert_eq!(fs::read(dir.path().join("recall.key")).unwrap(), key);
    }
}

#[test]
fn a_kill_while_saving_lists_leaves_one_complete_review() {
    for steps in 1..=12 {
        let dir = enabled_profile();
        let done = kill_after("review", dir.path(), steps);
        no_plaintext(dir.path());
        let saved = saved_exclusions(dir.path()).unwrap();
        // The step after the last report may also have finished.
        let expected = [done, done + 1].map(|n| format!("site{n}.example"));
        assert!(expected.contains(&saved), "{saved} after {done}");
        let recorder = start(dir.path(), &saved);
        assert_eq!(capture(recorder, 1), 1);
        stop(recorder);
    }
}
