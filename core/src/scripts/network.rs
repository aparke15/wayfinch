// SPDX-License-Identifier: MPL-2.0
//! Host and peer checks for one request or redirect. This module never does
//! DNS, opens a socket or follows redirects. The host pins a checked peer.

use super::Denied;
use crate::web::{domain, host, matches_host, web_url};
use std::net::IpAddr;
use url::{Host, Url};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectList {
    any: bool,
    names: Vec<String>,
}

/// A decision for exactly one URL and one set of resolved peers. The host
/// must not resolve the name again or let its HTTP library follow redirects.
#[derive(Debug)]
pub struct CheckedHop {
    url: Url,
    peers: Vec<IpAddr>,
}

impl CheckedHop {
    pub fn url(&self) -> &Url {
        &self.url
    }
    pub fn peers(&self) -> &[IpAddr] {
        &self.peers
    }
}

impl ConnectList {
    pub fn any_public_host(&self) -> bool {
        self.any
    }
    pub fn hosts(&self) -> &[String] {
        &self.names
    }

    /// Empty grants no network access. A public host includes its subdomains.
    /// Local hostnames and non-public literal addresses always require an exact entry.
    pub fn new(entries: &[&str]) -> Result<Self, Denied> {
        if entries.len() > 256 {
            return Err(Denied::InvalidRule);
        }
        let mut names = Vec::new();
        let mut any = false;
        for entry in entries {
            if *entry == "*" {
                any = true;
                continue;
            }
            if entry.len() > 253 || entry.contains('*') {
                return Err(Denied::InvalidRule);
            }
            let name = if let Ok(ip) = entry.parse::<std::net::Ipv6Addr>() {
                format!("[{ip}]")
            } else {
                domain(entry).ok_or(Denied::InvalidRule)?
            };
            names.push(name);
        }
        Ok(Self { any, names })
    }

    /// Call before asking the network service to resolve a name. Repeat host
    /// authorization at connection time after DNS completes.
    pub(super) fn authorize_host(&self, address: &str) -> Result<Url, Denied> {
        let url = web_url(address).ok_or(Denied::Destination)?;
        let target = host(&url);
        let allowed = if local(&url) {
            self.names.iter().any(|entry| entry == target)
        } else {
            self.any || self.names.iter().any(|entry| matches_host(target, entry))
        };
        allowed.then_some(url).ok_or(Denied::Destination)
    }

    pub(super) fn check(&self, address: &str, peers: &[IpAddr]) -> Result<CheckedHop, Denied> {
        let url = self.authorize_host(address)?;
        if peers.is_empty() || peers.len() > 64 {
            return Err(Denied::Resolution);
        }
        let literal = ip_literal(&url);
        // Even an explicit grant for a public-looking name does not authorize
        // private DNS answers. Reject mixed answers instead of guessing the peer.
        if let Some(ip) = literal {
            if peers
                .iter()
                .any(|peer| peer.to_canonical() != ip.to_canonical())
            {
                return Err(Denied::Resolution);
            }
        } else if !local(&url) && peers.iter().any(|ip| !public(*ip)) {
            return Err(Denied::Resolution);
        }
        Ok(CheckedHop {
            url,
            peers: peers.to_vec(),
        })
    }
}

fn ip_literal(url: &Url) -> Option<IpAddr> {
    match url.host()? {
        Host::Ipv4(ip) => Some(ip.into()),
        Host::Ipv6(ip) => Some(ip.into()),
        Host::Domain(_) => None,
    }
}

fn local(url: &Url) -> bool {
    if let Some(ip) = ip_literal(url) {
        return !public(ip);
    }
    let name = host(url);
    !name.contains('.')
        || ["localhost", "local", "internal", "lan", "home.arpa"]
            .iter()
            .any(|s| matches_host(name, s))
}

// Conservative allow-list for wildcard script requests. Exclude special-use
// blocks, multicast, transition and documentation ranges. See docs/security.md.
fn public(address: IpAddr) -> bool {
    match address.to_canonical() {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !matches!(
                    (a, b, c),
                    (0 | 127 | 224..=255, _, _)
                        | (100, 64..=127, _)
                        | (192, 0, 0)
                        | (192, 31, 196)
                        | (192, 52, 193)
                        | (192, 88, 99)
                        | (192, 175, 48)
                        | (198, 18 | 19, _)
                )
        }
        IpAddr::V6(ip) => {
            let [a, b, c, ..] = ip.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!(
                    (a, b, c),
                    (0x2001, 0..=0x1ff, _)
                        | (0x2001, 0xdb8, _)
                        | (0x2002, _, _)
                        | (0x2620, 0x4f, 0x8000)
                        | (0x3fff, 0..=0x0fff, _)
                )
        }
    }
}
