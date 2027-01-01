// SPDX-License-Identifier: MPL-2.0
//! Pins the shared examples behind docs/request-blocking.md. The JSON file is
//! also for the browser tests and the rule editor.
#![cfg(feature = "blocking")]

use serde_json::Value;
use wayfinch_core::blocking::{Blocker, Decision, Error};

fn examples() -> Value {
    serde_json::from_str(include_str!("fixtures/request-blocking.json")).unwrap()
}

fn cases(all: &Value, section: &str) -> Vec<Value> {
    let cases = all[section].as_array().unwrap().clone();
    assert!(!cases.is_empty(), "{section}");
    cases
}

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case[key]
        .as_str()
        .unwrap_or_else(|| panic!("{key} in {case}"))
}

fn blocker(case: &Value) -> Blocker {
    let rules: Vec<_> = case["rules"]
        .as_array()
        .unwrap()
        .iter()
        .map(|rule| rule.as_str().unwrap())
        .collect();
    let mut blocker = Blocker::new(&rules.join("\n")).unwrap();
    for site in case["exceptions"].as_array().into_iter().flatten() {
        blocker.set_exception(site.as_str().unwrap(), true).unwrap();
    }
    blocker
}

fn verdict(blocker: &Blocker, url: &str, top: &str, kind: &str, method: &str) -> &'static str {
    match blocker.check(url, top, kind, method) {
        Ok(Decision::Allow) => "allow",
        Ok(Decision::Block) => "block",
        Ok(Decision::SiteException) => "site-exception",
        Err(Error::Page) => "page-error",
        Err(Error::Request) => "request-error",
        Err(Error::ListTooLarge) => unreachable!(),
    }
}

fn check(case: &Value) -> &'static str {
    verdict(
        &blocker(case),
        text(case, "url"),
        text(case, "top"),
        text(case, "kind"),
        text(case, "method"),
    )
}

#[test]
fn requests_get_the_documented_verdict() {
    for case in cases(&examples(), "requests") {
        assert_eq!(check(&case), text(&case, "expect"), "{case}");
    }
}

#[test]
fn every_address_in_a_redirect_gets_its_own_verdict() {
    for case in cases(&examples(), "redirects") {
        let blocker = blocker(&case);
        let hops = case["hops"].as_array().unwrap();
        for (i, hop) in hops.iter().enumerate() {
            let found = verdict(
                &blocker,
                text(hop, "url"),
                text(&case, "top"),
                text(&case, "kind"),
                text(hop, "method"),
            );
            assert_eq!(found, text(hop, "expect"), "{case}");
            // Nothing after a blocked address is ever contacted.
            assert!(found != "block" || i + 1 == hops.len(), "{case}");
        }
    }
}

/// Shields runs in the browser engine, so its half of each case is given. This
/// pins the Wayfinch half and that a request loads only if neither side objects.
#[test]
fn wayfinch_and_shields_can_each_stop_a_request() {
    for case in cases(&examples(), "shields") {
        let found = check(&case);
        assert_eq!(found, text(&case, "expect"), "{case}");
        let shields = text(&case, "shields");
        assert!(["allow", "block", "off"].contains(&shields), "{case}");
        // Wayfinch decides first, so it is the one that stopped a request both
        // would block.
        let stopped_by = match (found, shields) {
            ("block", _) => Some("wayfinch"),
            (_, "block") => Some("shields"),
            _ => None,
        };
        assert_eq!(case["stopped_by"].as_str(), stopped_by, "{case}");
        assert_eq!(case["loads"], stopped_by.is_none(), "{case}");
    }
}

/// The editor's accept and refuse verdicts are a contract for the rule UI. The
/// engine drops most refused rules in silence, and applies a few, so pin what
/// each line does today.
#[test]
fn each_rule_has_its_documented_effect() {
    for case in cases(&examples(), "rules") {
        let rule = text(&case, "rule");
        let found = verdict(
            &Blocker::new(rule).unwrap(),
            case["url"].as_str().unwrap_or("https://ads.example/ad.js"),
            "https://site.example/",
            case["kind"].as_str().unwrap_or("script"),
            "GET",
        );
        let blocks = case["blocks"].as_bool().unwrap();
        assert_eq!(found, if blocks { "block" } else { "allow" }, "{case}");
        match text(&case, "verdict") {
            // An allow rule has no effect alone.
            "accept" => assert!(blocks || rule.starts_with("@@"), "{case}"),
            "ignore" => assert!(!blocks, "{case}"),
            "refuse" => assert!(!text(&case, "reason").is_empty(), "{case}"),
            other => panic!("{other} in {case}"),
        }
    }
}

/// The engine skips a line it cannot use and keeps the rest. A list with only
/// such lines still compiles, so success here is not proof of a working rule.
#[test]
fn a_bad_line_does_not_disable_its_neighbors_or_fail_the_list() {
    let ad = |rules: &str| {
        verdict(
            &Blocker::new(rules).unwrap(),
            "https://ads.example/ad.js",
            "https://site.example/",
            "script",
            "GET",
        )
    };
    assert_eq!(ad("||ads.example^$scripts\n||ads.example^$script"), "block");
    assert_eq!(ad("||ads.example^$scripts"), "allow");
}

/// Fragments never reach the server. Paths and queries, including an encoded
/// number sign, still distinguish different requests.
#[test]
fn end_anchors_match_the_request_sent_over_the_network() {
    let blocker = Blocker::new("||ads.example/ad.js|\n||ads.example/keep.js?key=%23|").unwrap();
    let check = |url| verdict(&blocker, url, "https://site.example/", "script", "GET");
    for url in [
        "https://ads.example/ad.js",
        "https://ads.example/ad.js#",
        "https://ads.example/ad.js#x#y",
        "https://ads.example/keep.js?key=%23#x",
    ] {
        assert_eq!(check(url), "block", "{url}");
    }
    assert_eq!(check("https://ads.example/ad.js?x#y"), "allow");
    assert_eq!(check("https://ads.example/ad.js%23x"), "allow");
}

#[test]
fn an_exception_needs_a_web_page_and_can_be_undone() {
    let mut blocker = Blocker::new("||ads.example^").unwrap();
    for page in [
        "",
        "null",
        "site.example",
        "about:blank",
        "data:text/html,x",
        "file:///C:/page.html",
        "chrome://settings/",
        "https://user@site.example/",
    ] {
        assert_eq!(
            blocker.set_exception(page, true),
            Err(Error::Page),
            "{page}"
        );
    }
    let top = "https://site.example/";
    let ad =
        |blocker: &Blocker| verdict(blocker, "https://ads.example/ad.js", top, "script", "GET");
    assert_eq!(ad(&blocker), "block");
    blocker.set_exception(top, true).unwrap();
    assert_eq!(ad(&blocker), "site-exception");
    blocker.set_exception(top, false).unwrap();
    assert_eq!(ad(&blocker), "block");
}
