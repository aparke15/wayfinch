// SPDX-License-Identifier: MPL-2.0
use std::{fs, io, path::Path};
use wayfinch_core::recall::{
    Capture, Consent, DEFAULT_SENSITIVE, Error, Key, KeySlot, MAX_TEXT_BYTES,
    Outcome::{Indexed, Skipped, Unchanged},
    Page, Recorder, Rules, Skip, Store,
};

const URL: &str = "https://blog.example.org/bread";
const NOW: i64 = 1_735_689_600_000; // 2025-01-01T00:00:00Z

#[derive(Default)]
struct Slot {
    key: Option<Key>,
    installs: usize,
    corrupt: bool,
}

impl KeySlot for Slot {
    fn load(&self) -> io::Result<Option<Key>> {
        Ok(self.key.as_ref().map(|key| {
            let mut k = key.clone();
            if self.corrupt {
                k[0] ^= 1;
            }
            k
        }))
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        assert!(self.key.is_none());
        self.installs += 1;
        self.key = Some(Key::new(*key));
        Ok(())
    }
}

fn reviewed() -> Consent {
    Consent::Reviewed(Rules::new(DEFAULT_SENSITIVE, "skip.example").unwrap())
}
fn start(path: &Path, slot: &mut Slot) -> Recorder {
    Recorder::start(path, slot, reviewed()).unwrap().unwrap()
}
fn profile() -> (tempfile::TempDir, Slot, Recorder) {
    let dir = tempfile::tempdir().unwrap();
    let mut slot = Slot::default();
    let writer = start(&dir.path().join("recall.db"), &mut slot);
    (dir, slot, writer)
}
fn page(url: &str) -> Page<'_> {
    Page {
        document: 72,
        url,
        private: false,
        password_field: false,
        locked: false,
        idle_ms: 0,
    }
}
fn sample(url: &str) -> Capture<'_> {
    Capture {
        document: 72,
        reported_url: url,
        visit: 1,
        from_visit: None,
        tab: "tab-A",
        time_ms: NOW,
        foreground_ms: 5000,
        title: "Bake bread",
        text: "Try autolyse with café flour.",
        scroll_y: 57,
    }
}
fn count(rec: &mut Recorder, q: &str) -> usize {
    rec.reader().search(q, 20, NOW).unwrap().len()
}

#[test]
fn disabled_or_unreviewed_does_not_even_request_a_key() {
    struct Off;
    impl KeySlot for Off {
        fn load(&self) -> io::Result<Option<Key>> {
            panic!("unexpected key read")
        }
        fn install_new(&mut self, _: &[u8; 32]) -> io::Result<()> {
            panic!("unexpected key write")
        }
    }
    let dir = tempfile::tempdir().unwrap();
    for consent in [Consent::default(), Consent::AwaitingReview] {
        assert!(
            Recorder::start(&dir.path().join("recall.db"), &mut Off, consent)
                .unwrap()
                .is_none()
        );
    }
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
}

