// SPDX-License-Identifier: MPL-2.0
use std::{fs, io::ErrorKind, path::Path};
use wayfinch_core::appearance::{Appearance, Mode, Palette};

#[test]
fn first_read_uses_saffron_and_follows_the_os_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("new");
    let prefs = Appearance::load(&profile).unwrap();
    assert!(!profile.exists());
    assert_eq!(
        prefs,
        Appearance {
            palette: Palette::Saffron,
            mode: Mode::System
        }
    );
    for (dark, expected) in [
        (
            false,
            [
                "#28272B", "#F8B713", "#F54823", "#FFF9E9", "#252327", "#FFF6DD",
            ],
        ),
        (
            true,
            [
                "#FFF0C5", "#F5B918", "#FF6B3F", "#2E2A27", "#FFFDF4", "#282420",
            ],
        ),
    ] {
        let c = prefs.resolve(dark).colors;
        assert_eq!(
            [
                &c.head,
                &c.wing,
                &c.accent,
                &c.detail,
                &c.lettering,
                &c.background
            ]
            .map(String::as_str),
            expected
        );
    }
}

#[test]
fn every_palette_has_matching_light_and_dark_artwork() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../brand");
    for palette in Palette::ALL {
        let css = fs::read_to_string(root.join(palette.folder()).join("colors.css")).unwrap();
        for mode in [Mode::Light, Mode::Dark] {
            let choice = Appearance { palette, mode };
            let theme = choice.resolve(mode == Mode::Light);
            assert_eq!(theme.dark, mode == Mode::Dark);
            let mark = fs::read_to_string(root.join(theme.mark)).unwrap();
            let lockup = fs::read_to_string(root.join(theme.lockup)).unwrap();
            let c = theme.colors;
            for color in [&c.head, &c.wing, &c.accent, &c.detail] {
                assert!(mark.contains(color) && lockup.contains(color));
                assert!(css.contains(color));
            }
            assert!(lockup.contains(&c.lettering));
            assert!(css.contains(&c.background) && css.contains(&c.lettering));
            assert!(mark.contains("<circle"));
        }
    }
}

#[test]
fn every_choice_survives_reopen_and_stays_in_its_own_profile() {
    let root = tempfile::tempdir().unwrap();
    let first = root.path().join("one");
    let other = root.path().join("two");
    for palette in Palette::ALL {
        for mode in [Mode::System, Mode::Dark, Mode::Light] {
            let selected = Appearance { palette, mode };
            selected.save(&first).unwrap();
            assert_eq!(Appearance::load(&first).unwrap(), selected);
            assert_eq!(Appearance::load(&other).unwrap(), Appearance::default());
        }
    }
    assert_eq!(fs::read_dir(first).unwrap().count(), 1);
}

#[test]
fn bad_or_future_preferences_are_never_replaced_with_defaults() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("appearance.json");
    for raw in [
        r#"{"version":2,"appearance":{"palette":"Fern","mode":"dark"}}"#,
        r#"{"version":1,"appearance":{"palette":"Invisible","mode":"dark"}}"#,
        r#"{"version":1,"appearance":{"palette":"Iris","mode":"dark"},"extra":true}"#,
        "{",
        &" ".repeat(4100),
    ] {
        fs::write(&file, raw).unwrap();
        assert_eq!(
            Appearance::load(root.path()).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
        assert!(Appearance::default().save(root.path()).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    }
}
