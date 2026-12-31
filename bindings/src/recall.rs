// SPDX-License-Identifier: MPL-2.0
#[cfg(windows)]
use super::windows::{Review, WindowsKeySlot};
use super::{guard, output, owned_handle, text};
use std::{ffi::c_char, path::Path, ptr::null_mut};
use wayfinch_core::recall::{DEFAULT_SENSITIVE, Error as RecallError, Store};
#[cfg(windows)]
use wayfinch_core::{
    modules::{Module, Modules, State},
    recall::{Consent, KeySlot, Outcome, Recorder, Report, Rules},
};

/// Open an existing encrypted file for search. On failure, out is set to null.
/// # Safety
/// Path is null or a terminated string. Key is null or readable for key_len
/// bytes. Out is null or uniquely writable and disjoint from both inputs.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_open(
    path: *const c_char,
    key: *const u8,
    key_len: usize,
    out: *mut *mut Store,
) -> i32 {
    guard(-1, || {
        if out.is_null() {
            return None;
        }
        // SAFETY: Out is valid for one pointer write even when uninitialized.
        unsafe { out.write(null_mut()) };
        if key_len != 32 || key.is_null() {
            return None;
        }
        // SAFETY: The length check and host contract guarantee 32 readable
        // bytes, aligned to one byte, and a valid or null path.
        let (file, key) = unsafe { (text(path)?, &*key.cast::<[u8; 32]>()) };
        if file.is_empty() {
            return None;
        }
        // SAFETY: The host guarantees unique access to the initialized pointer.
        Some(open_reader(Path::new(file), key, unsafe { &mut *out }))
    })
}

fn open_reader(file: &Path, key: &[u8; 32], out: &mut *mut Store) -> i32 {
    match Store::open_reader(file, key) {
        Ok(store) => {
            *out = owned_handle(store);
            0
        }
        Err(RecallError::Missing) => 1,
        Err(RecallError::Unreadable) => 2,
        Err(RecallError::Schema) => 3,
        _ => -1,
    }
}

#[cfg(windows)]
fn enabled(profile: &Path) -> Option<bool> {
    Some(
        !profile.as_os_str().is_empty()
            && Modules::load(profile).ok()?.state(Module::Recall) == State::Enabled,
    )
}

/// # Safety
/// Profile is null or a terminated, trusted profile path. Out is null or
/// uniquely writable for one pointer, disjoint from profile.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_open_profile(
    profile: *const c_char,
    out: *mut *mut Store,
) -> i32 {
    guard(-1, || {
        if out.is_null() {
            return None;
        }
        // SAFETY: The host supplies exclusive writable storage, possibly uninitialized.
        unsafe { out.write(null_mut()) };
        // SAFETY: Profile is borrowed for this call only.
        let profile = Path::new(unsafe { text(profile) }?);
        if !enabled(profile)? {
            return None;
        }
        let file = profile.join("recall.db");
        if !Store::exists(&file).ok()? {
            return Some(1);
        }
        let Some(key) = WindowsKeySlot::new(profile).load().ok()? else {
            return Some(4);
        };
        // SAFETY: Out was initialized above and is exclusively borrowed.
        Some(open_reader(&file, &key, unsafe { &mut *out }))
    })
}

/// # Safety
/// Store is null or live and exclusively borrowed. Query is null or terminated.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_search(
    store: *mut Store,
    query: *const c_char,
    limit: u32,
    now_ms: i64,
) -> *mut c_char {
    guard(null_mut(), || {
        // SAFETY: Store and query are borrowed only for this synchronous search.
        let (store, query) = unsafe { (store.as_mut()?, text(query)?) };
        let hits = store.search(query, limit as usize, now_ms).ok()?;
        output(serde_json::to_string(&hits).ok()?)
    })
}

/// # Safety
/// Store is null or an exclusively owned handle from wayfinch_recall_open, closed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_close(store: *mut Store) {
    if !store.is_null() {
        // SAFETY: Reclaim the exact Box produced by wayfinch_recall_open.
        drop(unsafe { Box::from_raw(store) });
    }
}

/// Delete one saved page, or everything for an empty address. The host has
/// confirmed with the person and stopped the profile's recorder.
/// # Safety
/// Inputs are null or terminated strings. Profile is a trusted profile path.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_forget(
    profile: *const c_char,
    address: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both strings are borrowed for this call only.
        let (profile, address) = unsafe { (text(profile)?, text(address)?) };
        let profile = Path::new(profile);
        if !enabled(profile)? {
            return None;
        }
        let page = (!address.is_empty()).then_some(address);
        let slot = WindowsKeySlot::new(profile);
        Store::forget(&profile.join("recall.db"), &slot, page).ok()?;
        Some(0)
    })
}

