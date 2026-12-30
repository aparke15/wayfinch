// SPDX-License-Identifier: MPL-2.0

use super::{Store, search::words_of};
use rusqlite::{Connection, OptionalExtension, Result as R};
use std::collections::HashSet;

impl Store {
    pub(super) fn words_of_page(db: &Connection, id: i64) -> R<Option<HashSet<String>>> {
        db.prepare_cached("SELECT title, body FROM page_text WHERE rowid = ?")?
            .query_row([id], |r| {
                Ok(words_of(&format!(
                    "{}\n{}",
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?
                )))
            })
            .optional()
    }

    pub(super) fn count_words(
        db: &Connection,
        add: &HashSet<String>,
        remove: &HashSet<String>,
    ) -> R<()> {
        let mut up = db.prepare_cached("INSERT INTO words (word, pages) VALUES (?, 1) ON CONFLICT(word) DO UPDATE SET pages = pages + 1")?;
        for w in add.difference(remove) {
            up.execute([w])?;
        }
        let mut down = db.prepare_cached("UPDATE words SET pages = pages - 1 WHERE word = ?")?;
        let mut gone = db.prepare_cached("DELETE FROM words WHERE word = ? AND pages <= 0")?;
        for w in remove.difference(add) {
            down.execute([w])?;
            gone.execute([w])?;
        }
        Ok(())
    }
}
