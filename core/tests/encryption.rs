// SPDX-License-Identifier: MPL-2.0
use std::fs;
use wayfinch_core::recall::{Error, Store};

#[test]
fn opening_a_missing_database_never_creates_one() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    assert!(matches!(
        Store::open_reader(&path, &[1; 32]),
        Err(Error::Missing)
    ));
    assert!(!path.exists());
}

#[test]
fn empty_and_unencrypted_files_are_not_adopted() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    fs::write(&path, []).unwrap();
    assert!(matches!(
        Store::open_reader(&path, &[1; 32]),
        Err(Error::Unreadable)
    ));
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch("PRAGMA user_version=2; CREATE TABLE notes (item TEXT);")
        .unwrap();
    let before = fs::read(&path).unwrap();
    assert!(matches!(
        Store::open_reader(&path, &[1; 32]),
        Err(Error::Unreadable)
    ));
    assert_eq!(fs::read(&path).unwrap(), before);
}
