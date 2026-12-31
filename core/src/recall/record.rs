// SPDX-License-Identifier: MPL-2.0
use super::{
    Consent, Error, KeySlot, Result, Rules, Skip, Store, report::next_visit, search::words_of,
};
use crate::web::{site, web_url};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest, Sha256};
use std::{fmt::Write, path::Path};
use url::Url;

pub const MAX_TEXT_BYTES: usize = 200 * 1024;
pub const DEFAULT_TEXT_BUDGET: u64 = 300 * 1024 * 1024;

/// Browser-owned facts, refreshed when an asynchronous extraction completes.
/// The document token changes on navigation, even for a same-URL reload.
#[derive(Clone, Copy)]
pub struct Page<'a> {
    pub document: u64,
    pub url: &'a str,
    pub private: bool,
    pub password_field: bool,
    pub locked: bool,
    pub idle_ms: u64,
}

/// The host supplies identity, timing and history IDs. The page can supply only
/// its address, readable text, title and scroll offset. Never pass form values.
#[derive(Clone, Copy)]
pub struct Capture<'a> {
    pub document: u64,
    pub reported_url: &'a str,
    pub visit: i64,
    pub from_visit: Option<i64>,
    pub tab: &'a str,
    pub time_ms: i64,
    /// Cumulative active foreground time for this visit, not a delta.
    pub foreground_ms: i64,
    pub title: &'a str,
    pub text: &'a str,
    pub scroll_y: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    Skipped(Skip),
    Indexed,
    Unchanged,
}

/// The host drops this object when Recall is turned off. The host must also
/// stop page extraction, discard pending reports and close all readers.
pub struct Recorder {
    pub(super) store: Store,
    pub(super) rules: Rules,
    pub(super) budget: i64,
    pub(super) used: i64,
}

impl Recorder {
    /// The profile directory must already exist. Only a reviewed profile may
    /// consult the key slot, create the file or start an indexing worker.
    pub fn start(path: &Path, slot: &mut dyn KeySlot, consent: Consent) -> Result<Option<Self>> {
        let Consent::Reviewed(rules) = consent else {
            return Ok(None);
        };
        let store = Store::writer(path, slot)?;
        let mut recorder = Self {
            store,
            rules,
            budget: DEFAULT_TEXT_BUDGET as i64,
            used: 0,
        };
        recorder.apply_rules(None)?;
        Ok(Some(recorder))
    }

    pub fn reader(&mut self) -> &mut Store {
        &mut self.store
    }

    /// Recheck on every extraction, including a final read when leaving.
    pub fn capture(&mut self, page: Page<'_>, sample: Capture<'_>) -> Result<Outcome> {
        self.record(page, sample, false)
    }

    /// With `fresh`, replace the sample's visit with an unused number.
    pub(super) fn record(
        &mut self,
        page: Page<'_>,
        mut sample: Capture<'_>,
        fresh: bool,
    ) -> Result<Outcome> {
        if page.private {
            return Ok(Outcome::Skipped(Skip::Private));
        }
        if page.document != sample.document {
            return Ok(Outcome::Skipped(Skip::StaleDocument));
        }
        let Some(url) = web_url(page.url) else {
            return Ok(Outcome::Skipped(Skip::InvalidUrl));
        };
        if page.password_field {
            self.forget_page(page.url)?;
            return Ok(Outcome::Skipped(Skip::Password));
        }
        if web_url(sample.reported_url).as_ref() != Some(&url) {
            return Ok(Outcome::Skipped(Skip::StaleDocument));
        }
        if let Err(reason) = self.rules.check_url(&url) {
            return Ok(Outcome::Skipped(reason));
        }
        if page.locked || page.idle_ms >= 120_000 {
            return Ok(Outcome::Skipped(Skip::Inactive));
        }
        if sample.foreground_ms < 5000 {
            return Ok(Outcome::Skipped(Skip::TooBrief));
        }
        let tx = self.store.db.transaction()?;
        if fresh {
            sample.visit = next_visit(&tx)?;
        }
        if sample.visit <= 0
            || sample.from_visit == Some(sample.visit)
            || sample.time_ms < 0
            || sample.tab.is_empty()
            || sample.tab.len() > 256
            || sample.tab.contains('\0')
        {
            return Err(Error::Visit);
        }
        let id = visit(&tx, &url, &sample)?;
        let (outcome, delta) = index(&tx, id, &sample)?;
        let used = Self::trim(&tx, self.used + delta, self.budget)?;
        tx.commit()?;
        self.used = used;
        Ok(outcome)
    }
}

