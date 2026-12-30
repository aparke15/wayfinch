// SPDX-License-Identifier: MPL-2.0
use super::{Error, Result};
use crate::web::{domain, host, web_url};
use percent_encoding::percent_decode_str;
use regex::RegexSet;
use std::collections::HashSet;
use url::Url;

/// Display and allow editing before first use. This list cannot cover every sensitive site.
pub const DEFAULT_SENSITIVE: &str = include_str!("sensitive.txt");

/// Settings or a feature switch alone never imply informed consent.
#[derive(Default)]
pub enum Consent {
    #[default]
    Off,
    AwaitingReview,
    Reviewed(Rules),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Skip {
    Private,
    StaleDocument,
    InvalidUrl,
    Excluded,
    Sensitive,
    Password,
    Inactive,
    TooBrief,
}

struct Patterns {
    hosts: RegexSet,
    paths: Vec<String>,
}

fn normalized_path(path: &str) -> String {
    percent_decode_str(path).decode_utf8_lossy().to_lowercase()
}

impl Patterns {
    fn compile(input: &str) -> Result<Self> {
        if input.len() > 128 * 1024 {
            return Err(Error::Rule);
        }
        let mut hosts = Vec::new();
        let mut paths = Vec::new();
        for raw in input.lines() {
            let line = raw.trim().to_lowercase();
            if line.is_empty() || line.starts_with('#') {
                continue;
            }
            let line = line
                .strip_prefix("https://")
                .or_else(|| line.strip_prefix("http://"))
                .unwrap_or(&line);
            let (name, path) = line.split_at(line.find('/').unwrap_or(line.len()));
            let name = name
                .strip_prefix("www.")
                .unwrap_or(name)
                .trim_end_matches('.');
            if name.is_empty()
                || name.len() > 253
                || name.starts_with('.')
                || name.contains("..")
                || path.contains(['?', '#', '\\'])
                || path.chars().any(char::is_control)
            {
                return Err(Error::Rule);
            }
            let body = if name.contains('*') {
                if !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".*-".contains(&b))
                {
                    return Err(Error::Rule);
                }
                name.split('*')
                    .map(regex::escape)
                    .collect::<Vec<_>>()
                    .join(".*")
            } else {
                let value = domain(name).ok_or(Error::Rule)?;
                if value.contains(['*', '_']) {
                    return Err(Error::Rule);
                }
                regex::escape(&value)
            };
            // A plain host includes all its subdomains. Glob stars can also span labels.
            hosts.push(format!(r"^(?:[^.]+\.)*{body}$"));
            paths.push(normalized_path(path));
        }
        Ok(Self {
            hosts: RegexSet::new(hosts).map_err(|_| Error::Rule)?,
            paths,
        })
    }

    fn matches(&self, name: &str, path: &str) -> bool {
        self.hosts
            .matches(name)
            .into_iter()
            .any(|i| path.starts_with(&self.paths[i]))
    }
}

/// Invalid entries reject the whole update so a typo cannot silently drop a protection.
pub struct Rules {
    sensitive: Patterns,
    excluded: Patterns,
    pages: HashSet<String>,
}

impl Rules {
    pub fn new(sensitive: &str, excluded: &str) -> Result<Self> {
        Ok(Self {
            sensitive: Patterns::compile(sensitive)?,
            excluded: Patterns::compile(excluded)?,
            pages: HashSet::new(),
        })
    }

    /// Ignore the fragment when excluding an exact page. Preserve path and query.
    pub fn exclude_page(&mut self, address: &str) -> Result<()> {
        let mut url = web_url(address).ok_or(Error::Rule)?;
        url.set_fragment(None);
        self.pages.insert(url.to_string());
        Ok(())
    }

    pub fn check(&self, address: &str) -> std::result::Result<(), Skip> {
        let url = web_url(address).ok_or(Skip::InvalidUrl)?;
        self.check_url(&url)
    }

    pub(super) fn check_url(&self, url: &Url) -> std::result::Result<(), Skip> {
        let path = normalized_path(url.path());
        let name = host(url);
        if self.excluded.matches(name, &path)
            || self.pages.contains(&url[..url::Position::AfterQuery])
        {
            return Err(Skip::Excluded);
        }
        if self.sensitive.matches(name, &path) {
            return Err(Skip::Sensitive);
        }
        Ok(())
    }
}
