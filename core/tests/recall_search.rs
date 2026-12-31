// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "recall")]
//! Ranking, snippets and filters. Every page is fictional.
use std::io;
use wayfinch_core::recall::{Capture, Consent, Hit, Key, KeySlot, Page, Recorder, Rules};

const NOW: i64 = 1_767_225_600_000; // 2026-01-01T00:00:00Z
const DAY: i64 = 86_400_000;

#[derive(Default)]
struct Slot(Option<Key>);
impl KeySlot for Slot {
    fn load(&self) -> io::Result<Option<Key>> {
        Ok(self.0.clone())
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        self.0 = Some(Key::new(*key));
        Ok(())
    }
}

struct Index {
    _dir: tempfile::TempDir,
    recorder: Recorder,
    visits: i64,
}

impl Index {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let consent = Consent::Reviewed(Rules::new("", "").unwrap());
        let path = dir.path().join("recall.db");
        let recorder = Recorder::start(&path, &mut Slot::default(), consent);
        Self {
            _dir: dir,
            recorder: recorder.unwrap().unwrap(),
            visits: 0,
        }
    }

    fn add(&mut self, url: &str, title: &str, text: &str, age_days: i64, foreground_ms: i64) {
        self.visits += 1;
        let page = Page {
            document: 1,
            url,
            private: false,
            password_field: false,
            locked: false,
            idle_ms: 0,
        };
        let sample = Capture {
            document: 1,
            reported_url: url,
            visit: self.visits,
            from_visit: None,
            tab: "tab",
            time_ms: NOW - age_days * DAY,
            foreground_ms,
            title,
            text,
            scroll_y: 0,
        };
        self.recorder.capture(page, sample).unwrap();
    }

    fn search(&mut self, query: &str, limit: usize) -> Vec<Hit> {
        self.recorder.reader().search(query, limit, NOW).unwrap()
    }

    fn titles(&mut self, query: &str) -> Vec<String> {
        self.search(query, 500)
            .into_iter()
            .map(|h| h.title)
            .collect()
    }
}

#[test]
fn ranking_prefers_titles_then_recent_then_longer_reads() {
    let mut index = Index::new();
    let filler = "Notes about the harbour and the weather that week.";
    let body = format!("{filler} One heron stood there.");
    // Filler pages keep the word uncommon, as BM25 expects.
    for i in 0..20 {
        index.add(
            &format!("https://filler.example/{i}"),
            "Log",
            filler,
            9,
            5000,
        );
    }
    index.add("https://a.example/old", "Old", &body, 300, 5000);
    index.add("https://a.example/new", "New", &body, 1, 5000);
    index.add("https://a.example/read", "Red", &body, 1, 120_000);
    index.add("https://a.example/title", "Heron", filler, 300, 5000);
    assert_eq!(index.titles("heron"), ["Heron", "Red", "New", "Old"]);
    // A filter narrows the list without reordering it.
    assert_eq!(index.titles("heron after:2025-12-01"), ["Red", "New"]);
    assert_eq!(index.titles("heron site:a.example")[0], "Heron");
}

#[test]
fn an_old_page_seen_again_competes_with_newer_matches() {
    let mut index = Index::new();
    let old = "https://recipes.example/first";
    index.add(old, "Harvest soup", "A harvest recipe.", 400, 5000);
    for i in 0..620 {
        let url = format!("https://news.example/{i}");
        index.add(
            &url,
            "News",
            "The harvest was reported again today.",
            300 - i / 3,
            5000,
        );
    }
    // 500 newer pages match, so a page last seen long ago is not scored.
    assert_ne!(index.search("harvest", 1)[0].url, old);
    index.add(old, "Harvest soup", "A harvest recipe.", 0, 5000);
    let hits = index.search("harvest", 20);
    assert_eq!(hits[0].url, old);
    assert_eq!(hits[0].snippet, "A \u{1}harvest\u{2} recipe.");
    assert_eq!(index.search("harvest after:2025-12-31", 20)[0].url, old);
}

