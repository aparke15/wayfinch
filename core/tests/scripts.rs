// SPDX-License-Identifier: MPL-2.0
mod common;
use common::frame;
use std::net::IpAddr;
use wayfinch_core::scripts::{Approval, Caller, Denied, Library, Review, Sites, Storage, World};

const CODE: &[u8] = b"// local script";
const PUBLIC: &str = "https://cdn.example/index";
const LIB: &str = "https://assets.example/lib.js#sha256=ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

fn caller() -> Caller {
    Caller {
        frame: frame(),
        committed_url: "https://login.example/articles/a".to_owned(),
        script: 1,
        world: World::Isolated(7),
    }
}
fn sites() -> Sites {
    Sites::new(
        &["https://login.example/articles/*"],
        &["*://*/articles/private*"],
        false,
    )
    .unwrap()
}
fn approval(hosts: &[&str]) -> Approval {
    Review::inspect(CODE, &[], sites(), true, hosts)
        .unwrap()
        .approve(1)
}
fn ip(value: &str) -> IpAddr {
    value.parse().unwrap()
}

#[test]
fn only_the_exact_reviewed_script_and_library_can_activate() {
    let libs = [Library {
        url: LIB,
        contents: b"abc",
    }];
    let review = Review::inspect(CODE, &libs, sites(), true, &["cdn.example"]).unwrap();
    assert_eq!(review.libraries()[0].1.bytes, 3);
    assert!(review.wants_storage());
    assert!(!review.connections().any_public_host());
    assert_eq!(review.connections().hosts(), &["cdn.example"]);
    let approved = review.approve(1);
    assert!(approved.bind(caller(), CODE, &libs).is_ok());
    for (source, url, bytes) in [
        (b"// other script".as_slice(), LIB, b"abc".as_slice()),
        (CODE, LIB, b"abd"),
        (CODE, "https://other.example/lib.js", b"abc"),
    ] {
        let changed = [Library {
            url,
            contents: bytes,
        }];
        assert_eq!(
            approved.authorize_execution(&caller(), source, &changed),
            Err(Denied::ChangedContent)
        );
    }
    assert_eq!(
        approved.authorize_execution(&caller(), CODE, &[]),
        Err(Denied::ChangedContent)
    );
    let wrong = [Library {
        url: LIB,
        contents: b"xyz",
    }];
    assert_eq!(
        Review::inspect(CODE, &wrong, sites(), false, &[]).unwrap_err(),
        Denied::ChangedContent
    );
    let malformed = [Library {
        url: "https://cdn.example/lib#sha256=bad",
        contents: b"abc",
    }];
    assert_eq!(
        Review::inspect(CODE, &malformed, sites(), false, &[]).unwrap_err(),
        Denied::Library
    );
    assert!(Review::library_url("https://cdn.example/start").is_ok());
    assert_eq!(
        Review::library_url("http://cdn.example/redirect"),
        Err(Denied::Library)
    );
}

#[test]
fn navigation_other_world_and_anonymous_senders_cannot_reuse_a_grant() {
    let approved = approval(&["*"]);
    let original = caller();
    let binding = approved.bind(original.clone(), CODE, &[]).unwrap();
    assert_eq!(binding.storage(&original), Ok(Storage::Profile));
    let mut other = original.clone();
    other.frame.document += 1;
    let mut navigated = original.clone();
    navigated.frame.navigation.top_document += 1;
    let mut sibling = original.clone();
    sibling.frame.frame += 1;
    for sender in [
        other,
        navigated,
        sibling,
        Caller {
            script: 2,
            ..caller()
        },
        Caller {
            world: World::Page,
            ..caller()
        },
        Caller {
            world: World::Isolated(3),
            ..caller()
        },
    ] {
        assert_eq!(binding.storage(&sender), Err(Denied::WrongCaller));
        assert_eq!(
            binding.before_resolve(&sender, PUBLIC),
            Err(Denied::WrongCaller)
        );
        assert!(matches!(
            binding.before_connect(&sender, PUBLIC, &[ip("1.1.1.1")]),
            Err(Denied::WrongCaller)
        ));
    }
    for world in [World::Page, World::Isolated(0)] {
        assert!(matches!(
            approved.bind(Caller { world, ..caller() }, CODE, &[]),
            Err(Denied::MainWorld)
        ));
    }
    let mut opaque = caller();
    opaque.frame.origin = None;
    assert!(matches!(
        approved.bind(opaque, CODE, &[]),
        Err(Denied::UnknownOrigin)
    ));
    assert!(matches!(
        approved.bind(
            Caller {
                script: 44,
                ..caller()
            },
            CODE,
            &[]
        ),
        Err(Denied::WrongCaller)
    ));
}

