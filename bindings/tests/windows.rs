// SPDX-License-Identifier: MPL-2.0
#![cfg(all(windows, feature = "recall"))]

use serde_json::{Value, json};
use std::{
    ffi::{CStr, CString, c_char},
    fs,
    path::Path,
    ptr,
};
use wayfinch::{windows::WindowsKeySlot, *};
use wayfinch_core::{
    modules::{Action, Module, Modules},
    recall::{Consent, DEFAULT_SENSITIVE, KeySlot, Recorder, Rules, Store},
};

#[test]
fn windows_slot_roundtrips_and_never_replaces_a_reserved_key() {
    let profile = tempfile::tempdir().unwrap();
    let path = profile.path().join("recall.key");
    let mut slot = WindowsKeySlot::new(profile.path());
    assert!(slot.load().unwrap().is_none());
    let test_key = [73; 32];
    slot.install_new(&test_key).unwrap();
    let bytes = fs::read(&path).unwrap();
    assert!(!bytes.windows(32).any(|window| window == test_key));
    assert!(slot.install_new(&[74; 32]).is_err());
    let reopened = WindowsKeySlot::new(profile.path());
    assert_eq!(*reopened.load().unwrap().unwrap(), test_key);
    for broken in [vec![], vec![42; 64], vec![13; 16 * 1024 + 1]] {
        fs::write(&path, &broken).unwrap();
        assert!(reopened.load().is_err());
        assert!(slot.install_new(&test_key).is_err());
        assert_eq!(fs::read(&path).unwrap(), broken);
    }
}

#[test]
fn native_reader_needs_an_enabled_profile_and_existing_key_and_index() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let name = CString::new(profile.to_str().unwrap()).unwrap();
    let db = profile.join("recall.db");
    let key = profile.join("recall.key");
    let open = |expected| {
        let mut reader = ptr::null_mut();
        // SAFETY: The strings and out pointer are live, and all handles are closed once.
        unsafe {
            assert_eq!(
                wayfinch_recall_open_profile(name.as_ptr(), &mut reader),
                expected
            );
            assert_eq!(reader.is_null(), expected != 0);
            wayfinch_recall_close(reader);
        }
    };
    open(-1);
    Modules::change(profile, Module::Recall, Action::Install, true).unwrap();
    open(-1);
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    open(1);
    assert!(!key.exists() && !db.exists());
    let mut slot = WindowsKeySlot::new(profile);
    let consent = Consent::Reviewed(Rules::new("", "").unwrap());
    drop(Recorder::start(&db, &mut slot, consent).unwrap().unwrap());
    open(0);
    Modules::change(profile, Module::Recall, Action::Disable, false).unwrap();
    open(-1);
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    let contents = fs::read(&db).unwrap();
    fs::remove_file(&key).unwrap();
    open(4);
    assert!(!key.exists());
    assert_eq!(fs::read(&db).unwrap(), contents);
}

const URL: &str = "https://garden.example/notes";
const NOW: i64 = 1_767_225_600_000;

fn c(text: &str) -> CString {
    CString::new(text).unwrap()
}

fn enabled_profile() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    for action in [Action::Install, Action::Enable] {
        Modules::change(dir.path(), Module::Recall, action, true).unwrap();
    }
    dir
}

fn start(profile: &Path, sensitive: &str, excluded: &str) -> *mut Recorder {
    let (profile, sensitive, excluded) = (c(profile.to_str().unwrap()), c(sensitive), c(excluded));
    // SAFETY: The strings outlive the call. Each test stops its own handle.
    unsafe {
        wayfinch_recall_start_reviewed(profile.as_ptr(), sensitive.as_ptr(), excluded.as_ptr())
    }
}

fn stop(recorder: *mut Recorder) {
    // SAFETY: Tests stop each handle once and do not use it again.
    unsafe { wayfinch_recall_stop(recorder) }
}

