//! Sessions and reset codes: the random secrets, the cookie that carries a session, and the check in front of the API
//! (docs/adr/0047-accounts.md). Postgres holds only the SHA-256 of a token or a code.

use axoflow_db::{Owner, Store};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderValue, Method, header};
use axum::middleware::Next;
use axum::response::Response;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

use crate::writes::{internal, signed_out};

/// The session cookie. The `__Host-` prefix makes a browser refuse it unless it is `Secure`, for this host only and
/// for every path.
pub const COOKIE: &str = "__Host-axoflow_session";

/// The header in which a page names the account it shows: the email in base64url, because a header holds no other text.
pub const ACCOUNT_HEADER: &str = "axoflow-account";

const TOKEN_BYTES: usize = 32;

/// Set with the token, for the 30 days a session lasts.
const ATTRIBUTES: &str = "Path=/; Secure; HttpOnly; SameSite=Strict";
const MAX_AGE_SECONDS: u32 = 30 * 24 * 60 * 60;

/// The characters of a reset code: no I, L, O or U, so it can be read out without confusion.
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_CHARS: usize = 16;

/// The operating system gave no random bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct NoRandom;

/// The SHA-256 that stands for a token or a code in the database.
pub fn hash_secret(secret: &str) -> [u8; 32] {
    Sha256::digest(secret.as_bytes()).into()
}

/// Put in front of the stored hash, so that the trace session ID is no hash that anything else holds.
const TRACE_SESSION_LABEL: &[u8] = b"axoflow-trace-session-v1:";

