// SPDX-License-Identifier: MPL-2.0
use super::{Error, Page, Recorder, Result, Store};
use crate::web::web_url;
use rusqlite::{OptionalExtension, params};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Visit {
    pub id: i64,
    pub from: Option<i64>,
    pub url: String,
    pub title: String,
    pub time_ms: i64,
    pub duration_ms: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedTab {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub scroll_y: i64,
    pub closed_at: i64,
}

impl Store {
    /// A trail is the chronological group of visits with the same root.
    pub fn trail(&self, visit: i64) -> Result<Vec<Visit>> {
        let mut stmt = self.db.prepare(
            "SELECT v.id,v.from_visit,p.url,p.title,v.time,v.duration_ms
            FROM visits v JOIN pages p ON v.page_id=p.id
            WHERE v.trail_id=(SELECT trail_id FROM visits WHERE id=?)
            ORDER BY v.time,v.id",
        )?;
        Ok(stmt
            .query_map([visit], |r| {
                Ok(Visit {
                    id: r.get(0)?,
                    from: r.get(1)?,
                    url: r.get(2)?,
                    title: r.get(3)?,
                    time_ms: r.get(4)?,
                    duration_ms: r.get(5)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// Return only plain text for a known page. No fallback request is made.
    pub fn body(&self, address: &str) -> Result<Option<String>> {
        let url = web_url(address).ok_or(Error::Rule)?;
        Ok(self
            .db
            .query_row(
                "SELECT t.body FROM page_text t JOIN pages p ON t.rowid=p.id
            WHERE p.url=?",
                [url.as_str()],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// Return only a validated URL and safe-to-display-as-text metadata.
    /// Never replay an unreviewed serialized navigation stack or favicon.
    pub fn closed(&self, id: i64) -> Result<Option<ClosedTab>> {
        let tab = self
            .db
            .query_row(
                "SELECT id,url,title,scroll_y,closed_at FROM closed_tabs
            WHERE id=? AND reopened_at IS NULL",
                [id],
                |r| {
                    Ok(ClosedTab {
                        id: r.get(0)?,
                        url: r.get(1)?,
                        title: r.get(2)?,
                        scroll_y: r.get(3)?,
                        closed_at: r.get(4)?,
                    })
                },
            )
            .optional()?;
        Ok(tab.filter(|tab| web_url(&tab.url).is_some()))
    }
}

impl Recorder {
    /// Only an already-indexed visit in a non-private window can be archived.
    pub fn close_tab(&mut self, page: Page<'_>, visit: i64, closed_at: i64) -> Result<Option<i64>> {
        if page.private {
            return Ok(None);
        }
        let Some(url) = web_url(page.url) else {
            return Ok(None);
        };
        if page.password_field {
            self.forget_page(page.url)?;
            return Ok(None);
        }
        if self.rules.check_url(&url).is_err() {
            return Ok(None);
        }
        Ok(self
            .store
            .db
            .query_row(
                "INSERT INTO closed_tabs(url,title,scroll_y,closed_at)
            SELECT p.url,p.title,p.scroll_y,?1 FROM visits v JOIN pages p ON p.id=v.page_id
            WHERE v.id=?2 AND p.url=?3 AND v.time<=?1 RETURNING id",
                params![closed_at, visit, url.as_str()],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// The host acknowledges only after a successful reopen.
    pub fn mark_reopened(&mut self, id: i64, at: i64) -> Result<bool> {
        Ok(self.store.db.execute(
            "UPDATE closed_tabs SET reopened_at=?1
            WHERE id=?2 AND reopened_at IS NULL AND closed_at<=?1",
            [at, id],
        )? == 1)
    }
}
