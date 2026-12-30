// SPDX-License-Identifier: MPL-2.0
//! Facts the host obtains from the browser process. No page IPC type is
//! deserializable into these structures. A missing sender must end dispatch.
use crate::web::web_url;

/// Only a canonical, serialized HTTP(S) tuple origin. Opaque or unknown origins
/// are represented by None, which can never authorize access, even to None.
#[derive(Clone, Debug, Eq, PartialEq, Hash)]
pub struct Origin(String);

impl Origin {
    /// Pass the committed security origin supplied by the engine. Never derive
    /// this value from a page address, referrer or a field in a page message.
    pub fn from_serialized(value: &str) -> Option<Self> {
        let url = web_url(value)?;
        let canonical = url.origin().ascii_serialization();
        (canonical == value).then_some(Self(canonical))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_https(&self) -> bool {
        self.0.starts_with("https://")
    }
}

/// Tokens are assigned by the host and must not be recycled while a capability
/// can still exist. A reload creates a fresh top-level document token.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Navigation {
    pub profile: u64,
    pub tab: u64,
    pub top_document: u64,
    pub top_origin: Option<Origin>,
    pub private: bool,
}

/// Snapshot for a specific committed frame, including its top-level navigation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Frame {
    pub navigation: Navigation,
    pub process: u64,
    pub frame: u64,
    pub document: u64,
    pub origin: Option<Origin>,
}

impl Frame {
    pub fn same_origin_as_top(&self) -> bool {
        matches!((&self.origin,&self.navigation.top_origin),(Some(frame),Some(top)) if frame==top)
    }
}
