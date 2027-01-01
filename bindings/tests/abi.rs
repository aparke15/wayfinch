// SPDX-License-Identifier: MPL-2.0
use std::{
    ffi::{CStr, CString, c_char},
    ptr,
};
use wayfinch::*;
#[cfg(feature = "recall")]
use wayfinch_core::recall::{
    Capture, Consent, DEFAULT_SENSITIVE, Key, KeySlot, Page, Recorder, Rules,
};

unsafe fn take(s: *mut c_char) -> serde_json::Value {
    assert!(!s.is_null());
    // SAFETY: Tests call this only with fresh JSON allocations from the ABI.
    let value = serde_json::from_slice(unsafe { CStr::from_ptr(s) }.to_bytes()).unwrap();
    // SAFETY: This input is never used again. The parsed value owns its data.
    unsafe { wayfinch_free(s) };
    value
}

#[cfg(feature = "blocking")]
#[test]
fn checked_blocker_reports_only_lines_and_preserves_the_original_abi() {
    let mut slot = ptr::null_mut();
    let rules = c"! local\n||example.org^$script\n/bad(/";
    let url = c"https://example.org/secret?token=private".as_ptr();
    let page = c"https://site.example:8443/".as_ptr();
    let kind = c"script".as_ptr();
    let method = c"GET".as_ptr();
    let mut line = 42;
    // SAFETY: All strings are literals. The output slots are exclusive, and
    // each allocation is released once by the library that created it.
    unsafe {
        let report = take(wayfinch_block_prepare(rules.as_ptr(), 0, ptr::null_mut()));
        assert_eq!(report["accepted"], 1);
        assert_eq!(report["issues"][0]["line"], 3);
        assert!(!report.to_string().contains("example.org"));
        assert_eq!(
            take(wayfinch_block_prepare(rules.as_ptr(), 0, &mut slot)),
            report
        );
        assert!(slot.is_null());
        assert!(wayfinch_block_prepare(rules.as_ptr(), 2, &mut slot).is_null());
        assert!(wayfinch_block_prepare(ptr::null(), 1, &mut slot).is_null());
        assert_eq!(
            wayfinch_block_decide(slot, url, page, kind, method, &mut line),
            -1
        );
        assert_eq!(line, 0);
        assert_eq!(
            take(wayfinch_block_prepare(rules.as_ptr(), 1, &mut slot)),
            report
        );
        assert!(!slot.is_null());
        assert!(wayfinch_block_prepare(rules.as_ptr(), 1, &mut slot).is_null());
        assert_eq!(
            wayfinch_block_decide(slot, url, page, kind, method, &mut line),
            1
        );
        assert_eq!(line, 2);
        assert_eq!(wayfinch_block_exception(slot, page, 1), 0);
        assert_eq!(
            wayfinch_block_decide(slot, url, page, kind, method, &mut line),
            2
        );
        assert_eq!(line, 0);
        assert_eq!(wayfinch_block_check(slot, url, page, kind, method), 0);
        assert_eq!(wayfinch_block_exception(slot, page, 0), 0);
        assert_eq!(wayfinch_block_check(slot, url, page, kind, method), 1);
        wayfinch_block_close(slot);
    }
}

#[test]
fn native_appearance_roundtrip_and_bad_inputs() {
    assert_eq!(wayfinch_abi_version(), 2);
    let dir = tempfile::tempdir().unwrap();
    let profile = CString::new(dir.path().to_str().unwrap()).unwrap();
    let path = profile.as_ptr();
    let prefs = c"{\"palette\":\"Fern\",\"mode\":\"light\"}";
    let invalid = [0xffu8, 0];
    // SAFETY: All inputs are null or live terminated strings. Each returned
    // string is consumed exactly once and handles are never shared.
    unsafe {
        let first = take(wayfinch_appearance_load(path, 1));
        assert_eq!(first["theme"]["colors"]["background"], "#282420");
        assert_eq!(wayfinch_appearance_save(path, prefs.as_ptr()), 0);
        assert_eq!(wayfinch_appearance_save(path, c"{}".as_ptr()), -1);
        assert_eq!(wayfinch_appearance_save(path, invalid.as_ptr().cast()), -1);
        assert!(wayfinch_appearance_load(path, 2).is_null());
        let saved = take(wayfinch_appearance_load(path, 1));
        assert_eq!(saved["theme"]["dark"], false);
        assert_eq!(saved["theme"]["palette"], "Fern");
        #[cfg(feature = "blocking")]
        assert!(wayfinch_block_new(invalid.as_ptr().cast()).is_null());
        assert!(wayfinch_appearance_load(ptr::null(), 0).is_null());
        wayfinch_free(ptr::null_mut());
    }
}

