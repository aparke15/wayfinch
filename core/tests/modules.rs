// SPDX-License-Identifier: MPL-2.0
use std::{fs, io::ErrorKind};
use wayfinch_core::modules::{Action::*, Module, Modules, State::*};

#[test]
fn an_empty_profile_needs_no_package_or_storage() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("fresh");
    let choices = Modules::load(&profile).unwrap();
    for id in Module::ALL {
        assert_eq!(choices.state(id), Absent);
        assert!(Modules::change(&profile, id, Install, false).is_err());
        for action in [Enable, Disable, Remove] {
            assert!(Modules::change(&profile, id, action, true).is_err());
        }
    }
    assert!(!profile.exists());
    for unknown in [
        "",
        "Recall",
        "unknown",
        "../scripts",
        "vault.dll",
        " blocking",
    ] {
        assert_eq!(Module::from_id(unknown), None);
    }
}

#[test]
fn install_is_independent_of_activation_and_other_profiles() {
    let root = tempfile::tempdir().unwrap();
    let first = root.path().join("one");
    let second = root.path().join("two");
    for id in Module::ALL {
        assert_eq!(
            Modules::change(&first, id, Install, true).unwrap(),
            Disabled
        );
        assert!(Modules::change(&first, id, Install, true).is_err());
        assert!(Modules::change(&first, id, Enable, false).is_err());
        assert_eq!(Modules::load(&first).unwrap().state(id), Disabled);
        assert_eq!(Modules::change(&first, id, Enable, true).unwrap(), Enabled);
        assert!(Modules::change(&first, id, Enable, true).is_err());
        assert_eq!(Modules::load(&second).unwrap().state(id), Absent);
    }
    let data = first.join("recall.db");
    fs::write(&data, b"user data").unwrap();
    for id in Module::ALL {
        assert_eq!(Modules::load(&first).unwrap().state(id), Enabled);
        assert_eq!(
            Modules::change(&first, id, Disable, false).unwrap(),
            Disabled
        );
        assert!(Modules::change(&first, id, Disable, false).is_err());
        assert_eq!(Modules::change(&first, id, Remove, false).unwrap(), Absent);
        assert_eq!(
            Modules::change(&first, id, Install, true).unwrap(),
            Disabled
        );
        Modules::change(&first, id, Enable, true).unwrap();
        assert_eq!(Modules::change(&first, id, Remove, false).unwrap(), Absent);
    }
    assert_eq!(fs::read(data).unwrap(), b"user data");
}

#[test]
fn malformed_future_or_ambiguous_choices_are_preserved() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("modules.json");
    for raw in [
        "{",
        r#"{"version":2,"installed":[]}"#,
        r#"{"version":1,"installed":[],"other":true}"#,
        r#"{"version":1,"installed":[{"id":"unknown","enabled":true}]}"#,
        r#"{"version":1,"installed":[{"id":"vault","enabled":true,"path":"evil"}]}"#,
        r#"{"version":1,"installed":[{"id":"scripts","enabled":true},{"id":"scripts","enabled":false}]}"#,
        &" ".repeat(4097),
    ] {
        fs::write(&file, raw).unwrap();
        assert_eq!(
            Modules::load(dir.path()).err().unwrap().kind(),
            ErrorKind::InvalidData
        );
        assert!(Modules::change(dir.path(), Module::Recall, Install, true).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), raw);
    }
}

#[test]
fn the_catalog_matches_the_selected_build() {
    for (id, compiled) in [
        ("blocking", cfg!(feature = "blocking")),
        ("recall", cfg!(feature = "recall")),
        ("scripts", cfg!(feature = "scripts")),
        ("vault", cfg!(feature = "vault")),
    ] {
        assert_eq!(Module::from_id(id).unwrap().compiled(), compiled);
    }
}
