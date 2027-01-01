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

mod editor;
pub use editor::{Issue, Review, review};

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

/// A one-based position in the current list. Never retain the address that matched it.
#[derive(Debug, PartialEq, Eq)]
pub struct Verdict {
    pub decision: Decision,
    pub line: Option<u32>,
}

fn network_options() -> ParseOptions {
    ParseOptions {
        rule_types: RuleTypes::NetworkOnly,
        ..Default::default()
    }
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
        Ok(Self::compile(rules.to_owned(), false))
    }

    fn compile(rules: String, explain: bool) -> Self {
        let mut filters = FilterSet::new(explain);
        filters.add_filter_list(rules, network_options());
        // Fusing similar rules can lose their individual source positions.
        // Only the small local editor asks for an exact position per match.
        let engine = if explain {
            Engine::new_with_filter_set_no_optimize(filters)
        } else {
            Engine::new_with_filter_set(filters)
        };
        Self {
            engine,
            exceptions: HashSet::new(),
        }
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
        Ok(self.decide(url, top, kind, method)?.decision)
    }

    pub fn decide(&self, url: &str, top: &str, kind: &str, method: &str) -> Result<Verdict, Error> {
        let page = web_url(top).ok_or(Error::Page)?;
        // Match what the server receives. A fragment can change an anchored
        // rule, but only a literal '#' ends the request URL (never '%23').
        let url = url.split_once('#').map_or(url, |(request, _)| request);
        let req = Request::new(url, top, kind, method).map_err(|_| Error::Request)?;
        if self.exceptions.contains(&page.origin()) {
            return Ok(Verdict {
                decision: Decision::SiteException,
                line: None,
            });
        }
        let result = self.engine.check_network_request(&req);
        let (decision, rule) = if result.should_block() {
            (Decision::Block, result.filter)
        } else {
            (Decision::Allow, result.exception)
        };
        let line = rule
            .and_then(|r| r.source_location)
            .map(|s| s.line_number + 1);
        Ok(Verdict { decision, line })
    }
}