#[test]
fn no_storage_or_network_without_a_grant_and_no_private_network() {
    let approved = Review::inspect(CODE, &[], sites(), false, &[])
        .unwrap()
        .approve(1);
    let binding = approved.bind(caller(), CODE, &[]).unwrap();
    assert_eq!(binding.storage(&caller()), Err(Denied::NotGranted));
    assert_eq!(
        binding.before_resolve(&caller(), PUBLIC),
        Err(Denied::Destination)
    );
    let mut private = caller();
    private.frame.navigation.private = true;
    let approved = approval(&["*"]);
    let binding = approved.bind(private.clone(), CODE, &[]).unwrap();
    assert_eq!(binding.storage(&private), Ok(Storage::PrivateWindowOnly));
    assert_eq!(
        binding.before_resolve(&private, PUBLIC),
        Err(Denied::PrivateNetwork)
    );
    assert!(matches!(
        binding.before_connect(&private, PUBLIC, &[ip("1.1.1.1")]),
        Err(Denied::PrivateNetwork)
    ));
}

#[test]
fn check_each_redirect_before_dns_and_again_with_all_peers() {
    let approved = approval(&["cdn.example"]);
    let binding = approved.bind(caller(), CODE, &[]).unwrap();
    let c = caller();
    let public = [ip("1.1.1.1"), ip("2606:4700:4700::1111")];
    let first = binding.before_resolve(&c, PUBLIC).unwrap();
    let hop = binding.before_connect(&c, PUBLIC, &public).unwrap();
    assert_eq!(hop.url(), &first);
    assert_eq!(hop.peers(), &public);
    assert!(
        binding
            .before_resolve(&c, "https://sub.cdn.example/")
            .is_ok()
    );
    for redirect in [
        "https://other.example/",
        "https://notcdn.example/",
        "https://cdn.example.other/",
        "http://localhost/",
        "file:///local",
        "https://name@cdn.example/",
    ] {
        assert_eq!(
            binding.before_resolve(&c, redirect),
            Err(Denied::Destination)
        );
        assert!(matches!(
            binding.before_connect(&c, redirect, &public),
            Err(Denied::Destination)
        ));
    }
    assert!(matches!(
        binding.before_connect(&c, PUBLIC, &[]),
        Err(Denied::Resolution)
    ));
    for address in [
        "127.0.0.1",
        "10.0.0.5",
        "172.16.0.1",
        "192.168.0.1",
        "169.254.0.1",
        "100.64.0.1",
        "0.0.0.0",
        "::1",
        "fc00::1",
        "fe80::34",
        "::ffff:127.0.0.1",
        "64:ff9b::7f00:1",
        "2001:db8::8",
        "ff02::1",
    ] {
        assert!(
            matches!(
                binding.before_connect(&c, PUBLIC, &[public[0], ip(address)]),
                Err(Denied::Resolution)
            ),
            "{address}"
        );
    }
}

