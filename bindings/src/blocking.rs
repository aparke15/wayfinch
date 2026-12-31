// SPDX-License-Identifier: MPL-2.0
use super::{guard, owned_handle, text};
use std::{ffi::c_char, ptr::null_mut};
use wayfinch_core::blocking::{Blocker, Decision};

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