fn report(changes: Value) -> Value {
    let mut report = json!({
        "url": URL, "reported_url": URL, "document": u64::MAX, "reported_document": u64::MAX,
        "private": false, "password_field": false, "locked": false, "idle_ms": 0,
        "time_ms": NOW, "foreground_ms": 5000, "title": "Balcony garden",
        "text": "The first saffron crocus opened.", "scroll_y": 12, "tab": "tab-1",
    });
    for (name, value) in changes.as_object().unwrap() {
        report[name] = value.clone();
    }
    report
}

fn capture(recorder: *mut Recorder, json: &str) -> i32 {
    let json = c(json);
    // SAFETY: The handle is null or live and the string outlives the call.
    unsafe { wayfinch_recall_capture(recorder, json.as_ptr()) }
}

fn permits(recorder: *const Recorder, url: &str) -> i32 {
    let url = c(url);
    // SAFETY: The handle is null or live and the string outlives the call.
    unsafe { wayfinch_recall_permits(recorder, url.as_ptr()) }
}

fn open(profile: &Path) -> *mut Store {
    let (profile, mut reader) = (c(profile.to_str().unwrap()), ptr::null_mut());
    // SAFETY: The path and out pointer are live. Tests close each reader once.
    unsafe {
        assert_eq!(
            wayfinch_recall_open_profile(profile.as_ptr(), &mut reader),
            0
        );
    }
    reader
}

unsafe fn take(text: *mut c_char) -> String {
    assert!(!text.is_null());
    // SAFETY: Callers pass a fresh string from the library and give it up here.
    unsafe {
        let copy = CStr::from_ptr(text).to_str().unwrap().to_owned();
        wayfinch_free(text);
        copy
    }
}

fn search(reader: *mut Store, query: &str) -> Vec<Value> {
    let query = c(query);
    // SAFETY: The reader is live and the fresh result is released by take.
    let json = unsafe { take(wayfinch_recall_search(reader, query.as_ptr(), 20, NOW)) };
    serde_json::from_str(&json).unwrap()
}

fn find(profile: &Path, query: &str) -> Vec<Value> {
    let reader = open(profile);
    let hits = search(reader, query);
    // SAFETY: This handle was opened above and is closed once.
    unsafe { wayfinch_recall_close(reader) };
    hits
}

/// Names and contents of everything in the profile.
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
fn recorded_pages_are_searchable_during_and_after_each_session() {
    let dir = enabled_profile();
    let profile = dir.path();
    // SAFETY: The fresh string is released by take.
    let rules = unsafe { take(wayfinch_recall_default_rules()) };
    assert_eq!(rules, DEFAULT_SENSITIVE);
    let recorder = start(profile, &rules, "");
    assert!(!recorder.is_null());
    let reader = open(profile);
    assert!(search(reader, "saffron").is_empty());
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    // The reader stays open across writes and sees each one.
    let hits = search(reader, "saffron");
    assert_eq!(hits[0]["url"], URL);
    assert_eq!(hits[0]["scrollY"], 12);
    let other = "https://garden.example/herbs";
    let herbs = report(json!({
        "url": other, "reported_url": other, "text": "Thyme and sage", "time_ms": NOW + 1,
    }));
    assert_eq!(capture(recorder, &herbs.to_string()), 1);
    assert_eq!(search(reader, "thyme").len(), 1);
    stop(recorder);
    assert_eq!(search(reader, "thyme").len(), 1);

    // A new session keeps the key and index, and its visits do not collide.
    let key = fs::read(profile.join("recall.key")).unwrap();
    let recorder = start(profile, &rules, "");
    assert!(!recorder.is_null());
    let again = report(json!({"time_ms": NOW + 2, "tab": "tab-2"}));
    assert_eq!(capture(recorder, &again.to_string()), 1);
    assert_eq!(search(reader, "saffron").len(), 1);
    // SAFETY: The reader is live and closed once.
    unsafe { wayfinch_recall_close(reader) };
    stop(recorder);
    assert_eq!(fs::read(profile.join("recall.key")).unwrap(), key);
    assert_eq!(find(profile, "").len(), 2);

    let key = WindowsKeySlot::new(profile).load().unwrap().unwrap();
    let store = Store::open_reader(&profile.join("recall.db"), &key).unwrap();
    for (visit, url) in [(1, URL), (2, other), (3, URL)] {
        let trail = store.trail(visit).unwrap();
        assert_eq!(trail.len(), 1);
        assert_eq!((trail[0].id, trail[0].url.as_str()), (visit, url));
    }
    drop(store);

    // Newly reviewed exclusions also remove what an earlier session saved.
    let recorder = start(profile, &rules, "garden.example/herbs");
    assert!(!recorder.is_null());
    stop(recorder);
    assert!(find(profile, "thyme").is_empty());
    assert_eq!(find(profile, "saffron").len(), 1);
}

