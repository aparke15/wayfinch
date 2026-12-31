// SPDX-License-Identifier: MPL-2.0
//! Seed a *new* disposable directory for the Windows reader smoke test.

#[cfg(windows)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    use std::{env, fs, path::PathBuf};
    use wayfinch::windows::WindowsKeySlot;
    use wayfinch_core::recall::{Capture, Consent, DEFAULT_SENSITIVE, Page, Recorder, Rules};
    let profile = PathBuf::from(
        env::args_os()
            .nth(1)
            .ok_or("supply a new profile directory")?,
    );
    fs::create_dir(&profile)?;
    let mut slot = WindowsKeySlot::new(&profile);
    let mut writer = Recorder::start(
        &profile.join("recall.db"),
        &mut slot,
        Consent::Reviewed(Rules::new(DEFAULT_SENSITIVE, "")?),
    )?
    .ok_or("expected a disposable writer")?;
    let url = "https://garden.example/notes";
    writer.capture(
        Page {
            document: 1,
            url,
            private: false,
            password_field: false,
            locked: false,
            idle_ms: 0,
        },
        Capture {
            document: 1,
            reported_url: url,
            visit: 1,
            from_visit: None,
            tab: "example",
            time_ms: 1_767_225_600_000,
            foreground_ms: 10_000,
            title: "Balcony garden",
            text: "The first saffron crocus opened at dawn.",
            scroll_y: 0,
        },
    )?;
    println!("Synthetic index created. Recall remains off until you enable the reader.");
    Ok(())
}

#[cfg(not(windows))]
fn main() {
    eprintln!("This example requires Windows.");
}
