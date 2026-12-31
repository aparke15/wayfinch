// SPDX-License-Identifier: MPL-2.0
//! What Recall keeps when its key, index, journal or format is not what it expects.
#![cfg(feature = "recall")]
use rusqlite::Connection;
use std::{
    ffi::OsString,
    fs, io,
    path::{Path, PathBuf},
};
use wayfinch_core::recall::{
    Capture, Consent, Error, Key, KeySlot, Outcome, Page, Recorder, Result, Rules, Store,
};

const NOW: i64 = 1_767_225_600_000;
const GOOD: [u8; 32] = [21; 32];

struct Slot(Option<[u8; 32]>);

impl KeySlot for Slot {
    fn load(&self) -> io::Result<Option<Key>> {
        Ok(self.0.map(Key::new))
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        assert!(self.0.is_none(), "an existing key must never be replaced");
        self.0 = Some(*key);
        Ok(())
    }
}

fn start(path: &Path, key: Option<[u8; 32]>) -> Result<Recorder> {
    let rules = Rules::new("", "").unwrap();
    Recorder::start(path, &mut Slot(key), Consent::Reviewed(rules)).map(Option::unwrap)
}

fn capture(recorder: &mut Recorder, n: i64, text: &str) -> Result<Outcome> {
    let url = format!("https://garden.example/{n}");
    let page = Page {
        document: 1,
        url: &url,
        private: false,
        password_field: false,
        locked: false,
        idle_ms: 0,
    };
    let sample = Capture {
        document: 1,
        reported_url: &url,
        visit: n,
        from_visit: None,
        tab: "tab",
        time_ms: NOW + n,
        foreground_ms: 5000,
        title: "Garden",
        text,
        scroll_y: 0,
    };
    recorder.capture(page, sample)
}

/// A keyed connection that skips Wayfinch's own checks.
fn raw(path: &Path) -> Connection {
    let db = Connection::open(path).unwrap();
    let hex: String = GOOD.iter().map(|b| format!("{b:02x}")).collect();
    db.execute_batch(&format!(
        "PRAGMA cipher='sqlcipher'; PRAGMA key=\"x'{hex}'\";"
    ))
    .unwrap();
    db
}

fn journal(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    name.into()
}

/// An index whose last capture exists only in the journal, as after a crash.
/// `edit` runs on the open database before the files are copied.
fn crashed(dir: &Path, edit: &str) -> PathBuf {
    let live = dir.join("live.db");
    let path = dir.join("recall.db");
    let mut recorder = start(&live, Some(GOOD)).unwrap();
    capture(&mut recorder, 1, "older crocus").unwrap();
    drop(recorder);
    let mut recorder = start(&live, Some(GOOD)).unwrap();
    capture(&mut recorder, 2, "newest saffron").unwrap();
    raw(&live).execute_batch(edit).unwrap();
    fs::copy(&live, &path).unwrap();
    fs::copy(journal(&live, "-wal"), journal(&path, "-wal")).unwrap();
    drop(recorder);
    for name in ["live.db", "live.db-wal", "live.db-shm"] {
        let _ = fs::remove_file(dir.join(name));
    }
    assert!(fs::metadata(journal(&path, "-wal")).unwrap().len() > 0);
    path
}

/// Shared memory is a rebuildable cache and an empty journal holds nothing.
fn files(dir: &Path) -> Vec<(OsString, Vec<u8>)> {
    let mut files: Vec<_> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap())
        .map(|entry| (entry.file_name(), fs::read(entry.path()).unwrap()))
        .filter(|(name, data)| !name.to_str().unwrap().ends_with("-shm") && !data.is_empty())
        .collect();
    files.sort();
    files
}

/// Search, recording, forgetting and clearing all fail and change nothing.
fn refused(path: &Path, key: Option<[u8; 32]>, expected: fn(&Error) -> bool) {
    let dir = path.parent().unwrap();
    let before = files(dir);
    let check = |action: &str, result: Result<()>| {
        let error = result.expect_err(action);
        assert!(expected(&error), "{action}: {error:?}");
        assert!(files(dir) == before, "{action} changed the files");
    };
    if let Some(key) = key {
        check("search", Store::open_reader(path, &key).map(drop));
    }
    check("record", start(path, key).map(drop));
    let page = Some("https://garden.example/1");
    check("forget", Store::forget(path, &Slot(key), page));
    check("clear", Store::forget(path, &Slot(key), None));
}

#[test]
fn a_wrong_or_missing_key_keeps_captures_that_only_the_journal_holds() {
    let dir = tempfile::tempdir().unwrap();
    let path = crashed(dir.path(), "");
    refused(&path, None, |e| matches!(e, Error::MissingKey));
    refused(&path, Some([22; 32]), |e| matches!(e, Error::Unreadable));
    // Restoring the right key recovers both captures.
    let mut recorder = start(&path, Some(GOOD)).unwrap();
    assert_eq!(
        recorder.reader().search("saffron", 9, NOW).unwrap().len(),
        1
    );
    assert_eq!(recorder.reader().search("crocus", 9, NOW).unwrap().len(), 1);
}

