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
