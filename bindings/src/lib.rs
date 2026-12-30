// SPDX-License-Identifier: MPL-2.0
//! Thin boundary for native Wayfinch hosts. See include/wayfinch.h.

use std::{
    ffi::{CStr, CString, c_char},
    panic::{AssertUnwindSafe, catch_unwind},
    path::Path,
    ptr::null_mut,
};
use wayfinch_core::{
    appearance::Appearance,
    blocking::{Blocker, Decision},
    recall::{Error as RecallError, Store},
};

fn guard<T>(on_error: T, call: impl FnOnce() -> Option<T>) -> T {
    catch_unwind(AssertUnwindSafe(call))
        .ok()
        .flatten()
        .unwrap_or(on_error)
}

unsafe fn text<'a>(ptr: *const c_char) -> Option<&'a str> {
    if ptr.is_null() {
        return None;
    }
    // SAFETY: Each caller guarantees a readable, terminated string for the call.
    unsafe { CStr::from_ptr(ptr) }.to_str().ok()
}

fn output(json: String) -> Option<*mut c_char> {
    CString::new(json).ok().map(CString::into_raw)
}

#[unsafe(no_mangle)]
pub extern "C" fn wayfinch_abi_version() -> u32 {
    1
}

/// # Safety
/// The pointer is null or an unmodified string returned by this library, freed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_free(ptr: *mut c_char) {
    if !ptr.is_null() {
        // SAFETY: The original CString allocation is returned once, unchanged.
        drop(unsafe { CString::from_raw(ptr) });
    }
}

/// # Safety
/// Profile is null or a terminated string. The host owns the profile directory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_appearance_load(
    profile: *const c_char,
    system_dark: u8,
) -> *mut c_char {
    guard(null_mut(), || {
        if system_dark > 1 {
            return None;
        }
        // SAFETY: Borrowed only for this call, per the host contract.
        let profile = unsafe { text(profile) }?;
        if profile.is_empty() {
            return None;
        }
        let choice = Appearance::load(Path::new(profile)).ok()?;
        let theme = choice.resolve(system_dark == 1);
        output(serde_json::json!({"appearance":choice,"theme":theme}).to_string())
    })
}

/// # Safety
/// Inputs are null or terminated strings. Only a trusted host can select a directory.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_appearance_save(
    profile: *const c_char,
    json: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both inputs are borrowed for the call only.
        let (profile, data) = unsafe { (text(profile)?, text(json)?) };
        if profile.is_empty() || data.len() > 4096 {
            return None;
        }
        let choice: Appearance = serde_json::from_str(data).ok()?;
        choice.save(Path::new(profile)).ok()?;
        Some(0)
    })
}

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
        Some(match Store::open_reader(Path::new(file), key) {
            Ok(store) => {
                // SAFETY: The caller takes ownership of the unique handle.
                unsafe { out.write(Box::into_raw(Box::new(store))) };
                0
            }
            Err(RecallError::Missing) => 1,
            Err(RecallError::Unreadable) => 2,
            Err(RecallError::Schema) => 3,
            _ => -1,
        })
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

/// # Safety
/// Rules is null or a terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_new(rules: *const c_char) -> *mut Blocker {
    guard(null_mut(), || {
        // SAFETY: Rules are borrowed during compilation only.
        let rules = unsafe { text(rules) }?;
        Some(Box::into_raw(Box::new(Blocker::new(rules).ok()?)))
    })
}

/// # Safety
/// Blocker is null or live on this worker. Other inputs are null or terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_check(
    blocker: *const Blocker,
    url: *const c_char,
    top: *const c_char,
    kind: *const c_char,
    method: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: The worker owns this blocker and all strings for the entire call.
        let decision = unsafe {
            blocker
                .as_ref()?
                .check(text(url)?, text(top)?, text(kind)?, text(method)?)
        }
        .ok()?;
        Some(i32::from(decision == Decision::Block))
    })
}

/// # Safety
/// Blocker is null or exclusively borrowed. Top is null or a terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_exception(
    blocker: *mut Blocker,
    top: *const c_char,
    allow: u8,
) -> i32 {
    guard(-1, || {
        if allow > 1 {
            return None;
        }
        // SAFETY: Both borrows are exclusive to the worker during the call.
        unsafe { blocker.as_mut()?.set_exception(text(top)?, allow == 1) }.ok()?;
        Some(0)
    })
}

/// # Safety
/// Blocker is null or the original handle from wayfinch_block_new, closed once.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_close(blocker: *mut Blocker) {
    if !blocker.is_null() {
        // SAFETY: Reclaim the exact Box produced by wayfinch_block_new.
        drop(unsafe { Box::from_raw(blocker) });
    }
}