#[test]
fn locked_keystore_cannot_trigger_key_regeneration() {
    struct Locked;
    impl KeySlot for Locked {
        fn load(&self) -> io::Result<Option<Key>> {
            Err(io::ErrorKind::PermissionDenied.into())
        }
        fn install_new(&mut self, _: &[u8; 32]) -> io::Result<()> {
            panic!("a failed key read must not be treated as an empty slot")
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    for exists in [false, true] {
        if exists {
            drop(start(&path, &mut Slot::default()));
        }
        let before = fs::read(&path).ok();
        assert!(matches!(
            Recorder::start(&path, &mut Locked, reviewed()),
            Err(Error::Io(_))
        ));
        assert_eq!(fs::read(&path).ok(), before);
    }
}

#[test]
fn wraps_and_reads_back_before_creating_any_database() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recall.db");
    let mut slot = Slot {
        corrupt: true,
        ..Default::default()
    };
    assert!(matches!(
        Recorder::start(&path, &mut slot, reviewed()),
        Err(Error::UnverifiedKey)
    ));
    assert!(!path.exists());
    slot.corrupt = false;
    drop(start(&path, &mut slot));
    assert_eq!(slot.installs, 1);
    let mut empty = Slot::default();
    assert!(matches!(
        Recorder::start(&path, &mut empty, reviewed()),
        Err(Error::MissingKey)
    ));
    assert_eq!(empty.installs, 0);
}

#[test]
fn encrypted_index_reopens_with_the_same_key_only() {
    let (dir, mut slot, mut rec) = profile();
    let path = dir.path().join("recall.db");
    assert_eq!(rec.capture(page(URL), sample(URL)).unwrap(), Indexed);
    for entry in dir.path().read_dir().unwrap() {
        let bytes = fs::read(entry.unwrap().path()).unwrap();
        for marker in ["SQLite format 3", URL, "Bake bread", "autolyse"] {
            assert!(
                !bytes
                    .windows(marker.len())
                    .any(|bytes| bytes == marker.as_bytes())
            );
        }
    }
    drop(rec);
    let original = fs::read(&path).unwrap();
    let mut wrong = slot.key.clone().unwrap();
    wrong[9] ^= 0x81;
    assert!(matches!(
        Store::open_reader(&path, &wrong),
        Err(Error::Unreadable)
    ));
    assert_eq!(original, fs::read(&path).unwrap());
    let mut reader = Store::open_reader(&path, slot.key.as_ref().unwrap()).unwrap();
    for q in [
        "autolys",
        "tolyse",
        "cafe",
        "CAFÉ",
        "after:2025-01-01 before:2025-01-01 site:example.org",
    ] {
        assert_eq!(reader.search(q, 20, NOW).unwrap().len(), 1, "{q}");
    }
    assert!(reader.search("bread", 0, NOW).unwrap().is_empty());
    drop(reader);
    let mut rec = start(&path, &mut slot);
    assert_eq!(count(&mut rec, "bread"), 1);
    assert_eq!(slot.installs, 1);
}

#[test]
fn default_rules_and_user_patterns_are_label_and_path_aware() {
    let mut rules = Rules::new(
        DEFAULT_SENSITIVE,
        "example.org/private\n*.deny.example\nusual.example",
    )
    .unwrap();
    for url in [
        "https://mail.google.com/",
        "https://PORTAL.mychart.health.example/",
        "https://mychart.hospital.example/",
        "https://login.live.com./",
        "https://www.cvs.com/%70harmacy",
    ] {
        assert_eq!(rules.check(url), Err(Skip::Sensitive), "{url}");
    }
    for url in [
        "https://docs.example.org/PRIVATE/data",
        "https://x.y.deny.example/",
        "https://usual.example:8443",
    ] {
        assert_eq!(rules.check(url), Err(Skip::Excluded));
    }
    for url in [
        URL,
        "https://notusual.example/",
        "https://mychase.com/",
        "https://cvs.com/recipes",
    ] {
        assert!(rules.check(url).is_ok(), "{url}");
    }
    rules.exclude_page(URL).unwrap();
    assert_eq!(rules.check(&format!("{URL}#part")), Err(Skip::Excluded));
    assert!(rules.check(&format!("{URL}?other")).is_ok());
    for url in [
        "file:///tmp/file",
        "https://first:last@example.org",
        "data:text/plain,abc",
        "https:///missing.example/",
    ] {
        assert_eq!(rules.check(url), Err(Skip::InvalidUrl));
    }
    for rule in [
        "wrong host",
        "*",
        "mail@example.org",
        "https://site.example:8080",
        "x.example/foo?key=1",
    ] {
        if rule == "*" {
            assert_eq!(
                Rules::new("", rule).unwrap().check(URL),
                Err(Skip::Excluded)
            );
        } else {
            assert!(Rules::new("", rule).is_err(), "{rule}");
        }
    }
}

#[test]
fn refusals_leave_no_visits_or_indexed_text() {
    let (_dir, _slot, mut rec) = profile();
    let p = page(URL);
    let s = sample(URL);
    for (context, extract, expected) in [
        (Page { private: true, ..p }, s, Skip::Private),
        (
            Page {
                password_field: true,
                ..p
            },
            s,
            Skip::Password,
        ),
        (Page { locked: true, ..p }, s, Skip::Inactive),
        (
            Page {
                idle_ms: 120_000,
                ..p
            },
            s,
            Skip::Inactive,
        ),
        (Page { document: 73, ..p }, s, Skip::StaleDocument),
        (
            p,
            Capture {
                reported_url: "https://other.example/",
                ..s
            },
            Skip::StaleDocument,
        ),
        (
            p,
            Capture {
                foreground_ms: 4999,
                ..s
            },
            Skip::TooBrief,
        ),
        (
            page("https://skip.example/"),
            sample("https://skip.example/"),
            Skip::Excluded,
        ),
        (
            page("https://mail.google.com/"),
            sample("https://mail.google.com/"),
            Skip::Sensitive,
        ),
        (page("about:blank"), sample("about:blank"), Skip::InvalidUrl),
    ] {
        assert_eq!(rec.capture(context, extract).unwrap(), Skipped(expected));
    }
    assert_eq!(count(&mut rec, ""), 0);
    assert_eq!(count(&mut rec, "autolys"), 0);
    assert_eq!(rec.text_bytes(), 0);
}

#[test]
fn revisiting_updates_the_same_index_without_double_counting() {
    let (_dir, _slot, mut rec) = profile();
    let p = page(URL);
    let s = sample(URL);
    assert_eq!(rec.capture(p, s).unwrap(), Indexed);
    assert_eq!(rec.capture(p, s).unwrap(), Unchanged);
    let second = Capture {
        title: "Fermented starter",
        foreground_ms: 60000,
        time_ms: NOW + 1,
        ..s
    };
    assert_eq!(rec.capture(p, second).unwrap(), Indexed);
    assert_eq!(count(&mut rec, "bake"), 0);
    assert_eq!(count(&mut rec, "fermented long:"), 0);
    rec.reader().enable_long_filter();
    assert_eq!(count(&mut rec, "fermented long:"), 1);
    let third = Capture {
        text: "Use a warm kitchen",
        time_ms: NOW + 2,
        scroll_y: 31,
        ..second
    };
    assert_eq!(rec.capture(p, third).unwrap(), Indexed);
    assert_eq!(count(&mut rec, "autolys"), 0);
    assert_eq!(rec.text_bytes(), third.text.len() as u64);
    let hit = rec
        .reader()
        .search("kitchen", 20, NOW)
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(hit.foreground_ms, 60000);
    assert_eq!(hit.scroll_y, 31);
    assert!(hit.snippet.contains("\u{1}kitchen\u{2}"));
    assert_eq!(rec.reader().trail(1).unwrap().len(), 1);
    assert!(matches!(rec.capture(p, s), Err(Error::Visit)));
    assert!(matches!(
        rec.capture(
            p,
            Capture {
                tab: "other",
                ..third
            }
        ),
        Err(Error::Visit)
    ));
    assert_eq!(rec.reader().body(URL).unwrap().as_deref(), Some(third.text));
}

#[test]
fn close_reopen_and_forget_use_the_same_visit_trail() {
    let (_dir, _slot, mut rec) = profile();
    let next = "https://notes.example/baking";
    rec.capture(page(URL), sample(URL)).unwrap();
    rec.capture(
        page(next),
        Capture {
            visit: 2,
            from_visit: Some(1),
            time_ms: NOW + 1,
            ..sample(next)
        },
    )
    .unwrap();
    let trail = rec.reader().trail(2).unwrap();
    assert_eq!(trail.len(), 2);
    assert_eq!(trail[1].from, Some(1));
    assert_eq!(trail[0].url, URL);
    assert!(
        rec.close_tab(
            Page {
                private: true,
                ..page(URL)
            },
            1,
            NOW
        )
        .unwrap()
        .is_none()
    );
    assert!(rec.close_tab(page(next), 1, NOW + 1).unwrap().is_none());
    let closed = rec.close_tab(page(URL), 1, NOW + 2).unwrap().unwrap();
    let hit = rec
        .reader()
        .search("bread site:example.org", 20, NOW)
        .unwrap()
        .pop()
        .unwrap();
    assert_eq!(hit.closed_id, Some(closed));
    assert_eq!(rec.reader().closed(closed).unwrap().unwrap().scroll_y, 57);
    assert!(!rec.mark_reopened(closed, NOW).unwrap());
    assert!(rec.mark_reopened(closed, NOW + 3).unwrap());
    assert!(!rec.mark_reopened(closed, NOW + 4).unwrap());
    assert!(rec.reader().closed(closed).unwrap().is_none());
    let another = rec.close_tab(page(URL), 1, NOW + 6).unwrap().unwrap();
    assert_eq!(
        rec.replace_rules(Rules::new(DEFAULT_SENSITIVE, "example.org").unwrap())
            .unwrap(),
        1
    );
    assert_eq!(
        rec.capture(page(URL), sample(URL)).unwrap(),
        Skipped(Skip::Excluded)
    );
    assert!(rec.reader().closed(another).unwrap().is_none());
    assert!(rec.reader().body(URL).unwrap().is_none());
    assert!(rec.reader().trail(1).unwrap().is_empty());
    let survivor = rec.reader().trail(2).unwrap();
    assert_eq!(survivor.len(), 1);
    assert_eq!(survivor[0].from, None);
    assert_eq!(count(&mut rec, "tolyse"), 1);
    rec.clear().unwrap();
    assert!(rec.reader().trail(2).unwrap().is_empty());
    assert_eq!(count(&mut rec, "tolyse"), 0);
    assert_eq!(rec.text_bytes(), 0);
}

#[test]
fn a_password_field_removes_old_captures_but_private_visits_cannot_change_them() {
    let (_dir, _slot, mut rec) = profile();
    rec.capture(page(URL), sample(URL)).unwrap();
    let p = Page {
        password_field: true,
        ..page(URL)
    };
    assert_eq!(
        rec.capture(Page { private: true, ..p }, sample(URL))
            .unwrap(),
        Skipped(Skip::Private)
    );
    assert_eq!(count(&mut rec, ""), 1);
    assert_eq!(
        rec.capture(p, sample(URL)).unwrap(),
        Skipped(Skip::Password)
    );
    assert_eq!(count(&mut rec, ""), 0);
    assert_eq!(count(&mut rec, "autolys"), 0);
    assert_eq!(rec.text_bytes(), 0);
}

#[test]
fn unicode_safe_truncation_and_oldest_first_trimming_keep_visits() {
    let (_dir, _slot, mut rec) = profile();
    let body = format!("{}🌺", "a".repeat(MAX_TEXT_BYTES - 1));
    rec.capture(
        page(URL),
        Capture {
            text: &body,
            ..sample(URL)
        },
    )
    .unwrap();
    assert_eq!(
        rec.reader().body(URL).unwrap().unwrap().len(),
        MAX_TEXT_BYTES - 1
    );
    let other = "https://else.example/";
    rec.capture(
        page(other),
        Capture {
            visit: 2,
            time_ms: NOW + 1,
            ..sample(other)
        },
    )
    .unwrap();
    rec.set_text_budget(100).unwrap();
    assert!(rec.reader().body(URL).unwrap().is_none());
    assert!(rec.reader().body(other).unwrap().is_some());
    assert_eq!(count(&mut rec, ""), 2);
    assert_eq!(count(&mut rec, "autolys"), 1);
    rec.set_text_budget(0).unwrap();
    assert_eq!(rec.text_bytes(), 0);
    assert_eq!(count(&mut rec, ""), 2);
    assert_eq!(count(&mut rec, "autolys"), 0);
    rec.capture(
        page(other),
        Capture {
            visit: 2,
            time_ms: NOW + 2,
            ..sample(other)
        },
    )
    .unwrap();
    assert_eq!(rec.text_bytes(), 0);
    assert_eq!(count(&mut rec, "autolys"), 0);
}

#[test]
fn site_filters_reject_substrings_and_date_bounds_are_inclusive() {
    let (_dir, _slot, mut rec) = profile();
    for (i, url) in [
        URL,
        "https://notexample.org/",
        "https://other.example/path://sub.example.org/",
        "https://more.blog.example.org:8443/",
    ]
    .into_iter()
    .enumerate()
    {
        rec.capture(
            page(url),
            Capture {
                visit: i as i64 + 1,
                ..sample(url)
            },
        )
        .unwrap();
    }
    assert_eq!(count(&mut rec, "site:example.org"), 2);
    assert_eq!(count(&mut rec, "site:blog.example.org"), 2);
    assert_eq!(count(&mut rec, "site:example.org.evil"), 0);
    assert_eq!(count(&mut rec, "site:%"), 0);
    assert_eq!(
        count(
            &mut rec,
            "site:blog.example.org after:2025-01-01 before:2025-01-01"
        ),
        2
    );
    assert_eq!(count(&mut rec, "after:2025-01-02"), 0);
    assert_eq!(count(&mut rec, "before:2024-12-31"), 0);
    assert_eq!(count(&mut rec, "after:999999999999999-02-28"), 4);
    assert_eq!(count(&mut rec, "before:2024-02-31"), 4);
    assert!(rec.reader().search(&"a".repeat(2049), 20, NOW).is_err());
    assert!(rec.reader().search("bad\0input", 20, NOW).is_err());
    assert_eq!(rec.forget_site("example.org").unwrap(), 2);
    assert_eq!(count(&mut rec, ""), 2);
}

#[test]
fn snippet_range_and_filtered_lookups_return_the_same_ranked_pages() {
    let (_dir, _slot, mut rec) = profile();
    for visit in 1..=520 {
        let site = if visit % 17 == 0 { "rare" } else { "common" };
        let url = format!("https://{site}.example/report/{visit}");
        let text = format!("Chemistry notebook number {visit}.");
        rec.capture(
            page(&url),
            Capture {
                visit,
                time_ms: NOW + visit,
                text: &text,
                ..sample(&url)
            },
        )
        .unwrap();
    }
    // Unfiltered multi-hit lookups use the single-cursor optimization.
    // Filtered and single-hit lookups take the direct row-id path.
    for (query, upper, stride) in [("chemi", 520, 1), ("chemi site:rare.example", 510, 17)] {
        for limit in [0, 1, 2, 8, 20] {
            let hits = rec.reader().search(query, limit, NOW + 521).unwrap();
            assert_eq!(hits.len(), limit);
            for (position, hit) in hits.iter().enumerate() {
                let id = upper - position * stride;
                assert!(hit.url.ends_with(&format!("/{id}")));
                assert_eq!(
                    hit.snippet,
                    format!("\u{1}Chemistry\u{2} notebook number {id}.")
                );
            }
        }
    }
    assert_eq!(
        rec.reader()
            .search("chemi", usize::MAX, NOW + 521)
            .unwrap()
            .len(),
        500
    );
}