#[test]
fn recording_needs_valid_rules_and_an_enabled_profile_before_any_write() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let refused = |sensitive: &str, excluded: &str| {
        let before = files(profile);
        assert!(start(profile, sensitive, excluded).is_null());
        assert_eq!(files(profile), before);
    };
    refused("", "");
    Modules::change(profile, Module::Recall, Action::Install, true).unwrap();
    refused("", "");
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    refused("wrong host", "");
    refused("", "https://site.example:8080");
    let (name, invalid) = (c(profile.to_str().unwrap()), [0xffu8, 0]);
    let (p, rules) = (name.as_ptr(), c"".as_ptr());
    // SAFETY: Every input is null or a live terminated string.
    unsafe {
        assert!(wayfinch_recall_start_reviewed(ptr::null(), rules, rules).is_null());
        assert!(wayfinch_recall_start_reviewed(rules, rules, rules).is_null());
        assert!(wayfinch_recall_start_reviewed(p, ptr::null(), rules).is_null());
        assert!(wayfinch_recall_start_reviewed(p, rules, ptr::null()).is_null());
        assert!(wayfinch_recall_start_reviewed(p, invalid.as_ptr().cast(), rules).is_null());
    }
    assert_eq!(files(profile).len(), 1);
    let recorder = start(profile, "", "");
    assert!(!recorder.is_null());
    stop(recorder);
    for action in [Action::Disable, Action::Remove] {
        Modules::change(profile, Module::Recall, action, false).unwrap();
        refused("", "");
    }
}

#[test]
fn refused_and_malformed_reports_leave_nothing_behind() {
    let dir = enabled_profile();
    let profile = dir.path();
    let recorder = start(profile, DEFAULT_SENSITIVE, "skip.example");
    assert!(!recorder.is_null());
    let (excluded, sensitive) = ("https://skip.example/", "https://mail.google.com/");
    for (url, expected) in [(URL, 1), (excluded, 0), (sensitive, 0), ("about:blank", 0)] {
        assert_eq!(permits(recorder, url), expected, "{url}");
    }
    assert_eq!(permits(ptr::null(), URL), -1);
    for change in [
        json!({"private": true}),
        json!({"password_field": true}),
        json!({"locked": true}),
        json!({"idle_ms": 120_000}),
        json!({"foreground_ms": 4999}),
        json!({"reported_document": 1}),
        json!({"reported_url": "https://garden.example/other"}),
        json!({"url": excluded, "reported_url": excluded}),
        json!({"url": sensitive, "reported_url": sensitive}),
        json!({"url": "about:blank", "reported_url": "about:blank"}),
    ] {
        let json = report(change.clone()).to_string();
        assert_eq!(capture(recorder, &json), 0, "{change}");
    }
    let good = report(json!({}));
    for name in good.as_object().unwrap().keys() {
        let mut missing = good.clone();
        missing.as_object_mut().unwrap().remove(name);
        assert_eq!(capture(recorder, &missing.to_string()), -1, "{name}");
        assert_eq!(
            capture(recorder, &report(json!({name: null})).to_string()),
            -1
        );
    }
    for change in [
        json!({"visit": 1}),
        json!({"document": -1}),
        json!({"time_ms": 1.0}),
        json!({"time_ms": -1}),
        json!({"private": 0}),
        json!({"tab": ""}),
        json!({"tab": "a".repeat(257)}),
    ] {
        let json = report(change.clone()).to_string();
        assert_eq!(capture(recorder, &json), -1, "{change}");
    }
    // The same values in declaration order, which is not an object.
    let array = json!([
        URL, URL, 1, 1, false, false, false, 0, NOW, 5000, "Title", "Text", 0, "tab"
    ]);
    let valid = good.to_string();
    let repeated = valid.replacen('{', "{\"private\":true,", 1);
    for json in [
        &array.to_string(),
        &repeated,
        &format!("{valid} {valid}"),
        "",
        "{}",
    ] {
        assert_eq!(capture(recorder, json), -1, "{json}");
    }
    assert_eq!(capture(ptr::null_mut(), &valid), -1);
    // SAFETY: The recorder is live and null strings are part of the contract.
    unsafe {
        assert_eq!(wayfinch_recall_capture(recorder, ptr::null()), -1);
        assert_eq!(wayfinch_recall_permits(recorder, ptr::null()), -1);
    }
    assert!(find(profile, "").is_empty());

    // The handle still works, and a password field removes the saved copy.
    assert_eq!(capture(recorder, &valid), 1);
    assert_eq!(find(profile, "").len(), 1);
    let password = report(json!({"password_field": true})).to_string();
    assert_eq!(capture(recorder, &password), 0);
    assert!(find(profile, "").is_empty());
    stop(recorder);
    stop(ptr::null_mut());
}

