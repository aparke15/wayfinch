// SPDX-License-Identifier: MPL-2.0
//! Recall runs on a browser-owned worker. A reader can never turn on capture.
//! Hosts keep a separate key slot and database per profile.

mod database;
mod history;
mod index;
mod record;
mod report;
mod retention;
mod rules;
mod search;

pub use database::{Key, KeySlot};
pub use history::{ClosedTab, Visit};
pub use record::{Capture, DEFAULT_TEXT_BUDGET, MAX_TEXT_BYTES, Outcome, Page, Recorder};
pub use report::Report;
pub use rules::{Consent, DEFAULT_SENSITIVE, Rules, Skip};
use rusqlite::Connection;
pub use search::Hit;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("the Recall file is missing")]
    Missing,
    #[error("the Recall file exists but its key is missing")]
    MissingKey,
    #[error("could not verify the protected key")]
    UnverifiedKey,
    #[error("could not generate a profile key")]
    Random,
    #[error("encryption is unavailable")]
    Encryption,
    #[error("wrong key or unreadable database")]
    Unreadable,
    #[error("unsupported Recall schema")]
    Schema,
    #[error("profile storage error")]
    Io(#[from] std::io::Error),
    #[error("database operation failed")]
    Sql(#[from] rusqlite::Error),
    #[error("invalid capture rule")]
    Rule,
    #[error("invalid or inconsistent visit")]
    Visit,
}

pub type Result<T> = std::result::Result<T, Error>;

/// Search and retrieval only. Keep handles on one worker and drop them at shutdown.
pub struct Store {
    db: Connection,
    stem_ready: bool,
    long_filter: bool,
}
