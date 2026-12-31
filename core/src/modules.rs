// SPDX-License-Identifier: MPL-2.0
//! First-party feature choices for a single profile. The native host owns
//! package verification and live services. No path or grant comes from here.

use crate::preferences;
use serde::{Deserialize, Serialize};
use std::{io, path::Path};

const FILE: &str = "modules.json";
const VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Module {
    Blocking,
    Recall,
    Vault,
    Scripts,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Action {
    Install,
    Enable,
    Disable,
    Remove,
}

/// Saved intent only. An enabled module must still start successfully and
/// pass its own permission checks (including Recall's exclusion review).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum State {
    Absent,
    Disabled,
    Enabled,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: Module,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Modules {
    version: u32,
    installed: Vec<Entry>,
}

impl Module {
    pub const ALL: [Self; 4] = [Self::Blocking, Self::Recall, Self::Vault, Self::Scripts];

    pub fn from_id(id: &str) -> Option<Self> {
        Self::deserialize(serde::de::value::StrDeserializer::<serde::de::value::Error>::new(id))
            .ok()
    }

    /// A separately packaged implementation can also be supplied by the host.
    pub const fn compiled(self) -> bool {
        match self {
            Self::Blocking => cfg!(feature = "blocking"),
            Self::Recall => cfg!(feature = "recall"),
            Self::Vault => cfg!(feature = "vault"),
            Self::Scripts => cfg!(feature = "scripts"),
        }
    }
}

impl Modules {
    /// Reading a new profile does not create directories or start features.
    pub fn load(profile: &Path) -> io::Result<Self> {
        let Some(settings) = preferences::read::<Self>(&profile.join(FILE))? else {
            return Ok(Self {
                version: VERSION,
                installed: Vec::new(),
            });
        };
        if settings.version != VERSION || settings.installed.len() > Module::ALL.len() {
            return Err(preferences::invalid());
        }
        for (i, entry) in settings.installed.iter().enumerate() {
            if settings.installed[..i]
                .iter()
                .any(|other| other.id == entry.id)
            {
                return Err(preferences::invalid());
            }
        }
        Ok(settings)
    }

    pub fn state(&self, id: Module) -> State {
        match self.installed.iter().find(|entry| entry.id == id) {
            None => State::Absent,
            Some(entry) if entry.enabled => State::Enabled,
            Some(_) => State::Disabled,
        }
    }

    /// Serialize on the profile worker. Supply availability from the trusted
    /// host, never a page. Allow deactivation even after losing a package.
    /// Removing a registration leaves the user's feature data untouched.
    pub fn change(
        profile: &Path,
        id: Module,
        action: Action,
        available: bool,
    ) -> io::Result<State> {
        let mut settings = Self::load(profile)?;
        if matches!(action, Action::Install | Action::Enable) && !available {
            return Err(io::Error::new(
                io::ErrorKind::NotFound,
                "module unavailable",
            ));
        }
        let entry = settings.installed.iter_mut().find(|entry| entry.id == id);
        match (entry, action) {
            (None, Action::Install) => settings.installed.push(Entry { id, enabled: false }),
            (Some(entry), Action::Enable) if !entry.enabled => entry.enabled = true,
            (Some(entry), Action::Disable) if entry.enabled => entry.enabled = false,
            (Some(_), Action::Remove) => settings.installed.retain(|entry| entry.id != id),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid module transition",
                ));
            }
        }
        preferences::replace(profile, FILE, &settings)?;
        Ok(settings.state(id))
    }
}