#[test]
fn a_journal_without_its_index_is_never_merged_into_a_new_one() {
    for suffix in ["-wal", "-journal"] {
        let dir = tempfile::tempdir().unwrap();
        let path = crashed(dir.path(), "");
        let index = dir.path().join("elsewhere");
        fs::rename(&path, &index).unwrap();
        let wal = journal(&path, "-wal");
        let left = journal(&path, suffix);
        if left != wal {
            fs::rename(&wal, &left).unwrap();
        }
        refused(&path, None, |e| matches!(e, Error::MissingKey));
        refused(&path, Some(GOOD), |e| matches!(e, Error::Unreadable));
        assert!(!path.exists());
        // Putting the index back next to its journal recovers everything.
        if left != wal {
            fs::rename(&left, &wal).unwrap();
        }
        fs::rename(&index, &path).unwrap();
        let mut store = Store::open_reader(&path, &GOOD).unwrap();
        assert_eq!(store.search("saffron", 9, NOW).unwrap().len(), 1);
    }
}

#[test]
fn an_empty_journal_does_not_block_a_new_index() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    fs::write(journal(&path, "-wal"), []).unwrap();
    assert!(matches!(
        Store::open_reader(&path, &GOOD),
        Err(Error::Missing)
    ));
    Store::forget(&path, &Slot(None), None).unwrap();
    assert!(!path.exists());
    let mut recorder = start(&path, Some(GOOD)).unwrap();
    capture(&mut recorder, 1, "crocus").unwrap();
}

#[test]
fn other_schema_versions_and_their_journals_stay_intact() {
    for version in [0, 1, 3, 99] {
        let dir = tempfile::tempdir().unwrap();
        let path = crashed(dir.path(), &format!("PRAGMA user_version={version}"));
        refused(&path, Some(GOOD), |e| matches!(e, Error::Schema));
    }
    // The right number with a different layout is not adopted either.
    let dir = tempfile::tempdir().unwrap();
    let path = crashed(dir.path(), "ALTER TABLE visits RENAME COLUMN trail_id TO t");
    refused(&path, Some(GOOD), |e| matches!(e, Error::Schema));
}

#[test]
fn damage_and_truncation_never_lead_to_a_replacement() {
    const PAGE: usize = 4096;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    let mut recorder = start(&path, Some(GOOD)).unwrap();
    for n in 1..=8 {
        capture(&mut recorder, n, &format!("crocus {n} ").repeat(400)).unwrap();
    }
    drop(recorder);
    let good = fs::read(&path).unwrap();
    let pages = good.len() / PAGE;
    assert!(pages > 20);
    let mut cases = Vec::new();
    for page in 0..pages {
        let mut damaged = good.clone();
        damaged[page * PAGE + PAGE / 2] ^= 1;
        cases.push((format!("one bit in page {page}"), damaged));
    }
    for len in [
        1,
        512,
        PAGE,
        PAGE * 2,
        good.len() / 2,
        good.len() - PAGE,
        good.len() - 1,
    ] {
        cases.push((format!("cut to {len}"), good[..len].to_vec()));
    }
    let mut failures = 0;
    for (case, damaged) in cases {
        for suffix in ["-wal", "-shm"] {
            let _ = fs::remove_file(journal(&path, suffix));
        }
        fs::write(&path, &damaged).unwrap();
        // Reading reports an error or finds what is still intact.
        if let Ok(mut store) = Store::open_reader(&path, &GOOD) {
            let _ = store.search("crocus", 20, NOW);
        }
        assert!(fs::read(&path).unwrap() == damaged, "{case}: search wrote");
        let started = start(&path, Some(GOOD));
        if started.is_err() {
            failures += 1;
            assert!(fs::read(&path).unwrap() == damaged, "{case}: start wrote");
        }
        drop(started);
        if Store::forget(&path, &Slot(Some(GOOD)), None).is_err() {
            failures += 1;
        }
        assert!(fs::metadata(&path).unwrap().len() > 0, "{case}");
    }
    assert!(failures > 10, "{failures}");
}

#[test]
fn a_damaged_journal_keeps_the_index_readable() {
    let dir = tempfile::tempdir().unwrap();
    let path = crashed(dir.path(), "");
    let wal = journal(&path, "-wal");
    let good = fs::read(&wal).unwrap();
    // A torn tail is normal after a crash. Earlier pages must still be found.
    for len in [16, 32, 4000, good.len() / 2, good.len() - 1] {
        fs::write(&wal, &good[..len]).unwrap();
        let mut store = Store::open_reader(&path, &GOOD).unwrap();
        assert_eq!(store.search("crocus", 9, NOW).unwrap().len(), 1, "{len}");
        assert!(store.search("saffron", 9, NOW).unwrap().is_empty(), "{len}");
    }
}

#[test]
fn retention_trims_the_oldest_text_and_stays_trimmed_after_a_restart() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    let mut recorder = start(&path, Some(GOOD)).unwrap();
    for n in 1..=4 {
        capture(&mut recorder, n, "crocus").unwrap();
    }
    recorder.set_text_budget(12).unwrap();
    assert_eq!(recorder.text_bytes(), 12);
    capture(&mut recorder, 5, "crocus").unwrap();
    assert_eq!(recorder.text_bytes(), 12);
    drop(recorder);
    let mut recorder = start(&path, Some(GOOD)).unwrap();
    assert_eq!(recorder.text_bytes(), 12);
    let body = |recorder: &mut Recorder, n| {
        recorder
            .reader()
            .body(&format!("https://garden.example/{n}"))
            .unwrap()
    };
    for n in 1..=5 {
        assert_eq!(body(&mut recorder, n).is_some(), n > 3, "{n}");
        assert_eq!(recorder.reader().trail(n).unwrap().len(), 1, "{n}");
    }
    recorder.set_text_budget(0).unwrap();
    assert_eq!(recorder.text_bytes(), 0);
    assert!(
        recorder
            .reader()
            .search("crocus", 9, NOW)
            .unwrap()
            .is_empty()
    );
}
