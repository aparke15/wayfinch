// SPDX-License-Identifier: MPL-2.0
use super::{Error, KeySlot, Recorder, Result, Rules, Store};
use crate::web::{domain, host, matches_host, web_url};
use rusqlite::{Connection, OptionalExtension};
use std::{collections::HashSet, path::Path};
use url::Url;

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

fn page_url(address: &str) -> Result<Url> {
    let mut url = web_url(address).ok_or(Error::Rule)?;
    url.set_fragment(None);
    Ok(url)
}

fn same_page(raw: &str, page: &Url) -> bool {
    raw.split('#').next() == Some(page.as_str())
}

/// Flush a deletion before reporting it, so the pages cannot return after a power
/// loss. Ordinary captures skip the flush and can lose the last few instead.
fn durably<T>(db: &mut Connection, work: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
    db.execute_batch("PRAGMA synchronous=FULL")?;
    let result = work(db);
    // Staying on FULL is safe, only slower.
    let _ = db.execute_batch("PRAGMA synchronous=NORMAL");
    result
}

/// Returns the number of removed addresses and the remaining text bytes.
fn forget(db: &mut Connection, matches: impl Fn(&str) -> bool) -> Result<(usize, i64)> {
    durably(db, |db| {
        let tx = db.transaction()?;
        let count = purge(&tx, matches)?;
        let used = usage(&tx)?;
        tx.commit()?;
        Ok((count, used))
    })
}

fn clear(db: &mut Connection) -> Result<()> {
    durably(db, |db| {
        let tx = db.transaction()?;
        tx.execute_batch(
            "DELETE FROM page_text; DELETE FROM words; DELETE FROM visits;
            DELETE FROM pages; DELETE FROM closed_tabs;",
        )?;
        tx.commit()?;
        Ok(())
    })
}

