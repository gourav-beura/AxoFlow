//! Which addresses a service may have: `https`, or plain `http` to this machine, which the tests use.

use std::net::IpAddr;

/// An address, taken apart. The path holds no leading or trailing slash.
#[derive(Debug)]
pub(crate) struct Address<'a> {
    pub scheme: &'a str,
    pub authority: &'a str,
    pub path: &'a str,
}

impl Address<'_> {
    /// `scheme://authority/path`, with no slash at the end.
    pub fn base(scheme: &str, authority: &str, path: &str) -> String {
        if path.is_empty() {
            format!("{scheme}://{authority}")
        } else {
            format!("{scheme}://{authority}/{path}")
        }
    }
}

/// Reads `scheme://authority[/path]`. A user name, a query, a fragment, white space and a path segment other than
/// letters, digits, hyphens and underscores are refused.
pub(crate) fn parse(text: &str) -> Option<Address<'_>> {
    let (scheme, rest) = text.split_once("://")?;
    let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
    let path = path.strip_suffix('/').unwrap_or(path);
    let plain = |segment: &str| {
        !segment.is_empty()
            && segment
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    };
    if !path.is_empty() && !path.split('/').all(plain) {
        return None;
    }
    let (host, port) = host_and_port(authority)?;
    let number = |port: &str| {
        port.bytes().all(|byte| byte.is_ascii_digit())
            && port.parse::<u16>().is_ok_and(|port| port != 0)
    };
    if port.is_some_and(|port| !number(port)) {
        return None;
    }
    let local = host == "localhost"
        || host
            .parse::<IpAddr>()
            .is_ok_and(|address| address.is_loopback());
    match scheme {
        "https" => {}
        "http" if local => {}
        _ => return None,
    }
    Some(Address {
        scheme,
        authority,
        path,
    })
}

/// The host, without the brackets of an IPv6 address, and the port's text when there is one.
fn host_and_port(authority: &str) -> Option<(&str, Option<&str>)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']')?;
        host.parse::<std::net::Ipv6Addr>().ok()?;
        return match after.strip_prefix(':') {
            Some(port) => Some((host, Some(port))),
            None => after.is_empty().then_some((host, None)),
        };
    }
    let (host, port) = match authority.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (authority, None),
    };
    let named = !host.is_empty()
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.');
    named.then_some((host, port))
}
