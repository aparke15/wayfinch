// SPDX-License-Identifier: MPL-2.0
use wayfinch_core::blocking::{
    Blocker,
    Decision::{Allow, Block, SiteException},
    Error,
};

const AD: &str = "https://ads.example/banner.js";
const TOP: &str = "https://site.example/";

#[test]
fn decisions_apply_immediately_and_respect_exceptions() {
    let engine = Blocker::new("||ads.example^$script\n@@||ads.example/keep.js$script").unwrap();
    assert_eq!(engine.check(AD, TOP, "script", "GET"), Ok(Block));
    assert_eq!(engine.check(AD, TOP, "image", "GET"), Ok(Allow));
    assert_eq!(
        engine.check("https://ads.example/keep.js", TOP, "script", "GET"),
        Ok(Allow)
    );
    assert_eq!(
        engine.check("https://notads.example/banner.js", TOP, "script", "GET"),
        Ok(Allow)
    );
}

#[test]
fn site_switch_is_bound_to_the_exact_origin() {
    let mut engine = Blocker::new("||ads.example^").unwrap();
    engine
        .set_exception("https://SITE.example:443/one", true)
        .unwrap();
    assert_eq!(engine.check(AD, TOP, "script", "GET"), Ok(SiteException));
    for other in [
        "https://sub.site.example/",
        "https://site.example:8443/",
        "http://site.example/",
    ] {
        assert_eq!(engine.check(AD, other, "script", "GET"), Ok(Block));
    }
    engine.set_exception(TOP, false).unwrap();
    assert_eq!(engine.check(AD, TOP, "script", "GET"), Ok(Block));
    assert_eq!(
        engine.set_exception("data:text/plain,opaque", true),
        Err(Error::Page)
    );
    assert_eq!(engine.check(AD, "", "script", "GET"), Err(Error::Page));
}

#[test]
fn cancelled_metrics_filter_stays_cancelled_with_neighboring_rules() {
    let rules = "/api/v1/EndpointTracker\n/api/v1/metrics\n/api/v1/streamtelemetry";
    for kind in ["script", "sub_frame"] {
        let check = |text: &str| {
            Blocker::new(text).unwrap().check(
                "https://cdn.example/api/v1/metrics",
                TOP,
                kind,
                "GET",
            )
        };
        assert_eq!(check(rules), Ok(Block));
        assert_eq!(
            check(&format!("{rules}\n/api/v1/metrics$badfilter")),
            Ok(Allow)
        );
    }
}

#[test]
fn a_cosmetic_rule_cannot_become_a_network_block() {
    let engine = Blocker::new("site.example##+js(trusted-test, flag)\n##.ads").unwrap();
    assert_eq!(engine.check(AD, TOP, "script", "GET"), Ok(Allow));
}
