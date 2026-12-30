// SPDX-License-Identifier: MPL-2.0
//! A disposable, offline profile. Every URL and excerpt is fictional.
//! This in-memory slot lasts one process and is unsuitable for real profiles.
use std::{env, error::Error, io};
use wayfinch_core::recall::{
    Capture, Consent, DEFAULT_SENSITIVE, Key, KeySlot, Page, Recorder, Rules, Store,
};

#[derive(Default)]
struct EphemeralSlot(Option<Key>);
impl KeySlot for EphemeralSlot {
    fn load(&self) -> io::Result<Option<Key>> {
        Ok(self.0.clone())
    }
    fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
        if self.0.is_some() {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        self.0 = Some(Key::new(*key));
        Ok(())
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("example.db");
    let mut slot = EphemeralSlot::default();
    let rules = Rules::new(DEFAULT_SENSITIVE, "accounts.example")?;
    let mut writer = Recorder::start(&path, &mut slot, Consent::Reviewed(rules))?.unwrap();
    let now = 1_767_225_600_000;
    for (i, (url, title, text)) in [
        (
            "https://garden.example/notes",
            "Balcony garden",
            "The first saffron crocus opened at dawn.",
        ),
        (
            "https://kitchen.example/bread",
            "Bread journal",
            "An autolyse lets the flour absorb water before kneading.",
        ),
        (
            "https://kitchen.example/tea",
            "Iced tea",
            "Steep the saffron threads in warm water.",
        ),
        (
            "https://accounts.example/info",
            "Excluded page",
            "This saffron excerpt must never be indexed.",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let visit = i as i64 + 1;
        let page = Page {
            document: visit as u64,
            url,
            private: false,
            password_field: false,
            locked: false,
            idle_ms: 0,
        };
        let outcome = writer.capture(
            page,
            Capture {
                document: page.document,
                reported_url: url,
                visit,
                from_visit: (visit > 1).then_some(visit - 1),
                tab: "example",
                time_ms: now - 60_000 * (4 - visit),
                foreground_ms: 20_000 * visit,
                title,
                text,
                scroll_y: 100 * visit,
            },
        )?;
        let archived = writer.close_tab(page, visit, now)?;
        eprintln!("{outcome:?} {url} (closed tab {archived:?})");
    }
    drop(writer);
    let mut reader = Store::open_reader(&path, &slot.load()?.unwrap())?;
    let query = env::args().skip(1).collect::<Vec<_>>().join(" ");
    let query = if query.is_empty() { "saffron" } else { &query };
    let results = reader.search(query, 20, now)?;
    println!("{}", serde_json::to_string_pretty(&results)?);
    Ok(())
}
