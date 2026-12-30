// SPDX-License-Identifier: MPL-2.0
//! Local full-text search. The renderer must treat every hit and snippet as plain text.

use super::Store;
use regex::Regex;
use rusqlite::{Result as R, params, params_from_iter, types::Value};
use serde::Serialize;
use std::{collections::HashSet, sync::LazyLock};
use unicode_normalization::UnicodeNormalization;

const MAX_SCORED: usize = 500;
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

fn parse_query(text: &str) -> Query {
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
            Some((k, _)) if k == "long" => q.long = true,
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
    fn completions(&self, letters: &str, anywhere: bool) -> R<Vec<String>> {
        let p = fold(letters);
        let n = p.encode_utf16().count();
        if !(3..=32).contains(&n) || !LETTERS.is_match(&p) {
            return Ok(vec![]);
        }
        let (sql, a, b) = if anywhere {
            (
                "SELECT word FROM words WHERE word LIKE ? ESCAPE '\\' AND word != ? ORDER BY pages DESC, word LIMIT ?",
                format!("%{p}%"),
                p.clone(),
            )
        } else {
            (
                "SELECT word FROM words WHERE word > ? AND word < ? ORDER BY pages DESC, word LIMIT ?",
                p.clone(),
                format!("{p}\u{10FFFF}"),
            )
        };
        self.db
            .prepare_cached(sql)?
            .query_map(params![a, b, MAX_COMPLETIONS as i64], |r| r.get(0))?
            .collect()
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

    /// Search by text, site:host, after:YYYY-MM-DD, before:YYYY-MM-DD or long:.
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
        let q = parse_query(query);
        let (mut cond, mut args) = (String::new(), Vec::<Value>::new());
        if let Some(s) = &q.site {
            // Quickly discard unrelated URLs. Check the full hostname at a label
            // boundary so a match in a path, query or longer domain cannot pass.
            let Some(scope) = crate::web::domain(s) else {
                return Ok(vec![]);
            };
            cond += " AND (p.site = ? OR (instr(p.url, ?) > 0 AND wayfinch_has_host(p.url, ?)))";
            args.extend([scope.clone().into(), scope.clone().into(), scope.into()]);
        }
        if let Some(t) = q.after {
            cond += " AND p.last_seen >= ?";
            args.push(t.into());
        }
        if let Some(t) = q.before {
            cond += " AND p.last_seen < ?";
            args.push(t.into());
        }
        if q.long {
            cond += " AND p.foreground_ms >= 60000";
        }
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
            let mut a = args;
            a.push((limit as i64).into());
            let sql = format!(
                "SELECT p.id, p.url, p.title, p.site, p.last_seen, p.foreground_ms, p.scroll_y
                 FROM pages p WHERE 1{cond} ORDER BY p.last_seen DESC LIMIT ?"
            );
            let rows: Vec<Row> = self
                .db
                .prepare_cached(&sql)?
                .query_map(params_from_iter(a), row)?
                .collect::<R<_>>()?;
            return rows
                .into_iter()
                .map(|r| self.finish(r, String::new()))
                .collect();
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
                let c = self.completions(t, false)?;
                any(t, &self.missed_by(t, c)?)
            } else {
                format!("\"{t}\"")
            });
        }
        let hits = self.match_rows(&parts.join(" AND "), &cond, &args, limit, now)?;
        if !hits.is_empty() {
            return hits.into_iter().map(|(r, s)| self.finish(r, s)).collect();
        }
        // Nothing: the letters may be the middle or the end of a word.
        let (mut widened, mut parts) = (false, Vec::new());
        for (i, t) in tokens.iter().enumerate() {
            let w = if i < 4 {
                let c = self.completions(t, true)?;
                self.missed_by(t, c)?
            } else {
                vec![]
            };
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
        self.match_rows(&parts.join(" AND "), &cond, &args, limit, now)?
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

    fn match_rows(
        &self,
        m: &str,
        cond: &str,
        args: &[Value],
        limit: usize,
        now: i64,
    ) -> R<Vec<(Row, String)>> {
        // Score only the newest matches: scoring reads each page's entry, which is too slow for a word on most pages.
        let join = if cond.is_empty() {
            ""
        } else {
            "CROSS JOIN pages p ON p.id = page_text.rowid"
        };
        let mut a: Vec<Value> = vec![m.to_owned().into()];
        a.extend_from_slice(args);
        let candidates = format!(
            "SELECT page_text.rowid FROM page_text {join} WHERE page_text MATCH ?{cond}
             ORDER BY page_text.rowid DESC LIMIT {MAX_SCORED}"
        );
        let ids: Vec<i64> = self
            .db
            .prepare_cached(&candidates)?
            .query_map(params_from_iter(a), |r| r.get(0))?
            .collect::<R<_>>()?;
        let Some(oldest) = ids.last() else {
            return Ok(vec![]);
        };
        let mut a: Vec<Value> = vec![m.to_owned().into(), (*oldest).into()];
        a.extend_from_slice(args);
        let ranked = format!(
            "SELECT p.id, p.url, p.title, p.site, p.last_seen, p.foreground_ms, p.scroll_y,
                    bm25(page_text, 5.0, 1.0)
             FROM page_text CROSS JOIN pages p ON p.id = page_text.rowid
             WHERE page_text MATCH ? AND page_text.rowid >= ?{cond}"
        );
        let mut rows: Vec<(f64, Row)> = self
            .db
            .prepare_cached(&ranked)?
            .query_map(params_from_iter(a), |r| {
                let x = row(r)?;
                let rank: f64 = r.get(7)?;
                let recency = 1.0
                    / (1.0 + (now.saturating_sub(x.last_seen)).max(0) as f64 / 86_400_000.0 / 14.0);
                let read = (x.foreground_ms as f64 / 120_000.0).min(1.0);
                Ok((-rank * (1.0 + 0.6 * recency + 0.4 * read), x))
            })?
            .collect::<R<_>>()?;
        rows.sort_by(|a, b| b.0.total_cmp(&a.0));
        rows.truncate(limit);
        let list = rows
            .iter()
            .map(|r| r.1.id.to_string())
            .collect::<Vec<_>>()
            .join(",");
        // Restarting FTS for every id in an IN list repeats prefix expansion.
        // For unfiltered searches the range contains at most MAX_SCORED matches.
        // Keep that range on the FTS cursor and test the selected integer ids
        // after MATCH. Unary + prevents SQLite using IN as a cursor constraint.
        // With filters the range may contain many unrelated matches, so retain
        // direct lookups there and for a single selection.
        let selected = if cond.is_empty() && rows.len() > 1 {
            format!("rowid >= {oldest} AND +rowid IN ({list})")
        } else {
            format!("rowid IN ({list})")
        };
        let snippets = format!(
            "SELECT rowid, snippet(page_text, 1, char(1), char(2), '…', 18)
             FROM page_text WHERE page_text MATCH ? AND {selected}"
        );
        let snips: std::collections::HashMap<i64, String> = self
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
