// SPDX-License-Identifier: MPL-2.0
//! Browser-side decisions only. These types never accept or expose password bytes.

use crate::identity::{Frame, Navigation, Origin};
use std::time::{Duration, Instant};
use unicode_normalization::UnicodeNormalization;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Denied {
    Opaque,
    WrongOrigin,
    NoUserAction,
    FrameConsentRequired,
    InsecureTransport,
    StaleDocument,
    Private,
    AlreadyOffered,
    WrongForm,
}

/// A selection made in browser chrome. Cross-origin selection must display
/// the destination's canonical origin and record exactly what was approved.
#[derive(Default)]
pub struct FillApproval<'a> {
    pub user_selected: bool,
    pub confirmed_frame: Option<&'a Origin>,
    pub accepted_http_warning: bool,
}

/// Single-use permission for the selected item and exact document.
#[derive(Debug)]
pub struct FillTicket {
    frame: Frame,
    item: u64,
    expected: Origin,
}

impl FillTicket {
    pub fn request(
        frame: &Frame,
        item: u64,
        saved_origin: &Origin,
        approval: FillApproval<'_>,
    ) -> Result<Self, Denied> {
        if !approval.user_selected {
            return Err(Denied::NoUserAction);
        }
        let origin = frame.origin.as_ref().ok_or(Denied::Opaque)?;
        let top = frame.navigation.top_origin.as_ref().ok_or(Denied::Opaque)?;
        if saved_origin != origin {
            return Err(Denied::WrongOrigin);
        }
        if origin != top && approval.confirmed_frame != Some(origin) {
            return Err(Denied::FrameConsentRequired);
        }
        if !origin.is_https() && !approval.accepted_http_warning {
            return Err(Denied::InsecureTransport);
        }
        Ok(Self {
            frame: frame.clone(),
            item,
            expected: origin.clone(),
        })
    }

    /// Re-read the browser's frame identity at dispatch. The receiver must
    /// independently call receiver_matches immediately before filling.
    pub fn dispatch(self, current: &Frame) -> Result<FillDestination, Denied> {
        if *current != self.frame {
            return Err(Denied::StaleDocument);
        }
        Ok(FillDestination {
            item: self.item,
            expected: self.expected,
        })
    }
}

#[derive(Debug)]
pub struct FillDestination {
    pub item: u64,
    pub expected: Origin,
}

impl FillDestination {
    /// In the receiving document, compare its security origin again. It can
    /// become opaque even when its displayed address looks unchanged.
    pub fn receiver_matches(&self, receiver: Option<&Origin>) -> bool {
        receiver == Some(&self.expected)
    }
}

/// Created only from the engine's verified click or Enter in one specific
/// form. A DOM submit event, even one marked trusted, is insufficient.
pub struct FormGesture {
    frame: Frame,
    form: u64,
    when: Instant,
}

impl FormGesture {
    pub fn from_browser_input(frame: &Frame, form: u64, when: Instant) -> Self {
        Self {
            frame: frame.clone(),
            form,
            when,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct Offer {
    pub origin: Origin,
    pub quoted_name: String,
}

/// Own one gate per tab navigation in the browser process. Discard the gate
/// on navigation. Dismissing or accepting a prompt does not reset the gate.
pub struct OfferGate {
    navigation: Navigation,
    offered: bool,
}

impl OfferGate {
    pub fn new(navigation: &Navigation) -> Self {
        Self {
            navigation: navigation.clone(),
            offered: false,
        }
    }

    /// Call from a browser-observed submission. Reject private windows before
    /// collecting form data. No stored-password comparison influences this result.
    pub fn consider(
        &mut self,
        sender: &Frame,
        form: u64,
        input: Option<FormGesture>,
        name: &str,
        now: Instant,
    ) -> Result<Offer, Denied> {
        if sender.navigation.private {
            return Err(Denied::Private);
        }
        if sender.navigation != self.navigation {
            return Err(Denied::StaleDocument);
        }
        if self.offered {
            return Err(Denied::AlreadyOffered);
        }
        let origin = sender.origin.as_ref().ok_or(Denied::Opaque)?;
        if !sender.same_origin_as_top() {
            return Err(Denied::WrongOrigin);
        }
        let event = input.ok_or(Denied::NoUserAction)?;
        if &event.frame != sender || event.form != form {
            return Err(Denied::WrongForm);
        }
        let elapsed = now
            .checked_duration_since(event.when)
            .ok_or(Denied::NoUserAction)?;
        if elapsed > Duration::from_secs(1) {
            return Err(Denied::NoUserAction);
        }
        // Bound work before normalization. The UI must render this as plain
        // text in an isolated label, separate from the browser's own wording.
        let clean: String = name
            .chars()
            .take(256)
            .nfc()
            .filter(|c| c.is_alphanumeric() || " .@_-+".contains(*c))
            .take(40)
            .collect();
        self.offered = true;
        Ok(Offer {
            origin: origin.clone(),
            quoted_name: format!("“{}”", clean.trim()),
        })
    }
}
