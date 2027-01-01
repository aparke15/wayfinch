// SPDX-License-Identifier: MPL-2.0
//! Network filtering only. Lists are data supplied by the host. The core makes no requests.

use crate::web::web_url;
use adblock::{
    Engine,
    lists::{FilterSet, ParseOptions, RuleTypes},
    request::Request,
};
use std::collections::HashSet;
use url::Origin;

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum Error {
    #[error("filter list exceeds the 32 MiB input budget")]
    ListTooLarge,
    #[error("invalid top-level page")]
    Page,
    #[error("invalid network request")]
    Request,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Block,
    SiteException,
}

/// Compile once off the UI thread. Swap in a completed replacement in one operation.
pub struct Blocker {
    engine: Engine,
    exceptions: HashSet<Origin>,
}

impl Blocker {
    pub fn new(rules: &str) -> Result<Self, Error> {
        if rules.len() > 32 * 1024 * 1024 {
            return Err(Error::ListTooLarge);
        }
        // Do not interpret cosmetic filters or inject any scriptlets from network lists.
        let mut filters = FilterSet::new(false);
        filters.add_filter_list(
            rules.to_owned(),
            ParseOptions {
                rule_types: RuleTypes::NetworkOnly,
                ..Default::default()
            },
        );
        Ok(Self {
            engine: Engine::new_with_filter_set(filters),
            exceptions: HashSet::new(),
        })
    }

    /// The exception applies only to this top-level origin, including scheme and port.
    pub fn set_exception(&mut self, top: &str, allow: bool) -> Result<(), Error> {
        let origin = web_url(top).ok_or(Error::Page)?.origin();
        if allow {
            self.exceptions.insert(origin);
        } else {
            self.exceptions.remove(&origin);
        }
        Ok(())
    }

    pub fn check(&self, url: &str, top: &str, kind: &str, method: &str) -> Result<Decision, Error> {
        let page = web_url(top).ok_or(Error::Page)?;
        // Match what the server receives. A fragment can change an anchored
        // rule, but only a literal '#' ends the request URL (never '%23').
        let url = url.split_once('#').map_or(url, |(request, _)| request);
        let req = Request::new(url, top, kind, method).map_err(|_| Error::Request)?;
        if self.exceptions.contains(&page.origin()) {
            return Ok(Decision::SiteException);
        }
        Ok(if self.engine.check_network_request(&req).should_block() {
            Decision::Block
        } else {
            Decision::Allow
        })
    }
}
