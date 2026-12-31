// SPDX-License-Identifier: MPL-2.0
use super::{Error, Result, Store};
use crate::web::{host, matches_host, web_url};
use rusqlite::{Connection, OpenFlags, ffi, functions::FunctionFlags};
use std::{
    ffi::{c_int, c_void},
    io,
    path::Path,
};
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;

/// Implement with the platform's account-bound keystore. The slot is dedicated to
/// one profile's Recall file. Never return an empty slot on a transient failure.
pub trait KeySlot {
    /// Read and unwrap the persisted value, bypassing any in-memory cache.
    fn load(&self) -> io::Result<Option<Key>>;
    /// Durably wrap and save. Must refuse to replace an existing key.
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()>;
}

unsafe extern "C" {
    fn sqlite3_key(db: *mut ffi::sqlite3, key: *const c_void, len: c_int) -> c_int;
}

fn connect(path: &Path, key: &[u8; 32], access: OpenFlags) -> Result<Connection> {
    // In particular, no CREATE or URI parsing. The caller owns a real file.
    let db = Connection::open_with_flags(
        path,
        access | OpenFlags::SQLITE_OPEN_NO_MUTEX | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let cipher: String = db
        .query_row("PRAGMA cipher='sqlcipher'", [], |r| r.get(0))
        .map_err(|_| Error::Encryption)?;
    if !cipher.eq_ignore_ascii_case("sqlcipher") {
        return Err(Error::Encryption);
    }
    // The v2 file format uses SQLCipher's x'<64 hex characters>' key format.
    // Pass it directly to the codec so a failed statement cannot log the key.
    const HEX: &[u8] = b"0123456789abcdef";
    let mut encoded = Zeroizing::new([b'\''; 67]);
    encoded[0] = b'x';
    for (i, &byte) in key.iter().enumerate() {
        encoded[2 + 2 * i] = HEX[usize::from(byte >> 4)];
        encoded[3 + 2 * i] = HEX[usize::from(byte & 15)];
    }
    // SAFETY: db uniquely owns the live connection. SQLite3MC reads exactly
    // these bytes synchronously. The buffer outlives the call and is then wiped.
    let rc = unsafe { sqlite3_key(db.handle(), encoded.as_ptr().cast(), encoded.len() as c_int) };
    drop(encoded);
    if rc != ffi::SQLITE_OK {
        return Err(Error::Encryption);
    }
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")?;
    Ok(db)
}

fn create(path: &Path, key: &Key) -> Result<()> {
    // Publish only a complete encrypted file. Use a rollback journal here so
    // nothing required to read it is left behind under the temporary name. The
    // folder also takes away any journal that a full disk strands.
    let dir = tempfile::tempdir_in(path.parent().unwrap_or(Path::new(".")))?;
    let temp = tempfile::NamedTempFile::new_in(&dir)?;
    {
        let db = connect(temp.path(), key, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;")?;
        db.execute_batch(include_str!("schema.sql"))?;
        db.execute_batch("COMMIT")?;
        db.close().map_err(|(_, err)| err)?;
    }
    // Prove the persisted key opens the new file before making it visible.
    drop(Store::open_reader(temp.path(), key)?);
    // Switch to the write-ahead log before publishing. Switching the visible file
    // uses a rollback journal, and a crash then would block read-only opens.
    let db = connect(temp.path(), key, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.execute_batch("PRAGMA journal_mode=WAL")?;
    db.close().map_err(|(_, err)| err)?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(())
}

/// Keep a passing storage problem apart from data this key cannot read, so that
/// nobody is told to give up on an index that only a busy disk kept closed.
fn unreadable(error: rusqlite::Error) -> Error {
    use ffi::ErrorCode::*;
    match error.sqlite_error_code() {
        Some(
            DatabaseBusy | DatabaseLocked | SystemIoFailure | CannotOpen | DiskFull | OutOfMemory
            | PermissionDenied | ReadOnly,
        ) => Error::Sql(error),
        _ => Error::Unreadable,
    }
}

impl Store {
    /// Whether anything recorded is here. A journal that outlived its index still
    /// holds pages, and SQLite would merge it into a new file of the same name.
    pub fn exists(path: &Path) -> io::Result<bool> {
        if path.try_exists()? {
            return Ok(true);
        }
        for suffix in ["-wal", "-journal"] {
            let mut name = path.as_os_str().to_owned();
            name.push(suffix);
            match Path::new(&name).metadata() {
                Ok(data) if data.len() > 0 => return Ok(true),
                Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
        }
        Ok(false)
    }

    /// Open an existing encrypted v2 database without creating or upgrading it.
    pub fn open_reader(path: &Path, key: &[u8; 32]) -> Result<Self> {
        Self::existing(path, key, false)
    }

    pub(super) fn existing(path: &Path, key: &[u8; 32], writable: bool) -> Result<Self> {
        if !path.try_exists()? {
            return Err(if Self::exists(path)? {
                Error::Unreadable
            } else {
                Error::Missing
            });
        }
        if path.metadata()?.len() == 0 {
            return Err(Error::Unreadable);
        }
        let mode = if writable {
            OpenFlags::SQLITE_OPEN_READ_WRITE
        } else {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        };
        let db = connect(path, key, mode)?;
        let v: i64 = db
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(unreadable)?;
        if v != 2 {
            return Err(Error::Schema);
        }
        db.prepare(
            "SELECT p.id, t.body, v.trail_id, w.word, c.closed_at
            FROM pages p, page_text t, visits v, words w, closed_tabs c LIMIT 0",
        )
        .map_err(|e| match e {
            // The file is readable, but a table or column is not there.
            rusqlite::Error::SqlInputError { .. } => Error::Schema,
            _ => unreadable(e),
        })?;
        db.execute_batch("PRAGMA cache_size=-65536; PRAGMA foreign_keys=ON;")?;
        if writable {
            db.execute_batch(
                "PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;",
            )?;
        }
        db.create_scalar_function(
            "wayfinch_has_host",
            2,
            FunctionFlags::SQLITE_UTF8
                | FunctionFlags::SQLITE_DETERMINISTIC
                | FunctionFlags::SQLITE_DIRECTONLY,
            |ctx| {
                let scope = ctx.get::<String>(1)?;
                Ok(web_url(&ctx.get::<String>(0)?).is_some_and(|u| matches_host(host(&u), &scope)))
            },
        )?;
        Ok(Self {
            db,
            stem_ready: false,
            long_filter: false,
        })
    }

    pub(super) fn writer(path: &Path, slot: &mut dyn KeySlot) -> Result<Self> {
        let exists = Self::exists(path)?;
        let key = match slot.load()? {
            Some(key) => key,
            None if exists => return Err(Error::MissingKey),
            None => {
                let mut fresh = Key::default();
                getrandom::fill(fresh.as_mut()).map_err(|_| Error::Random)?;
                slot.install_new(&fresh)?;
                let saved = slot.load()?.ok_or(Error::UnverifiedKey)?;
                if fresh != saved {
                    return Err(Error::UnverifiedKey);
                }
                saved
            }
        };
        // A crash after key installation but before the file was created
        // leaves an intact reserved slot. Reuse it on explicit opt-in.
        if exists {
            // Prove the key and schema read-only. Closing a writable handle merges
            // the journal, even into a file this version cannot use.
            drop(Self::open_reader(path, &key)?);
        } else {
            create(path, &key)?;
        }
        Self::existing(path, &key, true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_rewrite_an_unknown_encrypted_schema() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("future.db");
        let mut key = Key::default();
        getrandom::fill(key.as_mut()).unwrap();
        let db = Connection::open(&path).unwrap();
        drop(db);
        let db = connect(&path, &key, OpenFlags::SQLITE_OPEN_READ_WRITE).unwrap();
        db.execute_batch("PRAGMA user_version=3; CREATE TABLE future (title TEXT);")
            .unwrap();
        drop(db);
        let before = std::fs::read(&path).unwrap();
        for writable in [false, true] {
            assert!(matches!(
                Store::existing(&path, &key, writable),
                Err(Error::Schema)
            ));
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
    }
}
