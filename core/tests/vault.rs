// SPDX-License-Identifier: MPL-2.0
mod common;
use common::frame;
use std::time::{Duration, Instant};
use wayfinch_core::{
    identity::{Frame, Origin},
    vault::{Denied, FillApproval, FillTicket, FormGesture, OfferGate},
};

fn clicked() -> FillApproval<'static> {
    FillApproval {
        user_selected: true,
        ..Default::default()
    }
}

#[test]
fn an_address_or_an_opaque_origin_never_grants_authority() {
    for input in [
        "null",
        "about:srcdoc",
        "file:///tmp",
        "data:text/plain,x",
        "https://login.example/",
        "https://login.example/path",
        "https://login.example?x",
        "https://name@login.example",
        "https://login.example:443",
        "https://LOGIN.example",
    ] {
        assert!(Origin::from_serialized(input).is_none(), "{input}");
    }
    let f = frame();
    let saved = f.origin.as_ref().unwrap();
    let opaque = Frame {
        origin: None,
        ..f.clone()
    };
    assert_eq!(
        FillTicket::request(&opaque, 1, saved, clicked()).unwrap_err(),
        Denied::Opaque
    );
    let mut both = opaque;
    both.navigation.top_origin = None;
    assert!(!both.same_origin_as_top());
    assert_eq!(
        FillTicket::request(&f, 1, saved, Default::default()).unwrap_err(),
        Denied::NoUserAction
    );
    for other in [
        "http://login.example",
        "https://other.login.example",
        "https://login.example:8443",
        "https://login.example.attacker.test",
    ] {
        let origin = Origin::from_serialized(other).unwrap();
        assert_eq!(
            FillTicket::request(&f, 1, &origin, clicked()).unwrap_err(),
            Denied::WrongOrigin
        );
    }
}

#[test]
fn selection_is_bound_to_the_exact_frame_and_rechecked_at_delivery() {
    let f = frame();
    let saved = f.origin.as_ref().unwrap();
    let ticket = || FillTicket::request(&f, 42, saved, clicked()).unwrap();
    let mut navigated = f.clone();
    navigated.navigation.top_document += 1;
    let mut other_profile = f.clone();
    other_profile.navigation.profile += 1;
    for stale in [
        navigated,
        other_profile,
        Frame {
            document: 99,
            ..f.clone()
        },
        Frame {
            frame: 99,
            ..f.clone()
        },
        Frame {
            process: 99,
            ..f.clone()
        },
        Frame {
            origin: None,
            ..f.clone()
        },
    ] {
        assert_eq!(
            ticket().dispatch(&stale).unwrap_err(),
            Denied::StaleDocument
        );
    }
    let target = ticket().dispatch(&f).unwrap();
    assert_eq!(target.item, 42);
    assert!(target.receiver_matches(f.origin.as_ref()));
    assert!(!target.receiver_matches(None));
    assert!(!target.receiver_matches(Origin::from_serialized("https://other.example").as_ref()));
}

#[test]
fn cross_origin_and_http_require_distinct_informed_approval() {
    let mut f = frame();
    let foreign = Origin::from_serialized("http://identity.example").unwrap();
    f.origin = Some(foreign.clone());
    let mut approval = clicked();
    approval.confirmed_frame = f.navigation.top_origin.as_ref();
    assert_eq!(
        FillTicket::request(&f, 1, &foreign, approval).unwrap_err(),
        Denied::FrameConsentRequired
    );
    let approval = FillApproval {
        confirmed_frame: Some(&foreign),
        ..clicked()
    };
    assert_eq!(
        FillTicket::request(&f, 1, &foreign, approval).unwrap_err(),
        Denied::InsecureTransport
    );
    let approval = FillApproval {
        confirmed_frame: Some(&foreign),
        accepted_http_warning: true,
        ..clicked()
    };
    assert!(FillTicket::request(&f, 1, &foreign, approval).is_ok());
}

#[test]
fn invalid_reports_do_not_consume_the_one_real_offer() {
    let f = frame();
    let t = Instant::now();
    let mut gate = OfferGate::new(&f.navigation);
    let click = |sender: &Frame| Some(FormGesture::from_browser_input(sender, 5, t));
    let foreign = Frame {
        origin: Origin::from_serialized("https://other.example"),
        ..f.clone()
    };
    let opaque = Frame {
        origin: None,
        ..f.clone()
    };
    assert_eq!(
        gate.consider(&foreign, 5, click(&foreign), "x", t),
        Err(Denied::WrongOrigin)
    );
    assert_eq!(
        gate.consider(&opaque, 5, click(&opaque), "x", t),
        Err(Denied::Opaque)
    );
    assert_eq!(
        gate.consider(&f, 5, None, "x", t),
        Err(Denied::NoUserAction)
    );
    assert_eq!(
        gate.consider(&f, 5, click(&foreign), "x", t),
        Err(Denied::WrongForm)
    );
    assert_eq!(
        gate.consider(&f, 8, click(&f), "x", t),
        Err(Denied::WrongForm)
    );
    assert_eq!(
        gate.consider(&f, 5, click(&f), "x", t + Duration::from_millis(1001)),
        Err(Denied::NoUserAction)
    );
    assert_eq!(
        gate.consider(&f, 5, click(&f), "x", t - Duration::from_millis(1)),
        Err(Denied::NoUserAction)
    );
    let offer = gate
        .consider(
            &f,
            5,
            click(&f),
            "A”\u{202e}\"\n<B>",
            t + Duration::from_secs(1),
        )
        .unwrap();
    assert_eq!(offer.quoted_name, "“AB”");
    assert_eq!(offer.origin.as_str(), "https://login.example");
    assert_eq!(
        gate.consider(&f, 5, click(&f), "replace", t),
        Err(Denied::AlreadyOffered)
    );
}

#[test]
fn offers_are_per_navigation_and_suppressed_in_private_windows() {
    let mut f = frame();
    let t = Instant::now();
    let submit = |gate: &mut OfferGate, sender: &Frame| {
        gate.consider(
            sender,
            1,
            Some(FormGesture::from_browser_input(sender, 1, t)),
            &"z".repeat(500),
            t,
        )
    };
    let mut old = OfferGate::new(&f.navigation);
    f.navigation.top_document += 1;
    assert_eq!(submit(&mut old, &f), Err(Denied::StaleDocument));
    let mut fresh = OfferGate::new(&f.navigation);
    assert_eq!(
        submit(&mut fresh, &f).unwrap().quoted_name.chars().count(),
        42
    );
    f.navigation.private = true;
    let mut private = OfferGate::new(&f.navigation);
    assert_eq!(submit(&mut private, &f), Err(Denied::Private));
}
