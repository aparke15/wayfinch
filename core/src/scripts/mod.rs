// SPDX-License-Identifier: MPL-2.0
//! Script permissions for a browser-owned registry. The host parses metadata,
//! displays the entire review and keeps the resulting approval outside page reach.
mod network;
mod sites;
pub use network::{CheckedHop, ConnectList};
pub use sites::Sites;

use crate::{identity::Frame, web::web_url};
use sha2::{Digest, Sha256};
use std::net::IpAddr;
use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denied {
    InvalidRule,
    ChangedContent,
    Library,
    MainWorld,
    UnknownOrigin,
    OutsideSites,
    WrongCaller,
    NotGranted,
    PrivateNetwork,
    Destination,
    Resolution,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum World {
    Page,
    Isolated(u64),
}

/// Actual routing metadata from the browser, never IDs asserted in page IPC.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Caller {
    pub frame: Frame,
    pub committed_url: String,
    pub script: u64,
    pub world: World,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Storage {
    Profile,
    PrivateWindowOnly,
}

/// Every executable dependency must be included, in load order.
pub struct Library<'a> {
    pub url: &'a str,
    pub contents: &'a [u8],
}

#[derive(Debug, PartialEq, Eq)]
pub struct Fingerprint {
    pub bytes: usize,
    pub sha256: [u8; 32],
}

impl Fingerprint {
    fn of(data: &[u8]) -> Self {
        Self {
            bytes: data.len(),
            sha256: Sha256::digest(data).into(),
        }
    }
}

/// Keep this record immutable between the confirmation prompt and activation.
#[derive(Debug)]
pub struct Review {
    source: Fingerprint,
    sites: Sites,
    libraries: Vec<(Url, Fingerprint)>,
    storage: bool,
    connect: ConnectList,
}

impl Review {
    /// Use for each library URL, including every redirect target. Fetching
    /// still requires enforcing the network service's address restrictions.
    pub fn library_url(address: &str) -> Result<Url, Denied> {
        let url = web_url(address).ok_or(Denied::Library)?;
        if url.scheme() != "https" {
            return Err(Denied::Library);
        }
        Ok(url)
    }

    pub fn inspect(
        source: &[u8],
        libraries: &[Library<'_>],
        sites: Sites,
        storage: bool,
        connect: &[&str],
    ) -> Result<Self, Denied> {
        if source.len() > 4 * 1024 * 1024 || libraries.len() > 64 {
            return Err(Denied::InvalidRule);
        }
        let mut bytes = 0usize;
        let mut pins = Vec::new();
        for lib in libraries {
            bytes = bytes.saturating_add(lib.contents.len());
            if bytes > 16 * 1024 * 1024 {
                return Err(Denied::Library);
            }
            let url = Self::library_url(lib.url)?;
            let pin = Fingerprint::of(lib.contents);
            if let Some(fragment) = url.fragment() {
                let hex = fragment.strip_prefix("sha256=").ok_or(Denied::Library)?;
                if hex.len() != 64 || !hex.is_ascii() {
                    return Err(Denied::Library);
                }
                for (i, byte) in pin.sha256.iter().enumerate() {
                    let part = &hex[i * 2..i * 2 + 2];
                    if !part.bytes().all(|b| b.is_ascii_hexdigit())
                        || u8::from_str_radix(part, 16) != Ok(*byte)
                    {
                        return Err(Denied::ChangedContent);
                    }
                }
            }
            pins.push((url, pin));
        }
        Ok(Self {
            source: Fingerprint::of(source),
            sites,
            libraries: pins,
            storage,
            connect: ConnectList::new(connect)?,
        })
    }

    pub fn source(&self) -> &Fingerprint {
        &self.source
    }
    pub fn sites(&self) -> &Sites {
        &self.sites
    }
    pub fn libraries(&self) -> &[(Url, Fingerprint)] {
        &self.libraries
    }
    pub fn wants_storage(&self) -> bool {
        self.storage
    }
    pub fn connections(&self) -> &ConnectList {
        &self.connect
    }

    /// Call only after the user approves this exact review. Never automatically
    /// accept a dropped file, name collision, changed library or requested grant.
    pub fn approve(self, script: u64) -> Approval {
        Approval {
            script,
            review: self,
        }
    }
}

pub struct Approval {
    script: u64,
    review: Review,
}

impl Approval {
    /// Supply the exact bytes that will run. Reopening a path after this
    /// check would allow a different file to run. This issues no bridge.
    pub fn authorize_execution(
        &self,
        caller: &Caller,
        source: &[u8],
        libraries: &[Library<'_>],
    ) -> Result<(), Denied> {
        if caller.script != self.script {
            return Err(Denied::WrongCaller);
        }
        if caller.frame.origin.is_none() || caller.frame.navigation.top_origin.is_none() {
            return Err(Denied::UnknownOrigin);
        }
        if !self.review.sites.allows(caller) {
            return Err(Denied::OutsideSites);
        }
        if matches!(caller.world, World::Page | World::Isolated(0))
            && (self.review.storage
                || self.review.connect.any_public_host()
                || !self.review.connect.hosts().is_empty())
        {
            return Err(Denied::MainWorld);
        }
        if source.len() != self.review.source.bytes
            || Fingerprint::of(source) != self.review.source
            || libraries.len() != self.review.libraries.len()
        {
            return Err(Denied::ChangedContent);
        }
        for ((url, pin), lib) in self.review.libraries.iter().zip(libraries) {
            if url != &Review::library_url(lib.url)?
                || lib.contents.len() != pin.bytes
                || &Fingerprint::of(lib.contents) != pin
            {
                return Err(Denied::ChangedContent);
            }
        }
        Ok(())
    }

    /// A main-world script can be verified but never receives a bridge.
    /// The browser owns this binding and destroys it on disable or navigation.
    pub fn bind(
        &self,
        caller: Caller,
        source: &[u8],
        libraries: &[Library<'_>],
    ) -> Result<Binding<'_>, Denied> {
        if matches!(caller.world, World::Page | World::Isolated(0)) {
            return Err(Denied::MainWorld);
        }
        self.authorize_execution(&caller, source, libraries)?;
        Ok(Binding {
            owner: caller,
            review: &self.review,
        })
    }
}

pub struct Binding<'a> {
    owner: Caller,
    review: &'a Review,
}

impl Binding<'_> {
    fn authorize(&self, caller: &Caller) -> Result<(), Denied> {
        if caller != &self.owner {
            return Err(Denied::WrongCaller);
        }
        Ok(())
    }

    pub fn storage(&self, caller: &Caller) -> Result<Storage, Denied> {
        self.authorize(caller)?;
        if !self.review.storage {
            return Err(Denied::NotGranted);
        }
        if caller.frame.navigation.private {
            Ok(Storage::PrivateWindowOnly)
        } else {
            Ok(Storage::Profile)
        }
    }

    /// Validate before DNS. For private browsing, deny privileged script
    /// networking even when the same grant is active in a normal window.
    pub fn before_resolve(&self, caller: &Caller, address: &str) -> Result<Url, Denied> {
        self.authorize(caller)?;
        if caller.frame.navigation.private {
            return Err(Denied::PrivateNetwork);
        }
        self.review.connect.authorize_host(address)
    }

    /// Recheck sender, URL and all resolved addresses for every hop.
    pub fn before_connect(
        &self,
        caller: &Caller,
        address: &str,
        peers: &[IpAddr],
    ) -> Result<CheckedHop, Denied> {
        self.authorize(caller)?;
        if caller.frame.navigation.private {
            return Err(Denied::PrivateNetwork);
        }
        self.review.connect.check(address, peers)
    }
}
