// SPDX-License-Identifier: MPL-2.0
//! Local full-text search. The renderer must treat every hit and snippet as plain text.

use super::Store;
use crate::web::{domain, matches_host};
use regex::Regex;
use rusqlite::{Result as R, params};
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};
use unicode_normalization::UnicodeNormalization;

const MAX_SCORED: usize = 500;
/// Recently seen pages are scored even if they were first saved long ago.
const MAX_REVISITED: usize = 100;
const MAX_COMPLETIONS: usize = 24;
static MARKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{M}+").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\p{L}\p{N}]+").unwrap());
static LETTERS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\p{L}+$").unwrap());
static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());

fn fold(t: &str) -> String {
    if t.is_ascii() {
        return t.to_ascii_lowercase();
    }
    MARKS
        .replace_all(&t.nfd().collect::<String>(), "")
        .to_lowercase()
}

pub(super) fn words_of(text: &str) -> HashSet<String> {
    let f = fold(text);
    WORD.find_iter(&f)
        .map(|m| m.as_str())
        // Lengths are counted as JavaScript counts them, so both write the same word list.
        .filter(|w| {
            let n = w.encode_utf16().count();
            (3..=32).contains(&n) && LETTERS.is_match(w)
        })
        .map(str::to_owned)
        .collect()
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub url: String,
    pub title: String,
    pub site: String,
    pub snippet: String,
    pub last_seen: i64,
    pub foreground_ms: i64,
    pub scroll_y: i64,
    pub closed_id: Option<i64>,
}

#[derive(Default)]
struct Query {
    words: Vec<String>,
    site: Option<String>,
    after: Option<i64>,
    before: Option<i64>,
    long: bool,
}

/// "2026-12-01" as milliseconds since 1970, UTC.
fn day_ms(s: &str) -> Option<i64> {
    if s.len() != 10
        || s.as_bytes()[4] != b'-'
        || s.as_bytes()[7] != b'-'
        || !s.bytes().all(|c| c.is_ascii_digit() || c == b'-')
    {
        return None;
    }
    let p: Vec<i64> = s
        .split('-')
        .map(|x| x.parse().ok())
        .collect::<Option<_>>()?;
    let [y, m, d] = p[..] else { return None };
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    let last = match m {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    if y == 0 || !(1..=last).contains(&d) {
        return None;
    }
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * m + 2) / 5 + d - 1;
    Some((era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468) * 86_400_000)
}

/// Without `long`, the text long: is an ordinary word.
fn parse_query(text: &str, long: bool) -> Query {
    let mut q = Query::default();
    for part in text.split_whitespace() {
        let known = part
            .split_once(':')
            .map(|(k, v)| (k.to_ascii_lowercase(), v));
        match known {
            Some((k, v)) if k == "site" => {
                if !v.is_empty() {
                    q.site = Some(v.to_lowercase().trim_start_matches("www.").to_owned())
                }
            }
            Some((k, _)) if k == "long" && long => q.long = true,
            Some((k, v)) if k == "after" => q.after = day_ms(v).or(q.after),
            Some((k, v)) if k == "before" => {
                q.before = day_ms(v).map(|t| t + 86_400_000).or(q.before)
            }
            _ => q.words.push(part.to_owned()),
        }
    }
    q
}

struct Row {
    id: i64,
    url: String,
    title: String,
    site: String,
    last_seen: i64,
    foreground_ms: i64,
    scroll_y: i64,
}

impl Store {
    fn completions(&self, letters: &str) -> R<Vec<String>> {
        let Some(p) = part(letters) else {
            return Ok(vec![]);
        };
        self.db
            .prepare_cached(
                "SELECT word FROM words WHERE word > ? AND word < ? ORDER BY pages DESC, word LIMIT ?",
            )?
            .query_map(
                params![p, format!("{p}\u{10FFFF}"), MAX_COMPLETIONS as i64],
                |r| r.get(0),
            )?
            .collect()
    }

