// SPDX-License-Identifier: MPL-2.0
//! Windows account-bound storage for one profile's Recall key and reviewed lists.

use serde_json::{Value, json};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
    ptr::{null, null_mut},
};
use tempfile::NamedTempFile;
use wayfinch_core::recall::{Key, KeySlot};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CRYPT_INTEGER_BLOB, CRYPTPROTECT_UI_FORBIDDEN, CryptProtectData, CryptUnprotectData,
    },
};
use zeroize::{Zeroize, Zeroizing};

const MAX_BLOB: u64 = 16 * 1024;
const FILE: &str = "recall.key";

const REVIEW_FILE: &str = "recall.rules";
const REVIEW_VERSION: u64 = 1;
const MAX_LIST: usize = 128 * 1024;
/// JSON escaping can expand each byte of both lists to at most six.
const MAX_REVIEW: u64 = 2 * 1024 * 1024;

pub struct WindowsKeySlot<'a> {
    profile: &'a Path,
}

impl<'a> WindowsKeySlot<'a> {
    pub fn new(profile: &'a Path) -> Self {
        Self { profile }
    }
}

impl KeySlot for WindowsKeySlot<'_> {
    fn load(&self) -> io::Result<Option<Key>> {
        let Some(raw) = read_protected(&self.profile.join(FILE), MAX_BLOB)? else {
            return Ok(None);
        };
        let mut key = Key::default();
        if raw.len() != key.len() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        key.copy_from_slice(&raw);
        Ok(Some(key))
    }

    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        let mut input = Key::new(*key);
        stage_protected(self.profile, input.as_mut(), MAX_BLOB)?
            .persist_noclobber(self.profile.join(FILE))
            .map_err(|e| e.error)?;
        Ok(())
    }
}

/// The lists a person last approved. They prefill the next review and never
/// stand in for one.
pub(crate) struct Review {
    pub sensitive: String,
    pub excluded: String,
}

impl Review {
    /// None if nothing was reviewed yet. Damaged or unknown data is an error.
    pub fn load(profile: &Path) -> io::Result<Option<Self>> {
        let Some(raw) = read_protected(&profile.join(REVIEW_FILE), MAX_REVIEW)? else {
            return Ok(None);
        };
        Self::parse(&raw)
            .map(Some)
            .ok_or_else(|| io::ErrorKind::InvalidData.into())
    }

    fn parse(raw: &[u8]) -> Option<Self> {
        let Value::Object(mut data) = serde_json::from_slice(raw).ok()? else {
            return None;
        };
        if data.len() != 3 || data.get("version")?.as_u64()? != REVIEW_VERSION {
            return None;
        }
        let mut list = |name| match data.remove(name)? {
            Value::String(list) if list.len() <= MAX_LIST => Some(list),
            _ => None,
        };
        Some(Self {
            sensitive: list("sensitive")?,
            excluded: list("excluded")?,
        })
    }

    /// Protect and flush the lists to a temporary file, removed again unless
    /// the caller commits it. The caller checks the existing review first.
    pub fn stage(profile: &Path, sensitive: &str, excluded: &str) -> io::Result<StagedReview> {
        if sensitive.len() > MAX_LIST || excluded.len() > MAX_LIST {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        let data = json!({
            "version": REVIEW_VERSION, "sensitive": sensitive, "excluded": excluded,
        });
        let mut raw = Zeroizing::new(serde_json::to_vec(&data)?);
        stage_protected(profile, &mut raw, MAX_REVIEW).map(StagedReview)
    }
}

pub(crate) struct StagedReview(NamedTempFile);

impl StagedReview {
    pub fn commit(self, profile: &Path) -> io::Result<()> {
        self.0
            .persist(profile.join(REVIEW_FILE))
            .map_err(|e| e.error)?;
        Ok(())
    }
}

fn read_protected(path: &Path, max: u64) -> io::Result<Option<Zeroizing<Vec<u8>>>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut wrapped = Vec::new();
    file.take(max + 1).read_to_end(&mut wrapped)?;
    if wrapped.is_empty() || wrapped.len() as u64 > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    dpapi(&mut wrapped, false).map(Some)
}

fn stage_protected(profile: &Path, raw: &mut [u8], max: u64) -> io::Result<NamedTempFile> {
    let wrapped = dpapi(raw, true)?;
    if wrapped.len() as u64 > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut file = NamedTempFile::new_in(profile)?;
    file.write_all(&wrapped)?;
    file.as_file().sync_all()?;
    Ok(file)
}

fn dpapi(bytes: &mut [u8], protect: bool) -> io::Result<Zeroizing<Vec<u8>>> {
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes
            .len()
            .try_into()
            .map_err(|_| io::ErrorKind::InvalidInput)?,
        pbData: bytes.as_mut_ptr(),
    };
    let mut result = CRYPT_INTEGER_BLOB::default();
    // SAFETY: Both buffers are live for the synchronous call. No UI, machine
    // scope, custom entropy or description output is requested.
    let ok = unsafe {
        if protect {
            CryptProtectData(
                &input,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut result,
            )
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    if result.pbData.is_null() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    // SAFETY: On success DPAPI returns an exclusively owned LocalAlloc buffer
    // of cbData bytes. Wipe it before freeing, including on an invalid length.
    let data = unsafe { std::slice::from_raw_parts_mut(result.pbData, result.cbData as usize) };
    let owned = Zeroizing::new(data.to_vec());
    data.zeroize();
    // SAFETY: No references remain and the buffer is released exactly once.
    unsafe { LocalFree(result.pbData.cast()) };
    Ok(owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn save(profile: &Path, name: &str, raw: &[u8]) -> Vec<u8> {
        let path = profile.join(name);
        stage_protected(profile, &mut raw.to_vec(), MAX_REVIEW)
            .unwrap()
            .persist(&path)
            .unwrap();
        fs::read(path).unwrap()
    }

    #[test]
    fn a_protected_value_that_is_not_a_key_is_an_error_and_stays() {
        let dir = tempfile::tempdir().unwrap();
        for len in [1, 31, 33, 64] {
            let saved = save(dir.path(), FILE, &vec![7; len]);
            let mut slot = WindowsKeySlot::new(dir.path());
            let error = slot.load().unwrap_err();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert!(slot.install_new(&[8; 32]).is_err());
            assert_eq!(fs::read(dir.path().join(FILE)).unwrap(), saved);
        }
    }

    #[test]
    fn a_review_from_another_version_is_an_error_and_stays() {
        let dir = tempfile::tempdir().unwrap();
        let current = json!({"version": 1, "sensitive": "a.example", "excluded": ""});
        save(dir.path(), REVIEW_FILE, current.to_string().as_bytes());
        assert!(Review::load(dir.path()).unwrap().is_some());
        for (name, value) in [
            ("version", json!(0)),
            ("version", json!(2)),
            ("version", json!("1")),
            ("excluded", json!(null)),
            ("added", json!("a later field")),
        ] {
            let mut other = current.clone();
            other[name] = value;
            let saved = save(dir.path(), REVIEW_FILE, other.to_string().as_bytes());
            let error = Review::load(dir.path()).err().unwrap();
            assert_eq!(error.kind(), io::ErrorKind::InvalidData, "{other}");
            assert_eq!(fs::read(dir.path().join(REVIEW_FILE)).unwrap(), saved);
        }
    }
}
