// SPDX-License-Identifier: MPL-2.0
use super::{Error, Recorder, Result, Rules, Store};
use crate::web::{domain, host, matches_host, web_url};
use rusqlite::{Connection, OptionalExtension};
use std::collections::HashSet;

fn remove_index(db: &Connection, id: i64) -> Result<()> {
    if let Some(words) = Store::words_of_page(db, id)? {
        Store::count_words(db, &HashSet::new(), &words)?;
        db.execute("DELETE FROM page_text WHERE rowid=?", [id])?;
    }
    Ok(())
}

fn remove_url(db: &Connection, url: &str) -> Result<()> {
    db.execute("DELETE FROM closed_tabs WHERE url=?", [url])?;
    let id: Option<i64> = db
        .query_row("SELECT id FROM pages WHERE url=?", [url], |r| r.get(0))
        .optional()?;
    if let Some(id) = id {
        remove_index(db, id)?;
        db.execute(
            "UPDATE visits SET from_visit=NULL
             WHERE from_visit IN (SELECT id FROM visits WHERE page_id=?)",
            [id],
        )?;
        db.execute("DELETE FROM visits WHERE page_id=?", [id])?;
        db.execute("DELETE FROM pages WHERE id=?", [id])?;
    }
    Ok(())
}

fn purge(db: &Connection, matches: impl Fn(&str) -> bool) -> Result<usize> {
    let mut urls = Vec::new();
    {
        let mut stmt = db.prepare("SELECT url FROM pages UNION SELECT url FROM closed_tabs")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let url: String = row.get(0)?;
            if matches(&url) {
                urls.push(url)
            }
        }
    }
    for url in &urls {
        remove_url(db, url)?;
    }
    // Legacy navigation blobs may include other addresses, even a page with
    // no visit row. Drop the blobs on a purge rather than trusting their contents.
    if !urls.is_empty() {
        db.execute("UPDATE closed_tabs SET nav=NULL WHERE nav IS NOT NULL", [])?;
    }
    Ok(urls.len())
}

fn usage(db: &Connection) -> Result<i64> {
    Ok(
        db.query_row("SELECT coalesce(sum(text_bytes),0) FROM pages", [], |r| {
            r.get(0)
        })?,
    )
}

impl Recorder {
    pub fn text_bytes(&self) -> u64 {
        self.used as u64
    }

    /// The budget applies to readable text. SQLite pages, metadata and the
    /// full-text index also occupy space. Keep visits after trimming the body.
    pub fn set_text_budget(&mut self, bytes: u64) -> Result<()> {
        let budget = i64::try_from(bytes).unwrap_or(i64::MAX);
        let tx = self.store.db.transaction()?;
        let used = Self::trim(&tx, self.used, budget)?;
        tx.commit()?;
        self.budget = budget;
        self.used = used;
        Ok(())
    }

    pub(super) fn trim(db: &Connection, mut used: i64, budget: i64) -> Result<i64> {
        if used <= budget {
            return Ok(used);
        }
        let mut victims = Vec::new();
        {
            let mut stmt = db.prepare(
                "SELECT id,text_bytes FROM pages WHERE text_bytes>0 ORDER BY captured_at,id",
            )?;
            let mut rows = stmt.query([])?;
            while used > budget {
                let Some(row) = rows.next()? else {
                    return Err(Error::Unreadable);
                };
                victims.push(row.get::<_, i64>(0)?);
                used -= row.get::<_, i64>(1)?;
            }
        }
        for id in victims {
            remove_index(db, id)?;
            db.execute(
                "UPDATE pages SET text_bytes=0,text_hash='' WHERE id=?",
                [id],
            )?;
        }
        Ok(used)
    }

    /// Replacing the current rules and removing existing matches succeed together.
    /// The host persists reviewed rules and supplies them on every start.
    pub fn replace_rules(&mut self, rules: Rules) -> Result<usize> {
        self.apply_rules(Some(rules))
    }

    pub(super) fn apply_rules(&mut self, replacement: Option<Rules>) -> Result<usize> {
        let rules = replacement.as_ref().unwrap_or(&self.rules);
        let tx = self.store.db.transaction()?;
        let count = purge(&tx, |url| rules.check(url).is_err())?;
        let used = Self::trim(&tx, usage(&tx)?, self.budget)?;
        tx.commit()?;
        if let Some(next) = replacement {
            self.rules = next
        }
        self.used = used;
        Ok(count)
    }

    /// Forget all fragment variants of this page. The path and query must match.
    pub fn forget_page(&mut self, address: &str) -> Result<usize> {
        let mut url = web_url(address).ok_or(Error::Rule)?;
        url.set_fragment(None);
        self.forget(|raw| raw.split('#').next() == Some(url.as_str()))
    }

    pub fn forget_site(&mut self, name: &str) -> Result<usize> {
        let scope = domain(name).ok_or(Error::Rule)?;
        self.forget(|raw| web_url(raw).is_some_and(|url| matches_host(host(&url), &scope)))
    }

    fn forget(&mut self, matches: impl Fn(&str) -> bool) -> Result<usize> {
        let tx = self.store.db.transaction()?;
        let count = purge(&tx, matches)?;
        let used = usage(&tx)?;
        tx.commit()?;
        self.used = used;
        Ok(count)
    }

    /// Logical deletion. This makes no guarantee about backups or physical media.
    pub fn clear(&mut self) -> Result<()> {
        let tx = self.store.db.transaction()?;
        tx.execute_batch(
            "DELETE FROM page_text; DELETE FROM words; DELETE FROM visits;
            DELETE FROM pages; DELETE FROM closed_tabs;",
        )?;
        tx.commit()?;
        self.used = 0;
        Ok(())
    }
}