#[test]
fn recording_never_replaces_an_unreadable_key_or_index() {
    let dir = enabled_profile();
    let profile = dir.path();
    let (key, db) = (profile.join("recall.key"), profile.join("recall.db"));
    let recorder = start(profile, "", "");
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    stop(recorder);
    let (good_key, good_db) = (fs::read(&key).unwrap(), fs::read(&db).unwrap());
    let refused = || {
        let before = files(profile);
        assert!(start(profile, "", "").is_null());
        assert_eq!(files(profile), before);
    };
    for broken in [vec![], vec![42; 64]] {
        fs::write(&key, &broken).unwrap();
        refused();
        fs::write(&key, &good_key).unwrap();
        fs::write(&db, &broken).unwrap();
        refused();
        fs::write(&db, &good_db).unwrap();
    }
    fs::remove_file(&key).unwrap();
    refused();
    // A valid key for some other index.
    WindowsKeySlot::new(profile).install_new(&[7; 32]).unwrap();
    refused();
    fs::write(&key, &good_key).unwrap();
    assert_eq!(find(profile, "saffron").len(), 1);
    // An unreadable key is kept even when there is no index to protect.
    fs::remove_file(&db).unwrap();
    fs::write(&key, [42; 64]).unwrap();
    refused();
}

fn try_review(profile: &Path) -> Option<Value> {
    let profile = c(profile.to_str().unwrap());
    // SAFETY: The path outlives the call. A fresh string is released by take.
    unsafe {
        let json = wayfinch_recall_review(profile.as_ptr());
        (!json.is_null()).then(|| serde_json::from_str(&take(json)).unwrap())
    }
}

fn lists(sensitive: &str, excluded: &str) -> Option<Value> {
    Some(json!({"sensitive": sensitive, "excluded": excluded}))
}

#[test]
fn a_first_review_shows_defaults_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let review = |expected| {
        let before = files(profile);
        assert_eq!(try_review(profile), expected);
        assert_eq!(files(profile), before);
    };
    review(None);
    Modules::change(profile, Module::Recall, Action::Install, true).unwrap();
    review(None);
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    review(lists(DEFAULT_SENSITIVE, ""));
    review(lists(DEFAULT_SENSITIVE, ""));
    // SAFETY: Every input is null or a live terminated string.
    unsafe {
        assert!(wayfinch_recall_review(ptr::null()).is_null());
        assert!(wayfinch_recall_review(c"".as_ptr()).is_null());
        assert!(wayfinch_recall_review([0xffu8, 0].as_ptr().cast()).is_null());
    }
}