#[test]
fn wildcard_never_implies_local_and_exact_ip_cannot_change_peers() {
    let approved = approval(&["*"]);
    let binding = approved.bind(caller(), CODE, &[]).unwrap();
    assert!(binding.before_resolve(&caller(), PUBLIC).is_ok());
    for name in [
        "localhost",
        "LOCALHOST.",
        "printer",
        "a.localhost",
        "local.lan",
        "thing.internal",
        "printer.local",
        "router.home.arpa",
        "127.1",
        "2130706433",
        "0x7f000001",
        "127.0.0.1",
        "[::1]",
        "[::ffff:7f00:1]",
        "192.168.1.1",
    ] {
        assert_eq!(
            binding.before_resolve(&caller(), &format!("http://{name}/")),
            Err(Denied::Destination),
            "{name}"
        );
    }
    let local = approval(&["127.0.0.1", "::1", "router.local"]);
    let scoped = local.bind(caller(), CODE, &[]).unwrap();
    assert!(
        scoped
            .before_connect(&caller(), "http://127.0.0.1/", &[ip("127.0.0.1")])
            .is_ok()
    );
    assert!(
        scoped
            .before_connect(&caller(), "http://[::1]/", &[ip("::1")])
            .is_ok()
    );
    assert!(
        scoped
            .before_connect(&caller(), "http://router.local/", &[ip("192.168.0.2")])
            .is_ok()
    );
    assert!(matches!(
        scoped.before_connect(&caller(), "http://127.0.0.1/", &[ip("10.0.0.8")]),
        Err(Denied::Resolution)
    ));
    assert_eq!(
        scoped.before_resolve(&caller(), "http://other.router.local/"),
        Err(Denied::Destination)
    );
}

#[test]
fn match_rules_are_bounded_tied_to_origin_and_exclusion_wins() {
    for source in [
        "file://*/*",
        "*://name@host/*",
        "*://login.*/",
        "*://login.example:8080/*",
        "/script-regex/",
    ] {
        assert!(Sites::new(&[source], &[], false).is_err(), "{source}");
    }
    assert!(Sites::new(&[&format!("*://*/{}", "a".repeat(1001))], &[], false).is_err());
    let approved = approval(&["*"]);
    for address in [
        "https://login.example/articles/private/doc",
        "https://login.example/home",
        "https://other.example/articles/a",
        "https://login.example:8443/articles/a",
        "http://login.example/articles/a",
        &format!("https://login.example/articles/{}", "a".repeat(2048)),
    ] {
        let other = Caller {
            committed_url: address.into(),
            ..caller()
        };
        assert!(
            matches!(approved.bind(other, CODE, &[]), Err(Denied::OutsideSites)),
            "{address}"
        );
    }
    let top_only = Sites::new(&["https://*.example/articles/*"], &[], true).unwrap();
    let approved = Review::inspect(CODE, &[], top_only, false, &[])
        .unwrap()
        .approve(1);
    assert!(matches!(
        approved.bind(caller(), CODE, &[]),
        Err(Denied::OutsideSites)
    ));
    let mut top = caller();
    top.frame.document = top.frame.navigation.top_document;
    assert!(approved.bind(top, CODE, &[]).is_ok());
}

#[test]
fn page_world_needs_reviewed_scope_even_without_a_bridge() {
    let page = Caller {
        world: World::Page,
        ..caller()
    };
    let approved = Review::inspect(CODE, &[], sites(), false, &[])
        .unwrap()
        .approve(1);
    assert!(approved.authorize_execution(&page, CODE, &[]).is_ok());
    assert!(matches!(
        approved.bind(page.clone(), CODE, &[]),
        Err(Denied::MainWorld)
    ));
    let privileged = approval(&["*"]);
    assert_eq!(
        privileged.authorize_execution(&page, CODE, &[]),
        Err(Denied::MainWorld)
    );
    let elsewhere = Caller {
        committed_url: "https://login.example/articles/private".into(),
        ..page
    };
    assert_eq!(
        approved.authorize_execution(&elsewhere, CODE, &[]),
        Err(Denied::OutsideSites)
    );
}