#[test]
fn native_module_selection_has_no_implicit_grants() {
    assert_eq!(wayfinch_module_mask() & 1 != 0, cfg!(feature = "blocking"));
    assert_eq!(wayfinch_module_mask() & 2 != 0, cfg!(feature = "recall"));
    let dir = tempfile::tempdir().unwrap();
    let profile = CString::new(dir.path().to_str().unwrap()).unwrap();
    let p = profile.as_ptr();
    let id = c"blocking".as_ptr();
    // SAFETY: Borrowed strings stay alive through all calls. No concurrent changes.
    unsafe {
        assert_eq!(wayfinch_module_state(p, id), 0);
        assert_eq!(wayfinch_module_state(ptr::null(), id), -1);
        assert_eq!(wayfinch_module_state(p, c"../bad".as_ptr()), -1);
        assert_eq!(wayfinch_module_change(p, id, 0, 2), -1);
        assert_eq!(wayfinch_module_change(p, id, 4, 1), -1);
        assert_eq!(wayfinch_module_change(p, ptr::null(), 0, 1), -1);
        assert_eq!(wayfinch_module_change(p, id, 0, 0), -1);
        assert_eq!(wayfinch_module_change(p, id, 0, 1), 1);
        assert_eq!(wayfinch_module_change(p, id, 1, 1), 2);
        assert_eq!(wayfinch_module_state(p, id), 2);
        assert_eq!(wayfinch_module_state(p, c"recall".as_ptr()), 0);
        assert_eq!(wayfinch_module_change(p, id, 2, 0), 1);
        assert_eq!(wayfinch_module_change(p, id, 3, 0), 0);
    }
}

#[test]
fn a_native_pause_requires_explicit_reactivation() {
    let dir = tempfile::tempdir().unwrap();
    let profile = CString::new(dir.path().to_str().unwrap()).unwrap();
    let p = profile.as_ptr();
    let id = c"recall".as_ptr();
    // SAFETY: Borrowed strings remain live for all calls on the same thread.
    unsafe {
        assert_eq!(wayfinch_module_pause_reason(ptr::null(), id), -1);
        assert_eq!(wayfinch_module_reconcile(p, ptr::null(), 1), -1);
        assert_eq!(wayfinch_module_reconcile(p, id, 4), -1);
        assert_eq!(wayfinch_module_reconcile(p, id, 1), 0);
        assert_eq!(wayfinch_module_change(p, id, 0, 1), 1);
        for reason in 1..=3 {
            assert_eq!(wayfinch_module_change(p, id, 1, 1), 2);
            assert_eq!(wayfinch_module_pause_reason(p, id), 0);
            assert_eq!(wayfinch_module_reconcile(p, id, reason), 1);
            assert_eq!(wayfinch_module_reconcile(p, id, 0), 1);
            assert_eq!(wayfinch_module_state(p, id), 1);
            assert_eq!(wayfinch_module_pause_reason(p, id), reason as i32);
        }
        assert_eq!(wayfinch_module_change(p, id, 3, 0), 0);
        assert_eq!(wayfinch_module_pause_reason(p, id), 0);
    }
}

#[cfg(feature = "recall")]
#[test]
fn encrypted_search_through_native_handles() {
    use std::io;
    struct MemorySlot(Option<Key>);
    impl KeySlot for MemorySlot {
        fn load(&self) -> io::Result<Option<Key>> {
            Ok(self.0.clone())
        }
        fn install_new(&mut self, key: &[u8; 32]) -> io::Result<()> {
            assert!(self.0.is_none());
            self.0 = Some(Key::new(*key));
            Ok(())
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("synthetic.db");
    let mut slot = MemorySlot(None);
    let mut writer = Recorder::start(
        &path,
        &mut slot,
        Consent::Reviewed(Rules::new(DEFAULT_SENSITIVE, "").unwrap()),
    )
    .unwrap()
    .unwrap();
    let url = "https://example.org/note";
    writer
        .capture(
            Page {
                url,
                document: 33,
                private: false,
                password_field: false,
                locked: false,
                idle_ms: 0,
            },
            Capture {
                document: 33,
                reported_url: url,
                visit: 5,
                from_visit: None,
                tab: "tab",
                time_ms: 32,
                foreground_ms: 5000,
                title: "Study",
                text: "Watercolor étude",
                scroll_y: 45,
            },
        )
        .unwrap();
    drop(writer);
    let filename = CString::new(path.to_str().unwrap()).unwrap();
    let path = filename.as_ptr();
    let key = slot.0.unwrap();
    let mut wrong = key.clone();
    wrong[0] ^= 1;
    let mut out = ptr::null_mut();
    // SAFETY: Paths and keys are live for the calls, out is writable, and a
    // successfully opened handle and its result string are each released once.
    unsafe {
        assert_eq!(wayfinch_recall_open(path, ptr::null(), 32, &mut out), -1);
        assert_eq!(wayfinch_recall_open(path, key.as_ptr(), 31, &mut out), -1);
        assert_eq!(wayfinch_recall_open(path, wrong.as_ptr(), 32, &mut out), 2);
        assert!(out.is_null());
        assert_eq!(wayfinch_recall_open(path, key.as_ptr(), 32, &mut out), 0);
        assert!(!out.is_null());
        let hits = take(wayfinch_recall_search(out, c"etude".as_ptr(), 1, 32));
        assert_eq!(hits[0]["url"], url);
        assert_eq!(hits[0]["scrollY"], 45);
        assert!(wayfinch_recall_search(out, ptr::null(), 1, 32).is_null());
        wayfinch_recall_close(out);
    }
}
