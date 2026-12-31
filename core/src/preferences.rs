// SPDX-License-Identifier: MPL-2.0
//! Small, versioned preferences. The host serializes writes for each profile.

use serde::{Serialize, de::DeserializeOwned};
use std::{
    fs::File,
    io::{self, Read, Write},
    path::Path,
};

const MAX_BYTES: u64 = 4096;

pub(crate) fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid or unsupported preferences",
    )
}

pub(crate) fn read<T: DeserializeOwned>(path: &Path) -> io::Result<Option<T>> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut raw = Vec::new();
    file.take(MAX_BYTES + 1).read_to_end(&mut raw)?;
    if raw.len() as u64 > MAX_BYTES {
        return Err(invalid());
    }
    serde_json::from_slice(&raw)
        .map(Some)
        .map_err(|_| invalid())
}

/// Callers validate the existing file before replacing it.
pub(crate) fn replace(profile: &Path, name: &str, data: &impl Serialize) -> io::Result<()> {
    std::fs::create_dir_all(profile)?;
    let mut tmp = tempfile::NamedTempFile::new_in(profile)?;
    serde_json::to_writer_pretty(&mut tmp, data)?;
    tmp.write_all(b"\n")?;
    if tmp.as_file().metadata()?.len() > MAX_BYTES {
        return Err(invalid());
    }
    tmp.as_file().sync_all()?;
    tmp.persist(profile.join(name)).map_err(|e| e.error)?;
    Ok(())
}
