// SPDX-License-Identifier: MPL-2.0
use super::{guard, output, owned_handle, text};
use std::{ffi::c_char, ptr::null_mut};
use wayfinch_core::blocking::{Blocker, Decision, review};

/// # Safety
/// Rules is null or a terminated string.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_new(rules: *const c_char) -> *mut Blocker {
    guard(null_mut(), || {
        // SAFETY: Rules are borrowed during compilation only.
        let rules = unsafe { text(rules) }?;
        Some(owned_handle(Blocker::new(rules).ok()?))
    })
}

/// # Safety
/// Rules is null or terminated. Out is null or points to a writable empty handle slot.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_prepare(
    rules: *const c_char,
    restore: u8,
    out: *mut *mut Blocker,
) -> *mut c_char {
    guard(null_mut(), || {
        // SAFETY: When supplied, this slot belongs exclusively to the caller.
        let slot = unsafe { out.as_mut() };
        if restore > 1 || slot.as_ref().is_some_and(|s| !s.is_null()) {
            return None;
        }
        // SAFETY: The list is borrowed for the duration of this call.
        let review = review(unsafe { text(rules) }?)?;
        let report = serde_json::to_string(&review).ok()?;
        let engine = slot.as_ref().and_then(|_| review.compile(restore == 1));
        let json = output(report)?;
        if let (Some(out), Some(blocker)) = (slot, engine) {
            *out = owned_handle(blocker);
        }
        Some(json)
    })
}

/// # Safety
/// Blocker is null or live on this worker. Line is null or points to a writable
/// integer. Other inputs are null or terminated strings.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_block_decide(
    blocker: *const Blocker,
    url: *const c_char,
    top: *const c_char,
    kind: *const c_char,
    method: *const c_char,
    line: *mut u32,
) -> i32 {
    guard(-1, || {
        // SAFETY: The output is exclusively borrowed during the check.
        let line = unsafe { line.as_mut() }?;
        *line = 0;
        // SAFETY: The worker owns this blocker and all strings for the entire call.
        let verdict = unsafe {
            blocker
                .as_ref()?
                .decide(text(url)?, text(top)?, text(kind)?, text(method)?)
        }
        .ok()?;
        *line = verdict.line.unwrap_or_default();
        Some(match verdict.decision {
            Decision::Block => 1,
            Decision::Allow => 0,
            Decision::SiteException => 2,
        })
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
    let mut line = 0;
    // SAFETY: Same inputs as this function and an exclusive local output.
    match unsafe { wayfinch_block_decide(blocker, url, top, kind, method, &mut line) } {
        2 => 0, // Preserve the original binary allow/block interface.
        other => other,
    }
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