impl Store {
    /// Delete one saved page with all its fragment variants, or everything for
    /// None, without rules or a recorder. Drop the profile's recorder first.
    /// Never creates a key or file. With no file or journal, nothing needs deleting.
    pub fn forget(path: &Path, slot: &dyn KeySlot, page: Option<&str>) -> Result<()> {
        let page = page.map(page_url).transpose()?;
        if !Self::exists(path)? {
            return Ok(());
        }
        let key = slot.load()?.ok_or(Error::MissingKey)?;
        // Prove the key and schema read-only. A writable handle with the wrong
        // key could otherwise act on a journal left behind by a crash.
        drop(Self::open_reader(path, &key)?);
        let mut store = Self::existing(path, &key, true)?;
        match page {
            Some(page) => forget(&mut store.db, |raw| same_page(raw, &page)).map(drop),
            None => clear(&mut store.db),
        }
    }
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
        let budget = self.budget;
        let (count, used) = durably(&mut self.store.db, |db| {
            let tx = db.transaction()?;
            let count = purge(&tx, |url| rules.check(url).is_err())?;
            let used = Self::trim(&tx, usage(&tx)?, budget)?;
            tx.commit()?;
            Ok((count, used))
        })?;
        if let Some(next) = replacement {
            self.rules = next
        }
        self.used = used;
        Ok(count)
    }

    /// Forget all fragment variants of this page. The path and query must match.
    pub fn forget_page(&mut self, address: &str) -> Result<usize> {
        let page = page_url(address)?;
        self.forget(|raw| same_page(raw, &page))
    }

    pub fn forget_site(&mut self, name: &str) -> Result<usize> {
        let scope = domain(name).ok_or(Error::Rule)?;
        self.forget(|raw| web_url(raw).is_some_and(|url| matches_host(host(&url), &scope)))
    }

    fn forget(&mut self, matches: impl Fn(&str) -> bool) -> Result<usize> {
        let (count, used) = forget(&mut self.store.db, matches)?;
        self.used = used;
        Ok(count)
    }

    /// Logical deletion. This makes no guarantee about backups or physical media.
    pub fn clear(&mut self) -> Result<()> {
        clear(&mut self.store.db)?;
        self.used = 0;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recall::Key;
    use std::{fs, io};

    struct Slot(Option<Key>);
    impl KeySlot for Slot {
        fn load(&self) -> io::Result<Option<Key>> {
            Ok(self.0.clone())
        }
        fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
            assert!(self.0.is_none());
            self.0 = Some(Key::new(*key));
            Ok(())
        }
    }

    const PAGE: &str = "https://a.example/x?q=1";

    fn seeded(path: &Path) -> Slot {
        let mut slot = Slot(None);
        let store = Store::writer(path, &mut slot).unwrap();
        store
            .db
            .execute_batch(
                "INSERT INTO pages(id,url,site,title,first_seen,last_seen,text_bytes) VALUES
                   (1,'https://a.example/x?q=1','a.example','Shared',1,1,5),
                   (2,'https://a.example/x?q=1#two','a.example','Shared',1,1,5),
                   (3,'https://a.example/x?q=2','a.example','Shared',1,1,4);
                 INSERT INTO page_text(rowid,title,body) VALUES
                   (1,'Shared','alpha'),(2,'Shared','alpha'),(3,'Shared','kept');
                 INSERT INTO words VALUES ('shared',3),('alpha',2),('kept',1);
                 INSERT INTO visits(id,page_id,time,tab_id,from_visit,trail_id) VALUES
                   (1,1,1,'t',NULL,1),(2,2,2,'t',1,1),(3,3,3,'t',2,1);
                 INSERT INTO closed_tabs(url,title,nav,closed_at) VALUES
                   ('https://a.example/x?q=1#closed','Shared','old',1),
                   ('https://a.example/x?q=2','Shared','https://a.example/x?q=1',1);",
            )
            .unwrap();
        slot
    }

    fn row(path: &Path, slot: &Slot, sql: &str) -> String {
        let store = Store::open_reader(path, slot.0.as_ref().unwrap()).unwrap();
        store.db.query_row(sql, [], |r| r.get(0)).unwrap()
    }

    const COUNTS: &str = "SELECT (SELECT count(*) FROM pages)||','||
        (SELECT count(*) FROM page_text)||','||(SELECT count(*) FROM visits)||','||
        (SELECT count(*) FROM closed_tabs)||','||(SELECT count(*) FROM words)";

    #[test]
    fn forgetting_without_a_recorder_covers_every_table() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recall.db");
        let slot = seeded(&path);
        Store::forget(&path, &slot, Some("https://a.example/x")).unwrap();
        assert_eq!(row(&path, &slot, COUNTS), "3,3,3,2,3");
        Store::forget(&path, &slot, Some(&format!("{PAGE}#any"))).unwrap();
        assert_eq!(row(&path, &slot, COUNTS), "1,1,1,1,2");
        let left = "SELECT (SELECT group_concat(word||pages) FROM words)||','||
            (SELECT url FROM closed_tabs WHERE nav IS NULL)||','||
            (SELECT id FROM visits WHERE from_visit IS NULL)||','||
            (SELECT count(*) FROM page_text WHERE page_text MATCH 'alpha')";
        assert_eq!(
            row(&path, &slot, left),
            "kept1,shared1,https://a.example/x?q=2,3,0"
        );
        Store::forget(&path, &slot, None).unwrap();
        assert_eq!(row(&path, &slot, COUNTS), "0,0,0,0,0");
        let match_all = "SELECT count(*)||'' FROM page_text WHERE page_text MATCH 'shared'";
        assert_eq!(row(&path, &slot, match_all), "0");
    }

    #[test]
    fn a_wrong_or_missing_key_leaves_an_unmerged_journal_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("recall.db");
        let slot = seeded(&path);
        // Copy the files while a writer is open, as a crash would leave them.
        let store = Store::existing(&path, slot.0.as_ref().unwrap(), true).unwrap();
        store
            .db
            .execute_batch("UPDATE pages SET title='Journaled'")
            .unwrap();
        let copy = dir.path().join("crashed.db");
        let journal = dir.path().join("crashed.db-wal");
        fs::copy(&path, &copy).unwrap();
        fs::copy(dir.path().join("recall.db-wal"), &journal).unwrap();
        drop(store);
        let before = (fs::read(&copy).unwrap(), fs::read(&journal).unwrap());
        assert!(!before.1.is_empty());
        for page in [None, Some(PAGE)] {
            assert!(matches!(
                Store::forget(&copy, &Slot(None), page),
                Err(Error::MissingKey)
            ));
            assert!(Store::forget(&copy, &Slot(Some(Key::new([9; 32]))), page).is_err());
        }
        assert_eq!(
            (fs::read(&copy).unwrap(), fs::read(&journal).unwrap()),
            before
        );
        // The right key applies the journal and then deletes.
        Store::forget(&copy, &slot, Some(PAGE)).unwrap();
        assert_eq!(row(&copy, &slot, COUNTS), "1,1,1,1,2");
        assert_eq!(row(&copy, &slot, "SELECT title FROM pages"), "Journaled");
    }
}
