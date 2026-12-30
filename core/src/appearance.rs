// SPDX-License-Identifier: MPL-2.0
//! Profile-local appearance. The host supplies the OS appearance at render time.

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Write},
    path::Path,
    sync::LazyLock,
};

/// A stable identity, independent of the order or names of the source folders.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum Palette {
    #[default]
    Saffron,
    Harbor,
    Bluejay,
    Fern,
    Bramble,
    Iris,
    Canyon,
    Graphite,
}

impl Palette {
    pub const ALL: [Self; 8] = [
        Self::Saffron,
        Self::Harbor,
        Self::Bluejay,
        Self::Fern,
        Self::Bramble,
        Self::Iris,
        Self::Canyon,
        Self::Graphite,
    ];

    /// Paths are relative to the shipped brand resource directory.
    pub fn folder(self) -> &'static str {
        match self {
            Self::Harbor => "01-Harbor",
            Self::Bluejay => "02-Bluejay",
            Self::Fern => "03-Fern",
            Self::Bramble => "04-Bramble",
            Self::Iris => "05-Iris",
            Self::Saffron => "06-Saffron",
            Self::Canyon => "07-Canyon",
            Self::Graphite => "08-Graphite",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    System,
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub struct Appearance {
    pub palette: Palette,
    pub mode: Mode,
}

#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Colors {
    #[serde(rename(deserialize = "Head"))]
    pub head: String,
    #[serde(rename(deserialize = "Wing"))]
    pub wing: String,
    #[serde(rename(deserialize = "Beak and tick"))]
    pub accent: String,
    #[serde(rename(deserialize = "Eye and stripe"))]
    pub detail: String,
    #[serde(rename(deserialize = "Lettering"))]
    pub lettering: String,
    #[serde(rename(deserialize = "Background"))]
    pub background: String,
}

#[derive(Deserialize)]
struct Variants {
    light: Colors,
    dark: Colors,
}

// This is a build-time resource. Tests check all keys, colors and corresponding artwork.
static CATALOG: LazyLock<HashMap<Palette, Variants>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../brand/Colors.json"))
        .expect("invalid bundled brand palette")
});

#[derive(Debug, Serialize)]
pub struct Theme {
    pub palette: Palette,
    pub dark: bool,
    pub colors: &'static Colors,
    pub mark: String,
    pub lockup: String,
}

impl Appearance {
    pub fn resolve(self, system_dark: bool) -> Theme {
        let dark = match self.mode {
            Mode::Dark => true,
            Mode::Light => false,
            Mode::System => system_dark,
        };
        let variants = &CATALOG[&self.palette];
        let folder = self.palette.folder();
        let suffix = if dark { "-dark" } else { "" };
        Theme {
            palette: self.palette,
            dark,
            colors: if dark {
                &variants.dark
            } else {
                &variants.light
            },
            mark: format!("{folder}/mark{suffix}.svg"),
            lockup: format!("{folder}/lockup{suffix}.svg"),
        }
    }

    /// The directory is supplied by the host, never a web page. First read has no side effects.
    pub fn load(profile: &Path) -> io::Result<Self> {
        let file = match File::open(profile.join("appearance.json")) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(e),
        };
        let mut raw = Vec::new();
        file.take(4097).read_to_end(&mut raw)?;
        if raw.len() > 4096 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "oversized appearance file",
            ));
        }
        let prefs: Preferences = serde_json::from_slice(&raw)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid appearance file"))?;
        if prefs.version != VERSION {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unknown appearance version",
            ));
        }
        Ok(prefs.appearance)
    }

    /// Replace only a known format. A failed write must leave the last choice intact.
    pub fn save(self, profile: &Path) -> io::Result<()> {
        Self::load(profile)?;
        std::fs::create_dir_all(profile)?;
        let mut tmp = tempfile::NamedTempFile::new_in(profile)?;
        serde_json::to_writer_pretty(
            &mut tmp,
            &Preferences {
                version: VERSION,
                appearance: self,
            },
        )?;
        tmp.write_all(b"\n")?;
        tmp.as_file().sync_all()?;
        tmp.persist(profile.join("appearance.json"))
            .map_err(|e| e.error)?;
        Ok(())
    }
}

const VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Preferences {
    version: u32,
    appearance: Appearance,
}