/// The built-in sensitive list, to show and edit before a recording session.
#[unsafe(no_mangle)]
pub extern "C" fn wayfinch_recall_default_rules() -> *mut c_char {
    guard(null_mut(), || output(DEFAULT_SENSITIVE.to_owned()))
}

/// The lists to show for review: the last approved ones, or the defaults and an
/// empty custom list. Reads only. Damaged or unknown saved lists are an error.
/// # Safety
/// Profile is null or a terminated, trusted profile path.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_review(profile: *const c_char) -> *mut c_char {
    guard(null_mut(), || {
        // SAFETY: Profile is borrowed for this call only.
        let profile = Path::new(unsafe { text(profile) }?);
        if !enabled(profile)? {
            return None;
        }
        let review = Review::load(profile).ok()?.unwrap_or_else(|| Review {
            sensitive: DEFAULT_SENSITIVE.to_owned(),
            excluded: String::new(),
        });
        output(
            serde_json::json!({"sensitive": review.sensitive, "excluded": review.excluded})
                .to_string(),
        )
    })
}

#[cfg(windows)]
const EXTRACTOR: &str = include_str!("../../windows/recall/extract.js");

/// The page extractor for an isolated world. One selects the password-only check.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub extern "C" fn wayfinch_recall_extractor(password_only: u8) -> *mut c_char {
    guard(null_mut(), || {
        // Only the final call may change. Fail if the script no longer ends in it.
        let body = EXTRACTOR.trim_end().strip_suffix("(false)")?;
        match password_only {
            0 => output(EXTRACTOR.to_owned()),
            1 => output(format!("{body}(true)\n")),
            _ => None,
        }
    })
}

/// Call only after the person approves these exact rules for this session.
/// Saves the lists for the next review, but never the approval.
/// # Safety
/// Inputs are null or terminated strings. Profile is a trusted profile path.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_start_reviewed(
    profile: *const c_char,
    sensitive: *const c_char,
    excluded: *const c_char,
) -> *mut Recorder {
    guard(null_mut(), || {
        // SAFETY: All three strings are borrowed for this call only.
        let (profile, sensitive, excluded) =
            unsafe { (text(profile)?, text(sensitive)?, text(excluded)?) };
        let rules = Rules::new(sensitive, excluded).ok()?;
        let profile = Path::new(profile);
        if !enabled(profile)? {
            return None;
        }
        // Never replace lists that cannot be read back.
        Review::load(profile).ok()?;
        // Stage first, so that most failures come before a key or index exists.
        let review = Review::stage(profile, sensitive, excluded).ok()?;
        let mut slot = WindowsKeySlot::new(profile);
        let consent = Consent::Reviewed(rules);
        let recorder = Recorder::start(&profile.join("recall.db"), &mut slot, consent).ok()??;
        review.commit(profile).ok()?;
        Some(owned_handle(recorder))
    })
}

/// # Safety
/// Recorder is null or live on this worker. URL is null or terminated.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_permits(
    recorder: *const Recorder,
    url: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both are borrowed only for this synchronous check.
        let (recorder, url) = unsafe { (recorder.as_ref()?, text(url)?) };
        Some(i32::from(recorder.check(url).is_ok()))
    })
}

/// # Safety
/// Recorder is null or live and exclusively borrowed. The report is null or terminated.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_capture(
    recorder: *mut Recorder,
    report_json: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both are borrowed only for this synchronous capture.
        let (recorder, json) = unsafe { (recorder.as_mut()?, text(report_json)?) };
        // Derived structs also accept a JSON array of fields in order.
        if !json.trim_start().starts_with('{') {
            return None;
        }
        let report: Report = serde_json::from_str(json).ok()?;
        match recorder.capture_report(&report).ok()? {
            Outcome::Indexed | Outcome::Unchanged => Some(1),
            Outcome::Skipped(_) => Some(0),
        }
    })
}

/// # Safety
/// Recorder is null or an owned handle from wayfinch_recall_start_reviewed, stopped once.
#[cfg(windows)]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_recall_stop(recorder: *mut Recorder) {
    if !recorder.is_null() {
        // SAFETY: Reclaim the exact Box produced by wayfinch_recall_start_reviewed.
        drop(unsafe { Box::from_raw(recorder) });
    }
}