    /// The most used words with each of these inside. One pass serves them all,
    /// because no index can find the middle of a word.
    fn containing(&self, tokens: &[String]) -> R<Vec<Vec<String>>> {
        let parts: Vec<Option<String>> = tokens.iter().map(|t| part(t)).collect();
        let mut found: Vec<Vec<(i64, String)>> = vec![Vec::new(); tokens.len()];
        if parts.iter().any(Option::is_some) {
            let mut stmt = self.db.prepare_cached("SELECT word, pages FROM words")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let word = r.get_ref(0)?.as_str()?;
                for (p, found) in parts.iter().zip(&mut found) {
                    if let Some(p) = p
                        && word.contains(p.as_str())
                        && word != p
                    {
                        found.push((r.get(1)?, word.to_owned()));
                    }
                }
            }
        }
        Ok(found
            .into_iter()
            .map(|mut words| {
                words.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
                words.truncate(MAX_COMPLETIONS);
                words.into_iter().map(|(_, w)| w).collect()
            })
            .collect())
    }

    /// Of these words, the ones a search for "letters*" would miss, decided by the index's own stemmer.
    fn missed_by(&mut self, letters: &str, words: Vec<String>) -> R<Vec<String>> {
        if words.is_empty() {
            return Ok(words);
        }
        if !self.stem_ready {
            self.db.execute_batch("CREATE VIRTUAL TABLE IF NOT EXISTS temp.recall_stem USING fts5(w, tokenize = 'porter unicode61 remove_diacritics 2');
                CREATE VIRTUAL TABLE IF NOT EXISTS temp.recall_stem_v USING fts5vocab(recall_stem, instance);")?;
            self.stem_ready = true;
        }
        self.db.execute("DELETE FROM temp.recall_stem", [])?;
        self.db.execute(
            "INSERT INTO temp.recall_stem (rowid, w) VALUES (1, ?)",
            [format!("{letters} {}", words.join(" "))],
        )?;
        let stems: Vec<String> = self
            .db
            .prepare_cached("SELECT term FROM temp.recall_stem_v ORDER BY \"offset\"")?
            .query_map([], |r| r.get(0))?
            .collect::<R<_>>()?;
        if stems.len() != words.len() + 1 {
            return Ok(words);
        }
        Ok(words
            .into_iter()
            .zip(&stems[1..])
            .filter(|(_, s)| !s.starts_with(&stems[0]))
            .map(|(w, _)| w)
            .collect())
    }

    /// Offer long: to this reader. Call it only if the host reports the whole
    /// time a page spent in the foreground. The Windows host stops counting
    /// when it reads the page, so the filter would hide pages that belong.
    pub fn enable_long_filter(&mut self) {
        self.long_filter = true;
    }

    /// Search by text, site:host, after:YYYY-MM-DD or before:YYYY-MM-DD, and by
    /// long: if the host enabled it.
    /// Dates are inclusive UTC days. Milliseconds are measured from the Unix epoch.
    pub fn search(&mut self, query: &str, limit: usize, now: i64) -> R<Vec<Hit>> {
        if query.len() > 2048 || query.contains('\0') {
            return Err(rusqlite::Error::InvalidParameterName(
                "invalid search input".into(),
            ));
        }
        if limit == 0 {
            return Ok(Vec::new());
        }
        let limit = limit.min(MAX_SCORED);
        let q = parse_query(query, self.long_filter);
        let site = match &q.site {
            Some(s) => match domain(s) {
                Some(scope) => Some(self.pages_at(&scope)?),
                None => return Ok(vec![]),
            },
            None => None,
        };
        let tokens: Vec<String> = q
            .words
            .iter()
            .map(|w| {
                w.chars()
                    .filter(|c| *c != '"' && *c >= ' ')
                    .collect::<String>()
            })
            .filter(|w| !w.is_empty())
            .take(12)
            .collect();
        if tokens.is_empty() {
            let ids = self.newest(&q, site.as_ref(), limit)?;
            let mut rows = self.rows(&ids)?;
            return ids
                .iter()
                .filter_map(|id| rows.remove(id))
                .map(|r| self.finish(r, String::new()))
                .collect();
        }
        let dated = q.after.is_some() || q.before.is_some() || q.long;
        let allowed = if dated {
            Some(
                self.newest(&q, site.as_ref(), usize::MAX)?
                    .into_iter()
                    .collect(),
            )
        } else {
            site
        };
        if allowed.as_ref().is_some_and(HashSet::is_empty) {
            return Ok(vec![]);
        }
        let any = |t: &str, w: &[String]| {
            if w.is_empty() {
                format!("\"{t}\"*")
            } else {
                format!(
                    "(\"{t}\"* OR {})",
                    w.iter()
                        .map(|w| format!("\"{w}\""))
                        .collect::<Vec<_>>()
                        .join(" OR ")
                )
            }
        };
        let last = tokens.len() - 1;
        let long_enough = |t: &str| t.encode_utf16().count() >= 3;
        let mut parts = Vec::new();
        for (i, t) in tokens.iter().enumerate() {
            parts.push(if i == last && long_enough(t) {
                let c = self.completions(t)?;
                any(t, &self.missed_by(t, c)?)
            } else {
                format!("\"{t}\"")
            });
        }
        let hits = self.match_rows(&parts.join(" AND "), allowed.as_ref(), limit, now)?;
        if !hits.is_empty() {
            return hits.into_iter().map(|(r, s)| self.finish(r, s)).collect();
        }
        // Nothing: the letters may be the middle or the end of a word.
        let (mut widened, mut parts) = (false, Vec::new());
        let mut inside = self.containing(&tokens[..tokens.len().min(4)])?.into_iter();
        for (i, t) in tokens.iter().enumerate() {
            let w = self.missed_by(t, inside.next().unwrap_or_default())?;
            widened |= !w.is_empty();
            parts.push(if !w.is_empty() || (i == last && long_enough(t)) {
                any(t, &w)
            } else {
                format!("\"{t}\"")
            });
        }
        if !widened {
            return Ok(vec![]);
        }
        self.match_rows(&parts.join(" AND "), allowed.as_ref(), limit, now)?
            .into_iter()
            .map(|(r, s)| self.finish(r, s))
            .collect()
    }

    fn finish(&self, r: Row, snippet: String) -> R<Hit> {
        let closed_id = self
            .db
            .prepare_cached(
                "SELECT max(id) FROM closed_tabs WHERE url = ? AND reopened_at IS NULL",
            )?
            .query_row([&r.url], |x| x.get(0))?;
        Ok(Hit {
            url: r.url,
            title: r.title,
            site: r.site,
            snippet,
            last_seen: r.last_seen,
            foreground_ms: r.foreground_ms,
            scroll_y: r.scroll_y,
            closed_id,
        })
    }

    /// Every page whose host is this domain or below it. A page is stored under
    /// its registrable domain, so look that up along with the domain's parents.
    fn pages_at(&self, scope: &str) -> R<HashSet<i64>> {
        let mut ids: HashSet<i64> = self
            .db
            .prepare_cached("SELECT id FROM pages WHERE site = ?")?
            .query_map([scope], |r| r.get(0))?
            .collect::<R<_>>()?;
        let mut below = self
            .db
            .prepare_cached("SELECT id FROM pages WHERE site = ? AND wayfinch_has_host(url, ?)")?;
        for (dot, _) in scope.match_indices('.') {
            for id in below.query_map([&scope[dot + 1..], scope], |r| r.get(0))? {
                ids.insert(id?);
            }
        }
        // A suffix such as co.uk covers many registrable domains. The list of
        // suffixes can also change after a page was stored. Read every site.
        if ids.is_empty() || psl::domain_str(scope).is_none() {
            let mut all = self
                .db
                .prepare_cached("SELECT id, site FROM pages INDEXED BY pages_site")?;
            let mut rows = all.query([])?;
            while let Some(r) = rows.next()? {
                if matches_host(r.get_ref(1)?.as_str()?, scope) {
                    ids.insert(r.get(0)?);
                }
            }
        }
        Ok(ids)
    }

    /// The most recently seen pages that pass every filter. Without long: this
    /// reads only the date index.
    fn newest(&self, q: &Query, site: Option<&HashSet<i64>>, limit: usize) -> R<Vec<i64>> {
        let long = if q.long {
            " AND foreground_ms >= 60000"
        } else {
            ""
        };
        let sql = format!(
            "SELECT id FROM pages INDEXED BY pages_last
             WHERE last_seen >= ? AND last_seen < ?{long} ORDER BY last_seen DESC"
        );
        let mut ids = Vec::new();
        let mut stmt = self.db.prepare_cached(&sql)?;
        let mut rows = stmt.query([q.after.unwrap_or(i64::MIN), q.before.unwrap_or(i64::MAX)])?;
        while ids.len() < limit
            && let Some(r) = rows.next()?
        {
            let id = r.get(0)?;
            if site.is_none_or(|s| s.contains(&id)) {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    fn rows(&self, ids: &[i64]) -> R<HashMap<i64, Row>> {
        self.db
            .prepare(&format!(
                "SELECT id, url, title, site, last_seen, foreground_ms, scroll_y
                 FROM pages WHERE id IN ({})",
                list(ids)
            ))?
            .query_map([], |r| row(r).map(|x| (x.id, x)))?
            .collect()
    }

    /// The newest matches by row, then older ones that were seen again recently.
    fn candidates(&self, m: &str, allowed: Option<&HashSet<i64>>) -> R<Vec<i64>> {
        let mut again = self.newest(&Query::default(), allowed, MAX_REVISITED)?;
        again.sort_unstable();
        let mut ids = Vec::new();
        let mut stmt = self.db.prepare_cached(
            "SELECT rowid FROM page_text WHERE page_text MATCH ? ORDER BY rowid DESC",
        )?;
        let mut rows = stmt.query([m])?;
        while let Some(r) = rows.next()? {
            let id = r.get(0)?;
            if ids.len() < MAX_SCORED {
                if allowed.is_none_or(|a| a.contains(&id)) {
                    ids.push(id);
                }
            } else if again.first().is_none_or(|oldest| id < *oldest) {
                break;
            } else if again.binary_search(&id).is_ok() {
                ids.push(id);
            }
        }
        Ok(ids)
    }

    fn match_rows(
        &self,
        m: &str,
        allowed: Option<&HashSet<i64>>,
        limit: usize,
        now: i64,
    ) -> R<Vec<(Row, String)>> {
        // Score only recent matches: scoring reads each page's entry, which is too slow for a word on most pages.
        let ids = self.candidates(m, allowed)?;
        if ids.is_empty() {
            return Ok(vec![]);
        }
        let mut pages = self.rows(&ids)?;
        let ranked = format!(
            "SELECT rowid, bm25(page_text, 5.0, 1.0)
             FROM page_text WHERE page_text MATCH ? AND {}",
            within(&ids)
        );
        let mut rows: Vec<(f64, Row)> = Vec::with_capacity(ids.len());
        let mut stmt = self.db.prepare(&ranked)?;
        let mut scores = stmt.query([m])?;
        while let Some(r) = scores.next()? {
            let Some(x) = pages.remove(&r.get(0)?) else {
                continue;
            };
            let rank: f64 = r.get(1)?;
            let recency =
                1.0 / (1.0 + (now.saturating_sub(x.last_seen)).max(0) as f64 / 86_400_000.0 / 14.0);
            let read = (x.foreground_ms as f64 / 120_000.0).min(1.0);
            rows.push((-rank * (1.0 + 0.6 * recency + 0.4 * read), x));
        }
        rows.sort_by(|a, b| b.0.total_cmp(&a.0));
        rows.truncate(limit);
        let shown: Vec<i64> = rows.iter().map(|r| r.1.id).collect();
        let snippets = format!(
            "SELECT rowid, snippet(page_text, 1, char(1), char(2), '…', 18)
             FROM page_text WHERE page_text MATCH ? AND {}",
            within(&shown)
        );
        let snips: HashMap<i64, String> = self
            .db
            .prepare(&snippets)?
            .query_map([m], |r| {
                let text = r.get::<_, String>(1)?;
                Ok((r.get(0)?, SPACE.replace_all(&text, " ").into_owned()))
            })?
            .collect::<R<_>>()?;
        Ok(rows
            .into_iter()
            .map(|(_, r)| {
                let s = snips.get(&r.id).cloned().unwrap_or_default();
                (r, s)
            })
            .collect())
    }
}

/// Folded letters which can match part of a word in the word list.
fn part(letters: &str) -> Option<String> {
    let p = fold(letters);
    let n = p.encode_utf16().count();
    ((3..=32).contains(&n) && LETTERS.is_match(&p)).then_some(p)
}

fn list(ids: &[i64]) -> String {
    let ids: Vec<String> = ids.iter().map(i64::to_string).collect();
    ids.join(",")
}

/// Limit a MATCH to these pages. Restarting FTS for every id in an IN list
/// repeats prefix expansion. Keep one cursor on the range and test the ids
/// after MATCH. Unary + prevents SQLite using IN as a cursor constraint.
fn within(ids: &[i64]) -> String {
    let first = ids.iter().min().copied().unwrap_or(0);
    let last = ids.iter().max().copied().unwrap_or(0);
    format!(
        "rowid BETWEEN {first} AND {last} AND +rowid IN ({})",
        list(ids)
    )
}

fn row(r: &rusqlite::Row) -> R<Row> {
    Ok(Row {
        id: r.get(0)?,
        url: r.get(1)?,
        title: r.get(2)?,
        site: r.get(3)?,
        last_seen: r.get(4)?,
        foreground_ms: r.get(5)?,
        scroll_y: r.get(6)?,
    })
}
