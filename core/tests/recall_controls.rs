// SPDX-License-Identifier: MPL-2.0
//! What the Recall controls promise in docs/recall-controls.md, checked with
//! synthetic pages. Uninstall and the native host are outside these tests.
#![cfg(feature = "recall")]
use std::{fs, io, path::Path};
use wayfinch_core::{
    modules::{Action, Module, Modules, State},
    recall::{
        Capture, Consent, DEFAULT_SENSITIVE, Key, KeySlot, Outcome, Page, Recorder, Rules, Store,
    },
};

const DAY: i64 = 86_400_000;
const NOW: i64 = 1_767_225_600_000; // 2026-01-01T00:00:00Z
const EVERYTHING: &str = "after:1970-01-01";

/// Keeps the key in a file, as a host does, so file checks cover it.
struct Slot<'a>(&'a Path);

impl KeySlot for Slot<'_> {
    fn load(&self) -> io::Result<Option<Key>> {
        match fs::read(self.0.join("test.key")) {
            Ok(raw) => Ok(Some(Key::new(raw.try_into().unwrap()))),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e),
        }
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        assert!(self.load()?.is_none());
        fs::write(self.0.join("test.key"), key)
    }
}

fn start(profile: &Path, excluded: &str) -> Recorder {
    let rules = Rules::new(DEFAULT_SENSITIVE, excluded).unwrap();
    let path = profile.join("recall.db");
    Recorder::start(&path, &mut Slot(profile), Consent::Reviewed(rules))
        .unwrap()
        .unwrap()
}

fn save(rec: &mut Recorder, visit: i64, url: &str, time_ms: i64) {
    let page = Page {
        document: 1,
        url,
        private: false,
        password_field: false,
        locked: false,
        idle_ms: 0,
    };
    let sample = Capture {
        document: 1,
        reported_url: url,
        visit,
        from_visit: None,
        tab: "tab",
        time_ms,
        foreground_ms: 5000,
        title: "Synthetic page",
        text: "A saffron crocus opened.",
        scroll_y: 0,
    };
    assert_eq!(rec.capture(page, sample).unwrap(), Outcome::Indexed);
}

fn urls(profile: &Path, query: &str) -> Vec<String> {
    let key = Slot(profile).load().unwrap().unwrap();
    let mut store = Store::open_reader(&profile.join("recall.db"), &key).unwrap();
    let hits = store.search(query, 500, NOW).unwrap();
    hits.into_iter().map(|hit| hit.url).collect()
}

fn files(profile: &Path) -> Vec<(String, Vec<u8>)> {
    let mut files: Vec<_> = fs::read_dir(profile)
        .unwrap()
        .map(|entry| entry.unwrap())
        .map(|entry| {
            let name = entry.file_name().into_string().unwrap();
            (name, fs::read(entry.path()).unwrap())
        })
        .filter(|(name, _)| name != "modules.json")
        .collect();
    files.sort();
    files
}

const A: &str = "https://garden.example/crocus";
const B: &str = "https://notes.example/bread";

#[test]
fn turning_off_removing_and_adding_back_change_no_recall_file() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let change = |action| Modules::change(profile, Module::Recall, action, true).unwrap();
    change(Action::Install);
    assert_eq!(change(Action::Enable), State::Enabled);
    // Neither step is consent. No key or index exists yet.
    assert!(files(profile).is_empty());

    // Approving a session creates both, even if no page is ever saved.
    drop(start(profile, ""));
    let names: Vec<_> = files(profile).into_iter().map(|file| file.0).collect();
    assert_eq!(names, ["recall.db", "test.key"]);

    let mut rec = start(profile, "");
    save(&mut rec, 1, A, NOW);
    drop(rec);
    let before = files(profile);
    for action in [
        Action::Disable,
        Action::Remove,
        Action::Install,
        Action::Enable,
    ] {
        change(action);
        assert_eq!(files(profile), before, "{action:?}");
    }
    assert_eq!(urls(profile, "saffron"), [A]);
}

