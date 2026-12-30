// SPDX-License-Identifier: MPL-2.0
use super::{Caller, Denied};
use crate::web::{domain, host, matches_host, web_url};
use regex::Regex;
use url::{Position, Url};

#[derive(Debug)]
enum Scope {
    Any,
    Exact(String),
    Domain(String),
}

#[derive(Debug)]
struct Pattern {
    source: String,
    scheme: String,
    scope: Scope,
    path: Regex,
}

impl Pattern {
    fn compile(source: &str) -> Result<Self, Denied> {
        if source.len() > 1000
            || source.contains(['#', '\\'])
            || source.bytes().any(|b| b <= 0x20 || b == 0x7f)
        {
            return Err(Denied::InvalidRule);
        }
        let (scheme, tail) = source.split_once("://").ok_or(Denied::InvalidRule)?;
        if !matches!(scheme, "*" | "http" | "https") {
            return Err(Denied::InvalidRule);
        }
        let (name, path) = tail.split_once('/').ok_or(Denied::InvalidRule)?;
        let scope = if name == "*" {
            Scope::Any
        } else {
            let base = name.strip_prefix("*.");
            let name = base.unwrap_or(name);
            if name.contains('*') {
                return Err(Denied::InvalidRule);
            }
            let value = domain(name).ok_or(Denied::InvalidRule)?;
            if base.is_some() {
                Scope::Domain(value)
            } else {
                Scope::Exact(value)
            }
        };
        // Only the glob star is syntax. Never run an arbitrary script regex
        // in the browser process or truncate a URL to make a pattern match.
        let body = path
            .split('*')
            .map(regex::escape)
            .collect::<Vec<_>>()
            .join(".*");
        let path = Regex::new(&format!("^/{body}$")).map_err(|_| Denied::InvalidRule)?;
        Ok(Self {
            source: source.to_owned(),
            scheme: scheme.to_owned(),
            scope,
            path,
        })
    }

    fn matches(&self, url: &Url) -> bool {
        if self.scheme != "*" && self.scheme != url.scheme() {
            return false;
        }
        let name = host(url);
        let allowed = match &self.scope {
            Scope::Any => true,
            Scope::Exact(value) => name == value,
            Scope::Domain(value) => matches_host(name, value),
        };
        allowed
            && self
                .path
                .is_match(&url[Position::BeforePath..Position::AfterQuery])
    }
}

/// Reviewed HTTP(S) match patterns. Exclusions win. Empty includes match nothing.
#[derive(Debug)]
pub struct Sites {
    include: Vec<Pattern>,
    exclude: Vec<Pattern>,
    top_only: bool,
}

impl Sites {
    pub fn new(includes: &[&str], excludes: &[&str], top_only: bool) -> Result<Self, Denied> {
        if includes.len().saturating_add(excludes.len()) > 128 {
            return Err(Denied::InvalidRule);
        }
        let compile = |rules: &[&str]| {
            rules
                .iter()
                .map(|r| Pattern::compile(r))
                .collect::<Result<Vec<_>, _>>()
        };
        Ok(Self {
            include: compile(includes)?,
            exclude: compile(excludes)?,
            top_only,
        })
    }

    pub fn includes(&self) -> impl Iterator<Item = &str> {
        self.include.iter().map(|r| r.source.as_str())
    }
    pub fn excludes(&self) -> impl Iterator<Item = &str> {
        self.exclude.iter().map(|r| r.source.as_str())
    }
    pub fn top_only(&self) -> bool {
        self.top_only
    }

    pub(super) fn allows(&self, caller: &Caller) -> bool {
        let frame = &caller.frame;
        if caller.committed_url.len() > 2048
            || (self.top_only && frame.document != frame.navigation.top_document)
        {
            return false;
        }
        let Some(url) = web_url(&caller.committed_url) else {
            return false;
        };
        let Some(origin) = &frame.origin else {
            return false;
        };
        if origin.as_str() != url.origin().ascii_serialization() {
            return false;
        }
        !self.exclude.iter().any(|r| r.matches(&url))
            && self.include.iter().any(|r| r.matches(&url))
    }
}