#[test]
fn reviewed_lists_are_protected_and_reload_exactly() {
    let dir = enabled_profile();
    let profile = dir.path();
    let saved = profile.join("recall.rules");
    let sensitive = "# \"Mine\" \u{1f33f}\\\r\nclinic.example\n\tbank.example/account  \n";
    let recorder = start(profile, sensitive, "hidden.example\n");
    assert!(!recorder.is_null());
    // Only the key, index, module choice and lists. No staging file is left.
    let names: Vec<_> = files(profile).into_iter().map(|file| file.0).collect();
    assert!(names.iter().any(|name| name == "recall.rules"));
    assert!(
        names
            .iter()
            .all(|name| !name.to_str().unwrap().starts_with(".tmp"))
    );
    assert_eq!(try_review(profile), lists(sensitive, "hidden.example\n"));
    stop(recorder);
    assert_eq!(try_review(profile), lists(sensitive, "hidden.example\n"));
    let bytes = fs::read(&saved).unwrap();
    for word in ["clinic", "hidden", "sensitive", "version"] {
        assert!(!bytes.windows(word.len()).any(|w| w == word.as_bytes()));
    }

    // A rejected edit keeps the last approved lists, and "" stays empty.
    for (sensitive, excluded) in [("wrong host", ""), ("", "https://site.example:8080")] {
        assert!(start(profile, sensitive, excluded).is_null());
        assert_eq!(fs::read(&saved).unwrap(), bytes);
    }
    let recorder = start(profile, "", "");
    assert!(!recorder.is_null());
    stop(recorder);
    assert_eq!(try_review(profile), lists("", ""));

    // Turning Recall off hides the lists but keeps them.
    Modules::change(profile, Module::Recall, Action::Disable, false).unwrap();
    assert!(try_review(profile).is_none());
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    assert_eq!(try_review(profile), lists("", ""));
}

#[test]
fn review_lists_are_limited_to_128_kib_each() {
    let dir = enabled_profile();
    let profile = dir.path();
    // Control characters in a comment have the longest JSON form.
    let full = format!("#{}", "\u{1}".repeat(128 * 1024 - 1));
    let long = format!("{full}\u{1}");
    // Fewer characters than the limit, but more bytes.
    let wide = format!("#{}", "\u{e9}".repeat(64 * 1024));
    let before = files(profile);
    for list in [&long, &wide] {
        assert!(start(profile, list, "").is_null());
        assert!(start(profile, "", list).is_null());
    }
    assert_eq!(files(profile), before);
    let recorder = start(profile, &full, &full);
    assert!(!recorder.is_null());
    stop(recorder);
    assert_eq!(try_review(profile), lists(&full, &full));
}

#[test]
fn an_unreadable_review_is_never_replaced_and_leaves_search_working() {
    let dir = enabled_profile();
    let profile = dir.path();
    let saved = profile.join("recall.rules");
    let refused = || {
        let before = files(profile);
        assert!(try_review(profile).is_none());
        assert!(start(profile, "", "").is_null());
        assert_eq!(files(profile), before);
    };
    // Nothing is created next to a review that cannot be read.
    fs::write(&saved, [42; 64]).unwrap();
    refused();
    assert!(!profile.join("recall.key").exists() && !profile.join("recall.db").exists());
    fs::remove_file(&saved).unwrap();

    let recorder = start(profile, DEFAULT_SENSITIVE, "skip.example");
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    stop(recorder);
    let good = fs::read(&saved).unwrap();
    let mut flipped = good.clone();
    *flipped.last_mut().unwrap() ^= 1;
    // Protected by this account, but not a review.
    let key = fs::read(profile.join("recall.key")).unwrap();
    let short = good[..good.len() - 1].to_vec();
    for broken in [vec![], flipped, short, key, vec![7; 2 * 1024 * 1024 + 1]] {
        fs::write(&saved, &broken).unwrap();
        refused();
        assert_eq!(find(profile, "saffron").len(), 1);
    }
    fs::write(&saved, &good).unwrap();
    assert_eq!(
        try_review(profile),
        lists(DEFAULT_SENSITIVE, "skip.example")
    );

    // Search needs no review at all.
    fs::remove_file(&saved).unwrap();
    assert_eq!(find(profile, "saffron").len(), 1);
    assert!(!saved.exists());
}