#[test]
fn snippets_show_plain_text_around_the_match() {
    let mut index = Index::new();
    let far = "Tide tables filled the page.\n\n ".repeat(200);
    let text = format!("{far}Then a <b>Café</b>\t\n opened & closed. {far}");
    index.add("https://a.example/", "Quay", &text, 1, 5000);
    index.add(
        "https://b.example/",
        "Café list",
        "Nothing else here.",
        1,
        5000,
    );
    for query in [
        "cafe",
        "caf",
        "CAFÉ",
        "cafe site:a.example",
        "cafe after:2025-01-01",
    ] {
        let hits = index.search(query, 20);
        let hit = hits.iter().find(|h| h.title == "Quay").unwrap();
        assert!(
            hit.snippet
                .contains("a <b>\u{1}Café\u{2}</b> opened & closed."),
            "{query}: {:?}",
            hit.snippet
        );
        assert!(hit.snippet.starts_with('…') && hit.snippet.ends_with('…'));
        assert!(hit.snippet.len() < 200 && !hit.snippet.contains(['\n', '\t']));
    }
    // A match in the title alone still shows the start of the page, unmarked.
    let hits = index.search("list", 20);
    assert_eq!(hits[0].snippet, "Nothing else here.");
    // Letters from the middle of a word mark the whole word.
    assert!(
        index.search("pened", 20)[0]
            .snippet
            .contains("\u{1}opened\u{2}")
    );
}

#[test]
fn filters_agree_with_checking_every_page() {
    let mut index = Index::new();
    let hosts = [
        "one.example",
        "docs.one.example",
        "deep.docs.one.example",
        "notone.example",
        "shop.co.uk",
        "www.shop.co.uk",
        "other.co.uk",
        "192.0.2.7",
        "one.example.net",
    ];
    let words = ["amber", "basil", "cedar"];
    let mut pages = Vec::new();
    for i in 0..270 {
        let host = hosts[i % hosts.len()];
        // Addresses that mention another site must not match its filter.
        let url = format!("https://{host}/{i}?from=docs.one.example");
        let text = format!("{} and {}", words[i % 2], words[i % 5 % 3]);
        let age = (i * 37 % 400) as i64;
        index.add(&url, "Page", &text, age, 5000);
        pages.push((url, host, text, NOW - age * DAY));
    }
    let sites = [
        None,
        Some("one.example"),
        Some("docs.one.example"),
        Some("shop.co.uk"),
        Some("www.shop.co.uk"),
        Some("co.uk"),
        Some("uk"),
        Some("192.0.2.7"),
        Some("absent.example"),
    ];
    let dates = [
        ("", i64::MIN, i64::MAX),
        ("after:2025-10-03", NOW - 90 * DAY, i64::MAX),
        ("before:2025-10-03", i64::MIN, NOW - 89 * DAY),
        (
            "after:2025-06-16 before:2025-10-03",
            NOW - 199 * DAY,
            NOW - 89 * DAY,
        ),
    ];
    for site in sites {
        for (range, from, to) in dates {
            for word in ["", "amber", "amb", "basil", "asil", "absentword"] {
                // The query drops www. from a site.
                let scope = site.map(|s| s.trim_start_matches("www."));
                let mut expected: Vec<&str> = pages
                    .iter()
                    .filter(|(_, host, text, time)| {
                        scope.is_none_or(|s| *host == s || host.ends_with(&format!(".{s}")))
                            && (from..to).contains(time)
                            && text.contains(word)
                    })
                    .map(|p| p.0.as_str())
                    .collect();
                let filter = site.map(|s| format!("site:{s}")).unwrap_or_default();
                let query = format!("{word} {filter} {range}");
                let hits = index.search(&query, 500);
                let mut found: Vec<&str> = hits.iter().map(|h| h.url.as_str()).collect();
                if word.is_empty() {
                    assert!(hits.is_sorted_by(|a, b| a.last_seen >= b.last_seen));
                }
                found.sort_unstable();
                expected.sort_unstable();
                assert_eq!(found, expected, "{query}");
            }
        }
    }
}

#[test]
fn the_long_filter_needs_a_host_that_reports_whole_visits() {
    let mut index = Index::new();
    index.add(
        "https://a.example/",
        "Long read",
        "A long story.",
        1,
        90_000,
    );
    index.add("https://b.example/", "Glance", "A short story.", 1, 5000);
    // Off by default: the text is an ordinary word.
    assert_eq!(index.titles("story long:"), ["Long read"]);
    assert!(index.titles("short long:").is_empty());
    index.add("https://c.example/", "Quick", "Along story.", 1, 90_000);
    index.recorder.reader().enable_long_filter();
    let mut titles = index.titles("story long:");
    titles.sort();
    assert_eq!(titles, ["Long read", "Quick"]);
    assert_eq!(index.titles("long:").len(), 2);
    assert_eq!(index.titles("story long: site:a.example"), ["Long read"]);
}
