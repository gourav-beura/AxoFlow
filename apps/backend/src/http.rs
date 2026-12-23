//! The HTTP side: the MCP endpoint at `/mcp`, and the check that every request carries the token.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{StatusCode, header::AUTHORIZATION};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use rmcp::transport::streamable_http_server::session::local::LocalSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use subtle::ConstantTimeEq;

use crate::stations::Stations;
use crate::tools::Tools;

/// The endpoint's path. MCP's streamable HTTP transport answers POST and GET here.
pub const MCP_PATH: &str = "/mcp";

/// The `Host` names the endpoint always accepts. They are the names a process on this machine uses.
pub const LOOPBACK_HOSTS: [&str; 3] = ["localhost", "127.0.0.1", "::1"];

/// The router: the MCP endpoint, behind the token check. A request without the token, or with another one, gets 401
/// and no tool runs. A request whose `Host` is not a loopback name, nor one of `extra_hosts`, gets 403 and no tool runs.
/// `extra_hosts` only adds to the loopback names: the default list of the SDK is replaced, so it cannot be emptied
/// to switch the check off.
pub fn router<S: Stations>(
    tools: Tools<S>,
    token: String,
    extra_hosts: Vec<String>,
) -> axum::Router {
    let allowed_hosts: Vec<String> = LOOPBACK_HOSTS
        .iter()
        .map(|host| (*host).to_string())
        .chain(extra_hosts)
        .collect();
    let service = StreamableHttpService::new(
        move || Ok(tools.clone()),
        Arc::new(LocalSessionManager::default()),
        StreamableHttpServerConfig::default()
            .with_allowed_hosts(allowed_hosts)
            .with_legacy_session_mode(false)
            .with_json_response(true),
    );
    axum::Router::new()
        .route_service(MCP_PATH, service)
        .layer(middleware::from_fn_with_state(
            Arc::new(token),
            require_token,
        ))
}

/// Lets a request through only when its `Authorization` header is `Bearer` followed by the token. The comparison takes
/// the same time whatever the token's content.
async fn require_token(
    State(expected): State<Arc<String>>,
    request: Request,
    next: Next,
) -> Response {
    let presented = request
        .headers()
        .get(AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    let allowed =
        presented.is_some_and(|token| bool::from(token.as_bytes().ct_eq(expected.as_bytes())));
    if allowed {
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}
