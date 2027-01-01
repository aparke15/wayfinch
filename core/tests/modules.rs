// SPDX-License-Identifier: MPL-2.0
use std::{fs, io::ErrorKind};
use wayfinch_core::modules::{Action::*, Module, Modules, Pause, State::*};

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

#[test]
fn only_an_enabled_choice_pauses_and_a_matching_file_never_resumes_it() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("fresh");
    let record = profile.join("module-pauses.json");
    let id = Module::Blocking;
    let reconcile = |reason| Modules::reconcile(&profile, id, reason).unwrap();
    assert_eq!(reconcile(Some(Pause::Missing)), Absent);
    assert!(!profile.exists());
    Modules::change(&profile, id, Install, true).unwrap();
    assert_eq!(reconcile(Some(Pause::Incompatible)), Disabled);
    assert!(!record.exists());
    Modules::change(&profile, id, Enable, true).unwrap();
    let saved = profile.join("blocking.txt");
    fs::write(&saved, b"example").unwrap();
    assert_eq!(reconcile(None), Enabled);
    assert!(!record.exists());
    assert_eq!(reconcile(Some(Pause::Missing)), Disabled);
    let legacy: serde_json::Value =
        serde_json::from_slice(&fs::read(profile.join("modules.json")).unwrap()).unwrap();
    assert_eq!(
        legacy,
        serde_json::json!({"version":1,"installed":[{"id":"blocking","enabled":false}]})
    );
    let pauses: serde_json::Value = serde_json::from_slice(&fs::read(&record).unwrap()).unwrap();
    assert_eq!(
        pauses,
        serde_json::json!({"version":1,"paused":[{"id":"blocking","reason":"missing"}]})
    );
    assert_eq!(reconcile(None), Disabled);
    assert!(Modules::change(&profile, id, Enable, false).is_err());
    assert_eq!(
        Modules::load(&profile).unwrap().pause(id),
        Some(Pause::Missing)
    );
    assert_eq!(
        Modules::change(&profile, id, Enable, true).unwrap(),
        Enabled
    );
    assert_eq!(Modules::load(&profile).unwrap().pause(id), None);
    assert_eq!(reconcile(None), Enabled);
    assert_eq!(fs::read(saved).unwrap(), b"example");
}

#[test]
fn interrupted_resume_is_off_and_disable_or_remove_clears_just_one_pause() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    for id in [Module::Blocking, Module::Recall] {
        Modules::change(profile, id, Install, true).unwrap();
        Modules::change(profile, id, Enable, true).unwrap();
    }
    let registry = profile.join("modules.json");
    let both_enabled = fs::read(&registry).unwrap();
    Modules::reconcile(profile, Module::Blocking, Some(Pause::Incompatible)).unwrap();
    Modules::reconcile(profile, Module::Recall, Some(Pause::Withdrawn)).unwrap();
    // Simulate losing power after saving enabled but before clearing a pause.
    fs::write(&registry, both_enabled).unwrap();
    for id in [Module::Blocking, Module::Recall] {
        assert_eq!(Modules::load(profile).unwrap().state(id), Disabled);
        assert_eq!(Modules::reconcile(profile, id, None).unwrap(), Disabled);
    }
    assert!(!fs::read_to_string(&registry).unwrap().contains("true"));
    Modules::change(profile, Module::Blocking, Disable, false).unwrap();
    let settings = Modules::load(profile).unwrap();
    assert_eq!(settings.pause(Module::Blocking), None);
    assert_eq!(settings.pause(Module::Recall), Some(Pause::Withdrawn));
    assert_eq!(
        Modules::change(profile, Module::Recall, Remove, false).unwrap(),
        Absent
    );
    assert_eq!(
        Modules::change(profile, Module::Recall, Install, true).unwrap(),
        Disabled
    );
    assert_eq!(Modules::load(profile).unwrap().pause(Module::Recall), None);
}

#[test]
fn bad_pause_record_blocks_both_modules_without_replacing_anything() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let pause = profile.join("module-pauses.json");
    let registry = profile.join("modules.json");
    Modules::change(profile, Module::Blocking, Install, true).unwrap();
    Modules::change(profile, Module::Blocking, Enable, true).unwrap();
    let original = fs::read(&registry).unwrap();
    for raw in [
        "{",
        r#"{"version":2,"paused":[]}"#,
        r#"{"version":1,"paused":[],"extra":1}"#,
        r#"{"version":1,"paused":[{"id":"recall","reason":"later"}]}"#,
        r#"{"version":1,"paused":[{"id":"unknown","reason":"missing"}]}"#,
        r#"{"version":1,"paused":[{"id":"blocking","reason":"missing","file":"test"}]}"#,
        r#"{"version":1,"paused":[{"id":"blocking","reason":"missing"},{"id":"blocking","reason":"missing"}]}"#,
        &" ".repeat(4097),
    ] {
        fs::write(&pause, raw).unwrap();
        assert!(Modules::load(profile).is_err());
        assert!(Modules::reconcile(profile, Module::Blocking, Some(Pause::Missing)).is_err());
        assert!(Modules::change(profile, Module::Recall, Install, true).is_err());
        assert_eq!(fs::read_to_string(&pause).unwrap(), raw);
        assert_eq!(fs::read(&registry).unwrap(), original);
    }
}

#[cfg(windows)]
#[test]
fn locked_pause_file_keeps_the_registry_off_on_both_write_failures() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path();
    let id = Module::Recall;
    Modules::change(profile, id, Install, true).unwrap();
    Modules::change(profile, id, Enable, true).unwrap();
    let record = profile.join("module-pauses.json");
    fs::write(&record, r#"{"version":1,"paused":[]}"#).unwrap();
    let lock = || {
        fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&record)
            .unwrap()
    };
    let held = lock();
    assert!(Modules::reconcile(profile, id, Some(Pause::Missing)).is_err());
    assert_eq!(Modules::load(profile).unwrap().state(id), Disabled);
    drop(held);
    Modules::change(profile, id, Enable, true).unwrap();
    Modules::reconcile(profile, id, Some(Pause::Missing)).unwrap();
    let _held = lock();
    assert!(Modules::change(profile, id, Enable, true).is_err());
    assert_eq!(
        Modules::load(profile).unwrap().pause(id),
        Some(Pause::Missing)
    );
    assert!(
        !fs::read_to_string(profile.join("modules.json"))
            .unwrap()
            .contains("true")
    );
}
