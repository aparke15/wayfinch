-- SPDX-License-Identifier: MPL-2.0
CREATE TABLE pages (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL UNIQUE,
  site TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  visit_count INTEGER NOT NULL DEFAULT 0,
  foreground_ms INTEGER NOT NULL DEFAULT 0,
  text_bytes INTEGER NOT NULL DEFAULT 0,
  text_hash TEXT NOT NULL DEFAULT '',
  captured_at INTEGER NOT NULL DEFAULT 0,
  scroll_y INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX pages_site ON pages(site);
CREATE INDEX pages_last ON pages(last_seen);
CREATE INDEX pages_trim ON pages(captured_at) WHERE text_bytes>0;
CREATE VIRTUAL TABLE page_text USING fts5(title, body, tokenize = 'porter unicode61 remove_diacritics 2', prefix = '2 3 4');
CREATE TABLE visits (
  id INTEGER PRIMARY KEY,
  page_id INTEGER NOT NULL REFERENCES pages(id),
  time INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  tab_id TEXT NOT NULL,
  from_visit INTEGER,
  trail_id INTEGER NOT NULL
);
CREATE INDEX visits_page ON visits(page_id);
CREATE INDEX visits_trail ON visits(trail_id, time);
CREATE INDEX visits_time ON visits(time);
CREATE INDEX visits_parent ON visits(from_visit);
CREATE TABLE closed_tabs (
  id INTEGER PRIMARY KEY,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  favicon TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  nav TEXT,
  scroll_y INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER NOT NULL,
  reopened_at INTEGER
);
CREATE INDEX closed_url ON closed_tabs(url);
CREATE INDEX closed_time ON closed_tabs(closed_at);
CREATE TABLE words (word TEXT PRIMARY KEY, pages INTEGER NOT NULL) WITHOUT ROWID;
PRAGMA user_version = 2;