#[test]
fn clearing_keeps_the_key_and_the_index_file() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let mut rec = start(profile, "");
    save(&mut rec, 1, A, NOW);
    save(&mut rec, 2, B, NOW);
    drop(rec);
    let key = fs::read(profile.join("test.key")).unwrap();
    Store::forget(&profile.join("recall.db"), &Slot(profile), None).unwrap();
    let names: Vec<_> = files(profile).into_iter().map(|file| file.0).collect();
    assert_eq!(names, ["recall.db", "test.key"]);
    assert!(urls(profile, "saffron").is_empty());
    // Even a search can leave SQLite's -wal and -shm files here. Whatever
    // deletes all Recall data must cover every name with this prefix.
    for (name, _) in files(profile) {
        assert!(
            name.starts_with("recall.db") || name == "test.key",
            "{name}"
        );
    }
    assert_eq!(fs::read(profile.join("test.key")).unwrap(), key);
}

#[test]
fn starting_with_an_exclusion_deletes_for_good() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let mut rec = start(profile, "");
    save(&mut rec, 1, A, NOW);
    save(&mut rec, 2, B, NOW);
    drop(rec);
    drop(start(profile, "garden.example"));
    assert_eq!(urls(profile, EVERYTHING), [B]);
    // Taking the exclusion away again brings nothing back.
    drop(start(profile, ""));
    assert_eq!(urls(profile, EVERYTHING), [B]);
}

#[test]
fn a_date_only_query_lists_saved_pages_newest_first() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let mut rec = start(profile, "");
    save(&mut rec, 1, A, NOW);
    save(&mut rec, 2, B, NOW + 1);
    assert_eq!(rec.reader().search(EVERYTHING, 1, NOW).unwrap()[0].url, B);
    // The size limit takes a page's text. Its address stays listed until the
    // page is deleted.
    rec.set_text_budget(0).unwrap();
    drop(rec);
    assert!(urls(profile, "saffron").is_empty());
    assert_eq!(urls(profile, EVERYTHING), [B, A]);
    Store::forget(&profile.join("recall.db"), &Slot(profile), Some(B)).unwrap();
    assert_eq!(urls(profile, EVERYTHING), [A]);
}

/// The prototype's age limit, built from existing operations. It counts from
/// the last time a page was saved, so a revisit keeps the page.
#[test]
fn an_age_limit_follows_the_last_save() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let mut rec = start(profile, "");
    save(&mut rec, 1, A, NOW - 40 * DAY);
    save(&mut rec, 2, B, NOW - 40 * DAY);
    let page = Page {
        document: 1,
        url: B,
        private: false,
        password_field: false,
        locked: false,
        idle_ms: 0,
    };
    let again = Capture {
        document: 1,
        reported_url: B,
        visit: 3,
        from_visit: None,
        tab: "tab",
        time_ms: NOW,
        foreground_ms: 5000,
        title: "Synthetic page",
        text: "A saffron crocus opened.",
        scroll_y: 0,
    };
    // The text is the same, but the visit still counts.
    assert_eq!(rec.capture(page, again).unwrap(), Outcome::Unchanged);
    let old = rec.reader().search("before:2025-12-01", 500, NOW).unwrap();
    assert_eq!(old.len(), 1);
    for hit in old {
        rec.forget_page(&hit.url).unwrap();
    }
    drop(rec);
    assert_eq!(urls(profile, EVERYTHING), [B]);
}

/// A host can name the line to fix without a new parser: a list is valid
/// exactly when each of its lines is.
#[test]
fn a_bad_list_entry_can_be_found_line_by_line() {
    let list = "# note\n\ngarden.example\n*.deny.example\nbad..domain\nnotes.example/private";
    assert!(Rules::new("", list).is_err());
    let bad: Vec<_> = (1..)
        .zip(list.lines())
        .filter(|(_, line)| Rules::new("", line).is_err())
        .map(|(number, _)| number)
        .collect();
    assert_eq!(bad, [5]);
    assert!(Rules::new("", &list.replace("bad..domain", "")).is_ok());
}

/// The site choice covers every subdomain of the name shown, and no lookalike.
#[test]
fn deleting_a_site_uses_the_name_shown_with_the_result() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let mut rec = start(profile, "");
    let sub = "https://blog.garden.example/a";
    let other = "https://notgarden.example/a";
    for (visit, url) in (1..).zip([A, sub, other]) {
        save(&mut rec, visit, url, NOW + visit);
    }
    let hits = rec.reader().search("site:blog.garden.example", 20, NOW);
    let site = hits.unwrap()[0].site.clone();
    assert_eq!(site, "garden.example");
    assert_eq!(rec.forget_site(&site).unwrap(), 2);
    drop(rec);
    assert_eq!(urls(profile, EVERYTHING), [other]);
}