#[test]
fn a_failed_save_returns_no_recorder_and_keeps_the_old_lists() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = enabled_profile();
    let profile = dir.path();
    stop(start(profile, "", "old.example"));
    // Another reader that does not share deletion blocks the replacement.
    let lock = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(profile.join("recall.rules"))
        .unwrap();
    let count = files(profile).len();
    assert!(start(profile, "", "new.example").is_null());
    assert_eq!(try_review(profile), lists("", "old.example"));
    assert_eq!(files(profile).len(), count);
    drop(lock);
    let recorder = start(profile, "", "new.example");
    assert!(!recorder.is_null());
    stop(recorder);
    assert_eq!(try_review(profile), lists("", "new.example"));
}

#[test]
fn extractors_differ_only_in_the_final_argument() {
    let source = include_str!("../../windows/recall/extract.js");
    // SAFETY: Each fresh string is released by take.
    let (page, password) = unsafe {
        (
            take(wayfinch_recall_extractor(0)),
            take(wayfinch_recall_extractor(1)),
        )
    };
    assert_eq!(page, source);
    let body = page.trim_end().strip_suffix("})(false)").unwrap();
    assert_eq!(password.trim_end().strip_suffix("})(true)").unwrap(), body);
    for other in [2, u8::MAX] {
        assert!(wayfinch_recall_extractor(other).is_null());
    }
}

fn forget(profile: &Path, address: &str) -> i32 {
    let (profile, address) = (c(profile.to_str().unwrap()), c(address));
    // SAFETY: Both strings outlive the call.
    unsafe { wayfinch_recall_forget(profile.as_ptr(), address.as_ptr()) }
}

#[test]
fn forgetting_removes_one_page_with_its_fragments_or_everything() {
    let dir = enabled_profile();
    let profile = dir.path();
    let other = "https://garden.example/notes?page=2";
    let fragment = format!("{URL}#seeds");
    let recorder = start(profile, DEFAULT_SENSITIVE, "skip.example");
    for url in [URL, &fragment, other] {
        let page = report(json!({"url": url, "reported_url": url}));
        assert_eq!(capture(recorder, &page.to_string()), 1);
    }
    stop(recorder);
    let kept = ["recall.key", "recall.rules"].map(|name| profile.join(name));
    let before = kept.each_ref().map(|path| fs::read(path).unwrap());

    assert_eq!(forget(profile, "https://garden.example/"), 0);
    assert_eq!(find(profile, "saffron").len(), 3);
    // An open reader sees the deletion.
    let reader = open(profile);
    assert_eq!(forget(profile, &format!("{URL}#elsewhere")), 0);
    let hits = search(reader, "saffron");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0]["url"], other);
    assert_eq!(forget(profile, ""), 0);
    assert!(search(reader, "").is_empty() && search(reader, "saffron").is_empty());
    // SAFETY: The reader is live and closed once.
    unsafe { wayfinch_recall_close(reader) };
    assert_eq!(forget(profile, ""), 0);
    assert_eq!(kept.each_ref().map(|path| fs::read(path).unwrap()), before);
    assert!(profile.join("recall.db").exists());

    // The same encrypted index accepts new pages after a separate start.
    let recorder = start(profile, DEFAULT_SENSITIVE, "");
    assert!(!recorder.is_null());
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    stop(recorder);
    assert_eq!(find(profile, "saffron").len(), 1);
    assert_eq!(fs::read(&kept[0]).unwrap(), before[0]);
}

