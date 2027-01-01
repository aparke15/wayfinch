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
    modules::{Action, Module, Modules, Pause, State},
};

#[cfg(feature = "blocking")]
mod blocking;
#[cfg(feature = "blocking")]
pub use blocking::*;
#[cfg(feature = "recall")]
mod recall;
#[cfg(feature = "recall")]
pub use recall::*;
#[cfg(all(windows, feature = "recall"))]
pub mod windows;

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

// Chromium may schedule successive calls on different pool threads. The
// handle must be safe to transfer, although it still has one owner at a time.
#[cfg(any(feature = "blocking", feature = "recall"))]
fn owned_handle<T: Send>(value: T) -> *mut T {
    Box::into_raw(Box::new(value))
}

#[unsafe(no_mangle)]
pub extern "C" fn wayfinch_abi_version() -> u32 {
    2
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

/// Native entry points exported by this particular library, independent of
/// other workspace crates' Cargo features and the current profile.
#[unsafe(no_mangle)]
pub extern "C" fn wayfinch_module_mask() -> u32 {
    u32::from(cfg!(feature = "blocking")) | (u32::from(cfg!(feature = "recall")) << 1)
}

fn state_code(state: State) -> i32 {
    match state {
        State::Absent => 0,
        State::Disabled => 1,
        State::Enabled => 2,
    }
}

/// # Safety
/// The profile and ID are null or terminated strings from the browser host.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_module_state(profile: *const c_char, id: *const c_char) -> i32 {
    guard(-1, || {
        // SAFETY: Both strings are borrowed for the duration of the call.
        let (profile, id) = unsafe { (text(profile)?, text(id)?) };
        if profile.is_empty() {
            return None;
        }
        Some(state_code(
            Modules::load(Path::new(profile))
                .ok()?
                .state(Module::from_id(id)?),
        ))
    })
}

/// # Safety
/// The profile and ID are null or terminated strings from the browser host.
/// The host determines the condition and serializes changes for this profile.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_module_reconcile(
    profile: *const c_char,
    id: *const c_char,
    reason: u32,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both strings are borrowed for the duration of the call.
        let (profile, id) = unsafe { (text(profile)?, text(id)?) };
        if profile.is_empty() {
            return None;
        }
        let problem = match reason {
            0 => None,
            1 => Some(Pause::Missing),
            2 => Some(Pause::Incompatible),
            3 => Some(Pause::Withdrawn),
            _ => return None,
        };
        let state = Modules::reconcile(Path::new(profile), Module::from_id(id)?, problem).ok()?;
        Some(state_code(state))
    })
}

/// # Safety
/// The profile and ID are null or terminated strings from the browser host.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_module_pause_reason(
    profile: *const c_char,
    id: *const c_char,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both strings are borrowed for the duration of the call.
        let (profile, id) = unsafe { (text(profile)?, text(id)?) };
        if profile.is_empty() {
            return None;
        }
        let choices = Modules::load(Path::new(profile)).ok()?;
        Some(match choices.pause(Module::from_id(id)?) {
            None => 0,
            Some(Pause::Missing) => 1,
            Some(Pause::Incompatible) => 2,
            Some(Pause::Withdrawn) => 3,
        })
    })
}

/// # Safety
/// Profile and ID are null or terminated strings. The browser owns the profile
/// and determines availability. Serialize changes on its worker.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn wayfinch_module_change(
    profile: *const c_char,
    id: *const c_char,
    action: u32,
    available: u8,
) -> i32 {
    guard(-1, || {
        // SAFETY: Both strings are borrowed for the duration of the call.
        let (profile, id) = unsafe { (text(profile)?, text(id)?) };
        if profile.is_empty() || available > 1 {
            return None;
        }
        let action = match action {
            0 => Action::Install,
            1 => Action::Enable,
            2 => Action::Disable,
            3 => Action::Remove,
            _ => return None,
        };
        let state = Modules::change(
            Path::new(profile),
            Module::from_id(id)?,
            action,
            available == 1,
        )
        .ok()?;
        Some(state_code(state))
    })
}
