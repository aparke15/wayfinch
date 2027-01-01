// SPDX-License-Identifier: MPL-2.0
//! First-party feature choices for a single profile. The native host owns
//! package verification and live services. No path or grant comes from here.

use crate::preferences;
use serde::{Deserialize, Serialize};
use std::{io, path::Path};

const FILE: &str = "modules.json";
const PAUSES: &str = "module-pauses.json";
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

/// A host decision, never a choice or path supplied by a web page.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pause {
    Missing,
    Incompatible,
    Withdrawn,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Paused {
    id: Module,
    reason: Pause,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pauses {
    version: u32,
    paused: Vec<Paused>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: Module,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Registry {
    version: u32,
    installed: Vec<Entry>,
}

pub struct Modules {
    registry: Registry,
    pauses: Pauses,
}

fn validate(version: u32, ids: impl Iterator<Item = Module>) -> io::Result<()> {
    if version != VERSION {
        return Err(preferences::invalid());
    }
    let mut seen = Vec::new();
    for id in ids {
        if seen.contains(&id) {
            return Err(preferences::invalid());
        }
        seen.push(id);
    }
    Ok(())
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
        let registry = preferences::read(&profile.join(FILE))?.unwrap_or(Registry {
            version: VERSION,
            installed: Vec::new(),
        });
        let pauses = preferences::read(&profile.join(PAUSES))?.unwrap_or(Pauses {
            version: VERSION,
            paused: Vec::new(),
        });
        validate(
            registry.version,
            registry.installed.iter().map(|item| item.id),
        )?;
        validate(pauses.version, pauses.paused.iter().map(|item| item.id))?;
        Ok(Self { registry, pauses })
    }

    pub fn state(&self, id: Module) -> State {
        match self.registry.installed.iter().find(|entry| entry.id == id) {
            None => State::Absent,
            Some(entry) if entry.enabled && self.pause(id).is_none() => State::Enabled,
            Some(_) => State::Disabled,
        }
    }

    pub fn pause(&self, id: Module) -> Option<Pause> {
        self.registry
            .installed
            .iter()
            .find(|entry| entry.id == id)?;
        self.pauses
            .paused
            .iter()
            .find(|item| item.id == id)
            .map(|item| item.reason)
    }

    /// Run on the profile worker before starting a service. A pre-existing
    /// pause wins even when a crash left "enabled" set during a resume.
    /// Persist off first, so older readers and interrupted writes stay safe.
    pub fn reconcile(profile: &Path, id: Module, problem: Option<Pause>) -> io::Result<State> {
        let mut settings = Self::load(profile)?;
        let prior = settings.pause(id);
        let Some(entry) = settings
            .registry
            .installed
            .iter_mut()
            .find(|entry| entry.id == id)
        else {
            return Ok(State::Absent);
        };
        if entry.enabled && (prior.is_some() || problem.is_some()) {
            entry.enabled = false;
            preferences::replace(profile, FILE, &settings.registry)?;
            if let Some(reason) = problem.filter(|_| prior.is_none()) {
                settings.pauses.paused.push(Paused { id, reason });
                preferences::replace(profile, PAUSES, &settings.pauses)?;
            }
        }
        Ok(settings.state(id))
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
        let paused = settings.pause(id).is_some();
        let entry = settings
            .registry
            .installed
            .iter_mut()
            .find(|entry| entry.id == id);
        match (entry, action) {
            (None, Action::Install) => settings
                .registry
                .installed
                .push(Entry { id, enabled: false }),
            (Some(entry), Action::Enable) if !entry.enabled || paused => entry.enabled = true,
            (Some(entry), Action::Disable) if entry.enabled || paused => entry.enabled = false,
            (Some(_), Action::Remove) => settings.registry.installed.retain(|entry| entry.id != id),
            _ => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "invalid module transition",
                ));
            }
        }
        preferences::replace(profile, FILE, &settings.registry)?;
        // No pause file is created by a normal install or activation. Clear
        // any orphan for this ID after reinstalling a removed registration.
        if settings.pauses.paused.iter().any(|item| item.id == id) {
            settings.pauses.paused.retain(|item| item.id != id);
            if let Err(error) = preferences::replace(profile, PAUSES, &settings.pauses) {
                if action == Action::Enable {
                    // The pause still takes precedence. Try to leave the old
                    // registry off for readers that don't know about pauses.
                    for entry in &mut settings.registry.installed {
                        if entry.id == id {
                            entry.enabled = false;
                        }
                    }
                    preferences::replace(profile, FILE, &settings.registry)?;
                }
                return Err(error);
            }
        }
        Ok(settings.state(id))
    }
}
