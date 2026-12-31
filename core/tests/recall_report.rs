// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "recall")]
use std::io;
use wayfinch_core::recall::{
    Capture, Consent, Error, Key, KeySlot, Outcome, Page, Recorder, Report, Rules,
};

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

fn report(url: &str) -> Report {
    Report {
        url: url.into(),
        reported_url: url.into(),
        document: 1,
        reported_document: 1,
        private: false,
        password_field: false,
        locked: false,
        idle_ms: 0,
        time_ms: 10,
        foreground_ms: 5000,
        title: "Title".into(),
        text: "Text".into(),
        scroll_y: 0,
        tab: "tab".into(),
    }
}

#[test]
fn reports_get_unused_visits_even_after_a_trail_loses_its_start() {
    let dir = tempfile::tempdir().unwrap();
    let consent = Consent::Reviewed(Rules::new("", "").unwrap());
    let mut rec = Recorder::start(&dir.path().join("recall.db"), &mut Slot::default(), consent)
        .unwrap()
        .unwrap();
    // This host chose its own IDs, with a later visit numbered below its parent.
    let mut add = |url: &str, visit, from_visit| {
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
            visit,
            from_visit,
            tab: "tab",
            time_ms: 10,
            foreground_ms: 5000,
            title: "",
            text: "Text",
            scroll_y: 0,
        };
        rec.capture(page, sample).unwrap();
    };
    add("https://a.example/", 9, None);
    add("https://b.example/", 4, Some(9));
    assert_eq!(rec.forget_page("https://a.example/").unwrap(), 1);
    let next = report("https://c.example/");
    assert_eq!(rec.capture_report(&next).unwrap(), Outcome::Indexed);
    assert_eq!(rec.reader().trail(4).unwrap().len(), 1);
    assert_eq!(rec.reader().trail(10).unwrap()[0].url, next.url);
    // The same page again is another visit, not an update of the last one.
    assert_eq!(rec.capture_report(&next).unwrap(), Outcome::Unchanged);
    assert_eq!(rec.reader().trail(11).unwrap().len(), 1);
}

#[test]
fn an_exhausted_visit_range_is_an_error() {
    let dir = tempfile::tempdir().unwrap();
    let consent = Consent::Reviewed(Rules::new("", "").unwrap());
    let mut rec = Recorder::start(&dir.path().join("recall.db"), &mut Slot::default(), consent)
        .unwrap()
        .unwrap();
    let url = "https://a.example/";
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
        visit: i64::MAX,
        from_visit: None,
        tab: "tab",
        time_ms: 10,
        foreground_ms: 5000,
        title: "",
        text: "Text",
        scroll_y: 0,
    };
    rec.capture(page, sample).unwrap();
    assert!(matches!(
        rec.capture_report(&report(url)),
        Err(Error::Visit)
    ));
}
