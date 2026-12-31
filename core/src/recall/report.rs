// SPDX-License-Identifier: MPL-2.0
use super::{Capture, Outcome, Page, Recorder, Result, Skip};
use rusqlite::Connection;
use serde::Deserialize;

/// One finished extraction from a host that keeps no visit IDs of its own.
/// Every field is required. The host fills in all but the reported address,
/// title, text and scroll offset.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Report {
    pub url: String,
    pub reported_url: String,
    pub document: u64,
    pub reported_document: u64,
    pub private: bool,
    pub password_field: bool,
    pub locked: bool,
    pub idle_ms: u64,
    pub time_ms: i64,
    pub foreground_ms: i64,
    pub title: String,
    pub text: String,
    pub scroll_y: i64,
    pub tab: String,
}

impl Recorder {
    /// Check a committed address before extracting anything from its page.
    /// Capture repeats this check along with the page's other conditions.
    pub fn check(&self, address: &str) -> std::result::Result<(), Skip> {
        self.rules.check(address)
    }

    /// Record a report as a new visit, numbered in the same transaction.
    pub fn capture_report(&mut self, report: &Report) -> Result<Outcome> {
        let page = Page {
            document: report.document,
            url: &report.url,
            private: report.private,
            password_field: report.password_field,
            locked: report.locked,
            idle_ms: report.idle_ms,
        };
        let sample = Capture {
            document: report.reported_document,
            reported_url: &report.reported_url,
            visit: 0,
            from_visit: None,
            tab: &report.tab,
            time_ms: report.time_ms,
            foreground_ms: report.foreground_ms,
            title: &report.title,
            text: &report.text,
            scroll_y: report.scroll_y,
        };
        self.record(page, sample, true)
    }
}

/// A trail can outlive its first visit, so its number stays reserved too.
pub(super) fn next_visit(db: &Connection) -> Result<i64> {
    let last: i64 = db.query_row(
        "SELECT max(coalesce((SELECT max(id) FROM visits),0),
                    coalesce((SELECT max(trail_id) FROM visits),0))",
        [],
        |r| r.get(0),
    )?;
    // At the limit this returns a number that capture rejects as invalid.
    Ok(last.max(0).checked_add(1).unwrap_or(0))
}
