// SPDX-License-Identifier: MPL-2.0

use url::Url;

pub(crate) const MAX_URL_BYTES: usize = 8192;

/// Input must already be a browser-committed, absolute HTTP(S) URL.
/// Never treat a URL string as evidence of a document's security origin.
pub(crate) fn web_url(input: &str) -> Option<Url> {
    if input.len() > MAX_URL_BYTES || input.bytes().any(|c| c <= 0x20 || c == 0x7f || c == b'\\') {
        return None;
    }
    let (scheme, rest) = input.split_once("://")?;
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https"))
        || rest.starts_with('/')
        || rest.split(['/', '?', '#']).next()?.contains('@')
    {
        return None;
    }
    let url = Url::parse(input).ok()?;
    if host(&url).is_empty() {
        return None;
    }
    Some(url)
}

/// Canonicalize a bare hostname without accepting paths, user info or a port.
#[cfg(any(feature = "recall", feature = "scripts"))]
pub(crate) fn domain(input: &str) -> Option<String> {
    if input.is_empty()
        || input.contains(['/', '\\', '@', '?', '#', '%'])
        || (input.contains(':') && !(input.starts_with('[') && input.ends_with(']')))
    {
        return None;
    }
    let url = web_url(&format!("https://{input}/"))?;
    Some(host(&url).to_owned())
}

pub(crate) fn host(url: &Url) -> &str {
    url.host_str().unwrap_or_default().trim_end_matches('.')
}

#[cfg(feature = "recall")]
pub(crate) fn site(url: &Url) -> &str {
    let h = host(url);
    psl::domain_str(h).unwrap_or(h)
}

#[cfg(any(feature = "recall", feature = "scripts"))]
pub(crate) fn matches_host(host: &str, scope: &str) -> bool {
    host == scope
        || host
            .strip_suffix(scope)
            .is_some_and(|prefix| prefix.ends_with('.'))
}