#[test]
fn forgetting_refuses_invalid_input_and_needs_an_enabled_profile() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let check = |address: &str, expected| {
        let before = files(profile);
        assert_eq!(forget(profile, address), expected, "{address:?}");
        assert_eq!(files(profile), before);
    };
    let invalid = [
        " ",
        "garden.example/notes",
        "/notes",
        "about:blank",
        "file:///C:/notes",
        "https://",
        "https://person@garden.example/",
        " https://garden.example/notes",
    ];
    check(URL, -1);
    check("", -1);
    Modules::change(profile, Module::Recall, Action::Install, true).unwrap();
    check(URL, -1);
    check("", -1);
    Modules::change(profile, Module::Recall, Action::Enable, true).unwrap();
    // Nothing recorded yet. Success creates no key or index.
    check(URL, 0);
    check("", 0);
    invalid.iter().for_each(|address| check(address, -1));

    let recorder = start(profile, "", "");
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    stop(recorder);
    invalid.iter().for_each(|address| check(address, -1));
    let (name, bad) = (c(profile.to_str().unwrap()), [0xffu8, 0]);
    let (p, bad) = (name.as_ptr(), bad.as_ptr().cast());
    // SAFETY: Every input is null or a live terminated string.
    unsafe {
        assert_eq!(wayfinch_recall_forget(ptr::null(), c"".as_ptr()), -1);
        assert_eq!(wayfinch_recall_forget(c"".as_ptr(), c"".as_ptr()), -1);
        assert_eq!(wayfinch_recall_forget(bad, c"".as_ptr()), -1);
        assert_eq!(wayfinch_recall_forget(p, ptr::null()), -1);
        assert_eq!(wayfinch_recall_forget(p, bad), -1);
    }
    for action in [Action::Disable, Action::Remove] {
        Modules::change(profile, Module::Recall, action, false).unwrap();
        check(URL, -1);
        check("", -1);
    }
    for action in [Action::Install, Action::Enable] {
        Modules::change(profile, Module::Recall, action, true).unwrap();
    }
    assert_eq!(find(profile, "saffron").len(), 1);
}

#[test]
fn forgetting_never_replaces_an_unreadable_key_or_index() {
    let dir = enabled_profile();
    let profile = dir.path();
    let (key, db) = (profile.join("recall.key"), profile.join("recall.db"));
    let recorder = start(profile, "", "");
    assert_eq!(capture(recorder, &report(json!({})).to_string()), 1);
    stop(recorder);
    let (good_key, good_db) = (fs::read(&key).unwrap(), fs::read(&db).unwrap());
    let refused = || {
        let before = files(profile);
        for address in ["", URL] {
            assert_eq!(forget(profile, address), -1);
        }
        assert_eq!(files(profile), before);
    };
    for broken in [vec![], vec![42; 64]] {
        fs::write(&key, &broken).unwrap();
        refused();
        fs::write(&key, &good_key).unwrap();
    }
    for broken in [vec![], vec![42; 8192]] {
        fs::write(&db, &broken).unwrap();
        refused();
    }
    // Damage past the first page may only show up during the deletion, which
    // then rolls back. SQLite can leave empty journal files next to the index.
    let mut failures = 0;
    for page in 1..good_db.len() / 4096 {
        let mut damaged = good_db.clone();
        damaged[page * 4096..][..4096].fill(42);
        for address in ["", URL] {
            fs::write(&db, &damaged).unwrap();
            if forget(profile, address) == -1 {
                failures += 1;
                assert!(fs::read(&db).unwrap() == damaged, "page {page}");
            }
            assert!(fs::read(&key).unwrap() == good_key);
            for suffix in ["wal", "shm"] {
                let _ = fs::remove_file(profile.join(format!("recall.db-{suffix}")));
            }
        }
    }
    assert!(failures > 0);
    fs::write(&db, &good_db).unwrap();
    fs::remove_file(&key).unwrap();
    refused();
    // A valid key for some other index.
    WindowsKeySlot::new(profile).install_new(&[7; 32]).unwrap();
    refused();
    fs::write(&key, &good_key).unwrap();

    // Deleting does not depend on the saved review, and leaves it alone.
    let rules = profile.join("recall.rules");
    fs::write(&rules, [42; 64]).unwrap();
    assert_eq!(find(profile, "saffron").len(), 1);
    assert_eq!(forget(profile, URL), 0);
    assert!(find(profile, "").is_empty());
    assert_eq!(fs::read(&rules).unwrap(), [42; 64]);
}