/// The ID that the traces of one sign-in share (docs/adr/0056-trace-users-and-sessions.md): 64 hex characters made from
/// the stored hash of the session token. It cannot be turned back into either, and it opens nothing.
pub fn trace_session_id(session: &[u8; 32]) -> String {
    Sha256::new()
        .chain_update(TRACE_SESSION_LABEL)
        .chain_update(session)
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// A new session token of 256 random bits, and its hash.
pub fn new_token() -> Result<(String, [u8; 32]), NoRandom> {
    let mut bytes = [0u8; TOKEN_BYTES];
    getrandom::fill(&mut bytes).map_err(|_| NoRandom)?;
    let token = URL_SAFE_NO_PAD.encode(bytes);
    let hash = hash_secret(&token);
    Ok((token, hash))
}

/// The hash of the request's session token. None for no session cookie, for two, and for one that is not a token.
/// Other cookies of the host are passed over, whatever bytes they hold.
pub fn token_hash(headers: &HeaderMap) -> Option<[u8; 32]> {
    let mut found = headers
        .get_all(header::COOKIE)
        .iter()
        .flat_map(|value| value.as_bytes().split(|byte| *byte == b';'))
        .filter_map(|pair| {
            pair.trim_ascii()
                .strip_prefix(COOKIE.as_bytes())?
                .strip_prefix(b"=")
        });
    let (Some(only), None) = (found.next(), found.next()) else {
        return None;
    };
    let token = core::str::from_utf8(only).ok()?;
    let bytes = URL_SAFE_NO_PAD.decode(token).ok()?;
    (bytes.len() == TOKEN_BYTES).then(|| hash_secret(token))
}

/// The `Set-Cookie` value for a new session. None only for a token that no header can hold.
pub(crate) fn set_cookie(token: &str) -> Option<HeaderValue> {
    HeaderValue::from_str(&format!(
        "{COOKIE}={token}; {ATTRIBUTES}; Max-Age={MAX_AGE_SECONDS}"
    ))
    .ok()
}

/// The `Set-Cookie` value that removes the cookie.
pub(crate) fn clear_cookie() -> Option<HeaderValue> {
    HeaderValue::from_str(&format!("{COOKIE}=; {ATTRIBUTES}; Max-Age=0")).ok()
}

/// A new reset code of 80 random bits, in four groups.
pub fn new_reset_code() -> Result<String, NoRandom> {
    let mut bytes = [0u8; CODE_CHARS];
    getrandom::fill(&mut bytes).map_err(|_| NoRandom)?;
    let mut code = String::new();
    for (index, byte) in bytes.iter().enumerate() {
        if index > 0 && index % 4 == 0 {
            code.push('-');
        }
        // 32 divides 256, so every character is as likely as any other.
        code.push(char::from(CODE_ALPHABET[usize::from(byte % 32)]));
    }
    Ok(code)
}

/// The hash of a reset code as typed: letter case, spaces and hyphens do not matter. None for text that is no code.
pub fn reset_code_hash(text: &str) -> Option<[u8; 32]> {
    let code: String = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    let valid = code.len() == CODE_CHARS && code.bytes().all(|byte| CODE_ALPHABET.contains(&byte));
    valid.then(|| hash_secret(&code))
}

/// True for the API requests that are answered without a session: the session read, which answers for itself, sign
/// up, log in and the password reset.
fn is_public(method: &Method, path: &str) -> bool {
    match path {
        "/api/session" => method == Method::GET || method == Method::HEAD || method == Method::POST,
        "/api/accounts" | "/api/password-reset" => method == Method::POST,
        _ => false,
    }
}

/// Whether the request is meant for the account the session is for. A page holds what it shows, and what is typed into
/// it, for one account, while its cookie is the browser's, which another tab can change. So a write names its account,
/// and a read that names one is checked too, so that another account's data never reaches the page to be saved back.
/// Logout is not asked: it ends whatever session the browser holds.
fn for_this_account(method: &Method, path: &str, headers: &HeaderMap, email: &str) -> bool {
    if path == "/api/session/end" {
        return true;
    }
    let mut named = headers.get_all(ACCOUNT_HEADER).iter();
    match (named.next(), named.next()) {
        (None, _) => method == Method::GET || method == Method::HEAD,
        (Some(only), None) => URL_SAFE_NO_PAD
            .decode(only.as_bytes())
            .is_ok_and(|name| name == email.as_bytes()),
        _ => false,
    }
}

/// The middleware behind the Tailscale and `Host` check: every other `/api` request needs a session, and its handler
/// gets the `Owner`. Without one, or for another account than the request names, nothing else is read or written. The
/// built files need none.
pub(crate) async fn require_session(
    State(store): State<Store>,
    mut request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    let api = path == "/api" || path.starts_with("/api/");
    if !api || is_public(request.method(), path) {
        return next.run(request).await;
    }
    match current(&store, request.headers()).await {
        Ok(Some(owner))
            if for_this_account(request.method(), path, request.headers(), &owner.email) =>
        {
            request.extensions_mut().insert(owner);
            next.run(request).await
        }
        Ok(_) => signed_out(),
        Err(()) => internal("the session"),
    }
}

/// The account the request's cookie signs in. Err for a database that cannot answer, which is logged by its kind.
pub(crate) async fn current(store: &Store, headers: &HeaderMap) -> Result<Option<Owner>, ()> {
    let Some(hash) = token_hash(headers) else {
        return Ok(None);
    };
    store.session(hash).await.map_err(|_| {
        eprintln!("dashboard: the session failed: the database could not be read");
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers(cookies: &[&str]) -> HeaderMap {
        let mut headers = HeaderMap::new();
        for cookie in cookies {
            headers.append(header::COOKIE, HeaderValue::from_str(cookie).unwrap());
        }
        headers
    }

    #[test]
    fn one_well_formed_session_cookie_counts_and_nothing_else() {
        let (token, hash) = new_token().unwrap();
        let ours = format!("{COOKIE}={token}");
        assert_eq!(token_hash(&headers(&[&ours])), Some(hash));
        let among = format!("theme=dark; {ours}; other=1");
        assert_eq!(token_hash(&headers(&[&among])), Some(hash));
        let split = headers(&["theme=dark", &ours]);
        assert_eq!(token_hash(&split), Some(hash));
        let twice = format!("{ours}; {ours}");
        for cookies in [
            vec![],
            vec![twice.as_str()],
            vec![ours.as_str(), ours.as_str()],
            vec!["__Host-axoflow_session=short"],
            vec!["__Host-axoflow_session="],
            vec!["axoflow_session=abc"],
        ] {
            assert_eq!(token_hash(&headers(&cookies)), None, "{cookies:?}");
        }
    }

    #[test]
    fn a_reset_code_is_read_without_case_spaces_or_hyphens() {
        let code = new_reset_code().unwrap();
        assert_eq!(code.len(), 19, "{code}");
        let hash = reset_code_hash(&code).unwrap();
        let typed = format!(" {} ", code.to_lowercase().replace('-', " "));
        assert_eq!(reset_code_hash(&typed), Some(hash));
        for text in ["", "ABCD", "IIII-IIII-IIII-IIII"] {
            assert_eq!(reset_code_hash(text), None, "{text}");
        }
    }

    #[test]
    fn a_write_names_the_session_s_account_and_a_read_that_names_one_is_checked() {
        let named = |names: &[&str]| {
            let mut headers = HeaderMap::new();
            for name in names {
                let value = URL_SAFE_NO_PAD.encode(name);
                headers.append(ACCOUNT_HEADER, HeaderValue::from_str(&value).unwrap());
            }
            headers
        };
        let asked = |method: &Method, path: &str, names: &[&str]| {
            for_this_account(method, path, &named(names), "zoë@example.com")
        };
        let own = "zoë@example.com";
        for method in [Method::GET, Method::POST] {
            assert!(asked(&method, "/api/profile", &[own]));
            assert!(!asked(&method, "/api/profile", &["ada@example.com"]));
            assert!(!asked(&method, "/api/profile", &[own, own]));
        }
        assert!(asked(&Method::GET, "/api/profile", &[]));
        assert!(!asked(&Method::POST, "/api/profile", &[]));
        assert!(asked(&Method::POST, "/api/session/end", &[]));
    }

    #[test]
    fn two_tokens_differ() {
        assert_ne!(new_token().unwrap().0, new_token().unwrap().0);
    }
}