fn clip(input: &str, max: usize) -> &str {
    &input[..input.floor_char_boundary(max)]
}

fn visit(db: &Connection, url: &Url, s: &Capture<'_>) -> Result<i64> {
    let existing: Option<(i64, String, String, i64)> = db
        .query_row(
            "SELECT p.id, p.url, v.tab_id, v.duration_ms
             FROM visits v JOIN pages p ON p.id=v.page_id WHERE v.id=?",
            [s.visit],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;
    if let Some((id, address, tab, previous)) = existing {
        if address != url.as_str() || tab != s.tab || s.foreground_ms < previous {
            return Err(Error::Visit);
        }
        db.execute(
            "UPDATE visits SET duration_ms=? WHERE id=?",
            params![s.foreground_ms, s.visit],
        )?;
        db.execute(
            "UPDATE pages SET foreground_ms=foreground_ms+?,last_seen=max(last_seen,?) WHERE id=?",
            params![s.foreground_ms - previous, s.time_ms, id],
        )?;
        return Ok(id);
    }
    let parent = match s.from_visit {
        Some(from) => db
            .query_row("SELECT trail_id FROM visits WHERE id=?", [from], |r| {
                r.get::<_, i64>(0)
            })
            .optional()?,
        None => None,
    };
    let id = db.query_row(
        "INSERT INTO pages(url,site,first_seen,last_seen,visit_count,foreground_ms)
         VALUES (?1,?2,?3,?3,1,?4) ON CONFLICT(url) DO UPDATE SET
             visit_count=visit_count+1,
             last_seen=max(last_seen,excluded.last_seen),
             foreground_ms=foreground_ms+excluded.foreground_ms
         RETURNING id",
        params![url.as_str(), site(url), s.time_ms, s.foreground_ms],
        |r| r.get::<_, i64>(0),
    )?;
    db.execute(
        "INSERT INTO visits(id,page_id,time,duration_ms,tab_id,from_visit,trail_id)
        VALUES (?,?,?,?,?,?,?)",
        params![
            s.visit,
            id,
            s.time_ms,
            s.foreground_ms,
            s.tab,
            parent.and(s.from_visit),
            parent.unwrap_or(s.visit)
        ],
    )?;
    Ok(id)
}

fn index(db: &Connection, id: i64, s: &Capture<'_>) -> Result<(Outcome, i64)> {
    let (before, old_hash, old_title, at): (i64, String, String, i64) = db.query_row(
        "SELECT text_bytes,text_hash,title,captured_at FROM pages WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    // A late response from an older tab cannot replace a newer capture.
    if at > s.time_ms {
        return Ok((Outcome::Unchanged, 0));
    }
    let title = if s.title.is_empty() {
        old_title.as_str()
    } else {
        clip(s.title, 4096)
    };
    let text = clip(s.text, MAX_TEXT_BYTES);
    let mut hash = String::with_capacity(64);
    for byte in Sha256::digest(text.as_bytes()) {
        write!(hash, "{byte:02x}").expect("writing to a String");
    }
    db.execute(
        "UPDATE pages SET scroll_y=?,captured_at=? WHERE id=?",
        [s.scroll_y.max(0), s.time_ms, id],
    )?;
    if hash == old_hash && old_title == title {
        return Ok((Outcome::Unchanged, 0));
    }
    let previous = Store::words_of_page(db, id)?.unwrap_or_default();
    Store::count_words(db, &words_of(&format!("{title}\n{text}")), &previous)?;
    db.execute("DELETE FROM page_text WHERE rowid=?", [id])?;
    db.execute(
        "INSERT INTO page_text(rowid,title,body) VALUES (?,?,?)",
        params![id, title, text],
    )?;
    db.execute(
        "UPDATE pages SET title=?,text_bytes=?,text_hash=? WHERE id=?",
        params![title, text.len() as i64, hash, id],
    )?;
    Ok((Outcome::Indexed, text.len() as i64 - before))
}
