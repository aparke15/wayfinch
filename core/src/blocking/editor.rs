// SPDX-License-Identifier: MPL-2.0
//! Local editor for the network-only subset implemented by the browser.
use super::{Blocker, network_options};
use adblock::{
    filters::network::{NetworkFilterError, NetworkFilterMask as Mask, NetworkFilterMaskHelper},
    lists::{FilterParseError, ParsedLine, parse_filter},
};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Issue {
    pub line: usize,
    pub code: &'static str,
    pub hint: bool,
}

/// The report sent to the editor contains only counts, positions and fixed codes.
#[derive(Default, Serialize)]
pub struct Review {
    pub accepted: usize,
    pub errors: usize,
    pub hints: usize,
    pub issues: Vec<Issue>,
    #[serde(skip)]
    accepted_lines: String,
}

impl Review {
    /// Only a previously saved list may keep working with a rejected line.
    pub fn compile(self, restore: bool) -> Option<Blocker> {
        (self.accepted > 0 && (restore || self.errors == 0))
            .then(|| Blocker::compile(self.accepted_lines, true))
    }
}

const ISSUE_LIMIT: usize = 12;

pub fn review(rules: &str) -> Option<Review> {
    if rules.len() > 128 * 1024 || rules.contains('\0') {
        return None;
    }
    let mut report = Review::default();
    let mut hints = Vec::new();
    for (index, raw) in rules.lines().enumerate() {
        let rule = raw.trim();
        let line = index + 1;
        if !(rule.is_empty()
            || rule.starts_with('!')
            || rule.starts_with("# ")
            || (rule.starts_with("[Adblock") && rule.ends_with(']')))
        {
            match check_line(rule) {
                Ok(hint) => {
                    report.accepted += 1;
                    report.accepted_lines.push_str(rule);
                    if let Some(code) = hint {
                        report.hints += 1;
                        if hints.len() < ISSUE_LIMIT {
                            hints.push(Issue {
                                line,
                                code,
                                hint: true,
                            });
                        }
                    }
                }
                Err(code) => {
                    report.errors += 1;
                    if report.issues.len() < ISSUE_LIMIT {
                        report.issues.push(Issue {
                            line,
                            code,
                            hint: false,
                        });
                    }
                }
            }
        }
        // Keep line numbers stable when a comment or an old invalid rule is omitted.
        report.accepted_lines.push('\n');
    }
    report
        .issues
        .extend(hints.into_iter().take(ISSUE_LIMIT - report.issues.len()));
    Some(report)
}

// The engine silently drops unsupported members of mixed options and accepts
// values on some switches. Refuse those before they broaden a person's rule.
fn check_options(options: &str) -> Result<(), &'static str> {
    let mut switches = std::collections::HashSet::new();
    for part in options.split(',') {
        let (key, value) = part
            .split_once('=')
            .map_or((part, None), |(k, v)| (k, Some(v)));
        if !switches.insert(key.trim_start_matches('~')) {
            return Err("conflicting-options");
        }
        match key.trim_start_matches('~') {
            "redirect" | "redirect-rule" | "rewrite" => return Err("needs-replacement"),
            "removeparam" => return Err("changes-address"),
            "csp" => return Err("changes-response"),
            "generichide" | "ghide" => return Err("cosmetic"),
            "domain" | "from" | "to" => {
                if key.starts_with('~')
                    || value.unwrap_or_default().split('|').any(|d| {
                        let host = d.strip_prefix('~').unwrap_or(d);
                        host.is_empty()
                            || host.contains(['/', '*', '~', '%'])
                            || url::Host::parse(host).is_err()
                    })
                {
                    return Err("unsupported-domain");
                }
            }
            "method" => {
                if value.unwrap_or_default().split('|').any(|m| {
                    !matches!(
                        m.strip_prefix('~')
                            .unwrap_or(m)
                            .to_ascii_lowercase()
                            .as_str(),
                        "get" | "head" | "post"
                    )
                }) {
                    return Err("unknown-option");
                }
            }
            _ if value.is_some() || key.starts_with("~~") => return Err("unknown-option"),
            _ => {}
        }
    }
    Ok(())
}

fn check_line(line: &str) -> Result<Option<&'static str>, &'static str> {
    if line.chars().count() < 2 {
        return Err("too-short");
    }
    let body = line.strip_prefix("@@").unwrap_or(line);
    let (pattern, options) = body
        .rsplit_once('$')
        .map_or((body, None), |(p, o)| (p, Some(o)));
    let parsed = parse_filter(line, false, network_options());
    if matches!(
        parsed,
        Err(FilterParseError::Unsupported) | Ok(ParsedLine::Cosmetic(_))
    ) {
        return Err("cosmetic");
    }
    if pattern.contains(char::is_whitespace) {
        return Err("whitespace");
    }
    if let Some(options) = options {
        check_options(options)?;
    }
    let filter = match parsed {
        Ok(ParsedLine::Network(filter)) => filter,
        Err(FilterParseError::Network(NetworkFilterError::MatchCaseWithoutFullRegex)) => {
            return Err("option-needs-regex");
        }
        _ => return Err("unknown-option"),
    };
    let types = Mask::FROM_NETWORK_TYPES - Mask::FROM_WEBSOCKET;
    if !filter.mask.intersects(types) || !(filter.first_party() || filter.third_party()) {
        return Err("unsupported-request");
    }
    let unrestricted = filter.mask.contains(types)
        && filter.first_party()
        && filter.third_party()
        && !filter.mask.intersects(Mask::FROM_ANY_METHODS)
        && filter.opt_domains.is_none()
        && filter.opt_not_domains.is_none()
        && !filter.has_to_option();
    if filter.is_complete_regex() {
        // Match adblock's byte regex mode and the two escapes it normalizes
        // before lazy compilation. A syntax failure otherwise never matches.
        let expr = filter
            .filter
            .iter()
            .next()
            .and_then(|r| r.strip_prefix('/'))
            .and_then(|r| r.strip_suffix('/'))
            .ok_or("invalid-regex")?;
        let regex = regex::bytes::RegexBuilder::new(&expr.replace("\\/", "/").replace("\\:", ":"))
            .unicode(false)
            .build()
            .map_err(|_| "invalid-regex")?;
        if unrestricted && regex.is_match(b"") {
            return Err("matches-everything");
        }
    } else if unrestricted && pattern.trim_matches(['*', '|', '^']).is_empty() {
        return Err("matches-everything");
    }
    let host = pattern.strip_prefix("||").unwrap_or(pattern);
    if host.contains('.') && !host.contains(['/', '^', '|', ':', '*', '?']) {
        return Ok(Some(if filter.is_hostname_anchor() {
            "open-ended-host"
        } else {
            "matches-anywhere"
        }));
    }
    Ok(None)
}
