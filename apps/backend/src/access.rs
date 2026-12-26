//! The dashboard's first check: a Tailscale user, and one `Host` name. It runs in front of every request to the
//! dashboard listener, before a route, a file or the store is reached, so no path or method is outside it. It keeps the
//! dashboard to the tailnet and says nothing about which account is asking: `session.rs` does that.
//!
//! Tailscale Serve sets `Tailscale-User-Login` for a tailnet user, never for Funnel, and removes any the client sent. A
//! request with no such header, an empty one, two of them, or one that is not a login is refused. So is a request whose
//! `Host` is not the dashboard's own name or a loopback name. The refusal names nothing: it is the same for every
//! reason. The configured login matters only while no account exists: it alone may create the first one.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

use crate::http::LOOPBACK_HOSTS;
use crate::settings::Dashboard;

/// The header Tailscale Serve sets to the caller's login.
pub const LOGIN_HEADER: &str = "tailscale-user-login";

/// The body of every refusal. It names no login and no host.
pub const FORBIDDEN_BODY: &str =
    "{\"code\":\"forbidden\",\"message\":\"This address may not use the dashboard.\"}";

/// What a request must carry to be answered, and the login that may create the first account.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Access {
    login: String,
    /// Each entry is a lower-case host name, with an optional port. A port-less entry matches any port.
    hosts: Vec<String>,
}

impl Access {
    /// The check for the settings given. The loopback names are always accepted, so the extra names only add to them.
    pub fn new(dashboard: &Dashboard) -> Access {
        let hosts = LOOPBACK_HOSTS
            .iter()
            .map(|host| (*host).to_string())
            .chain(dashboard.hosts.iter().cloned())
            .collect();
        Access {
            login: dashboard.login.to_ascii_lowercase(),
            hosts,
        }
    }

    /// True when the request has a Tailscale user's login and an allowed `Host`.
    pub fn allows(&self, headers: &HeaderMap) -> bool {
        self.host_allowed(headers) && tailscale_login(headers).is_some()
    }

    /// True when the request comes from the owner's Tailscale login, in any ASCII letter case.
    pub fn is_owner(&self, headers: &HeaderMap) -> bool {
        tailscale_login(headers).is_some_and(|login| login.eq_ignore_ascii_case(&self.login))
    }

    /// True when a write comes from the dashboard's own page: exactly one `Origin`, which is `https://` and the
    /// request's own allowed `Host`, or `http://` and it for a loopback name. A form or script on another site sends
    /// that site's origin, or `null`.
    pub fn same_origin(&self, headers: &HeaderMap) -> bool {
        if !self.host_allowed(headers) {
            return false;
        }
        let mut origins = headers.get_all(header::ORIGIN).iter();
        let (Some(only), None) = (origins.next(), origins.next()) else {
            return false;
        };
        let (Ok(origin), Some(host)) = (
            only.to_str(),
            headers
                .get(header::HOST)
                .and_then(|value| value.to_str().ok()),
        ) else {
            return false;
        };
        let host = host.to_ascii_lowercase();
        let loopback = split_host(&host).is_some_and(|(name, _)| LOOPBACK_HOSTS.contains(&name));
        let origin = origin.to_ascii_lowercase();
        origin == format!("https://{host}") || (loopback && origin == format!("http://{host}"))
    }

    fn host_allowed(&self, headers: &HeaderMap) -> bool {
        let mut values = headers.get_all(header::HOST).iter();
        let (Some(only), None) = (values.next(), values.next()) else {
            return false;
        };
        let Ok(text) = only.to_str() else {
            return false;
        };
        let host = text.to_ascii_lowercase();
        let Some((name, port)) = split_host(&host) else {
            return false;
        };
        self.hosts.iter().any(|entry| match split_host(entry) {
            Some((entry_name, None)) => entry_name == name,
            Some((entry_name, Some(entry_port))) => entry_name == name && port == Some(entry_port),
            None => false,
        })
    }
}

/// The one `Tailscale-User-Login` of the request: visible ASCII with one `@`, so not a list, and not a name Serve
/// had to encode. None for no header, two, or anything else.
fn tailscale_login(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(LOGIN_HEADER).iter();
    let (Some(only), None) = (values.next(), values.next()) else {
        return None;
    };
    let login = only.to_str().ok()?;
    let (name, domain) = login.split_once('@')?;
    let visible = login
        .bytes()
        .all(|byte| (0x21..=0x7e).contains(&byte) && byte != b',');
    (visible && !name.is_empty() && !domain.is_empty() && !domain.contains('@')).then_some(login)
}

/// Splits a `Host` value into its name and its port. A bracketed IPv6 name is read between the brackets. A name with no
/// colon has no port. Anything else (an empty name, a bad port, a second colon outside brackets) is None.
fn split_host(text: &str) -> Option<(&str, Option<u16>)> {
    if let Some(rest) = text.strip_prefix('[') {
        let (name, after) = rest.split_once(']')?;
        return match after {
            "" => Some((name, None)),
            _ => Some((name, Some(parse_port(after.strip_prefix(':')?)?))),
        };
    }
    match text.matches(':').count() {
        0 if !text.is_empty() => Some((text, None)),
        1 => {
            let (name, port) = text.split_once(':')?;
            if name.is_empty() {
                return None;
            }
            Some((name, Some(parse_port(port)?)))
        }
        // Several colons outside brackets: a bare IPv6 address, as the loopback entry `::1` gives.
        _ if !text.is_empty() => Some((text, None)),
        _ => None,
    }
}

fn parse_port(text: &str) -> Option<u16> {
    if text.is_empty() || !text.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    text.parse::<u16>().ok().filter(|port| *port != 0)
}

/// The middleware: passes the request on when `Access::allows` says so, and answers 403 otherwise.
pub async fn require_access(
    State(access): State<Arc<Access>>,
    request: Request,
    next: Next,
) -> Response {
    if access.allows(request.headers()) {
        next.run(request).await
    } else {
        forbidden()
    }
}

/// The 403 answer: JSON, the contract's `forbidden` error, and no caching.
pub fn forbidden() -> Response {
    (
        StatusCode::FORBIDDEN,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        FORBIDDEN_BODY,
    )
        .into_response()
}
