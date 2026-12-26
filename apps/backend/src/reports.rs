//! Error and usage reports (docs/adr/0057-reporting-through-the-backend.md): `POST /api/reports`, which the dashboard
//! sends a page view or an error to, the middleware that reports a dashboard answer of 500 to 599, the panic hook and
//! `check-reporting`. No report holds an error's text, a real path, an account or anything a person typed.

use std::sync::Arc;

use axoflow_reporting::{ErrorName, Fault, Frame, Method, Outcome, Page, Reporter};
use axum::Extension;
use axum::extract::{MatchedPath, Request, State};
use axum::http::{self, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde::Deserialize;

use crate::access::Access;
use crate::settings::ReportingSettings;
use crate::writes::{accept, invalid};

/// The largest report, in bytes.
const LIMIT: usize = 8 * 1024;
/// The most frames of one error.
const MAX_FRAMES: usize = 10;

/// The reporter these settings name, which is off when there are none. A wrong setting gets one line that names it.
pub fn start(settings: &ReportingSettings) -> Reporter {
    for problem in settings.problems() {
        eprintln!("reporting: not set up: {problem}");
    }
    Reporter::start(
        settings.glitchtip().cloned(),
        settings.umami().cloned(),
        settings.release(),
        Arc::new(|line: &str| eprintln!("{line}")),
    )
}

/// Reports each panic's file and line, never its text, and then runs the hook that was set before. Nothing is set when
/// errors are not reported.
pub fn report_panics(reporter: Reporter) {
    if !reporter.takes_errors() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some(location) = info.location() {
            reporter.error(Fault::Panic {
                file: location.file().to_string(),
                line: location.line(),
            });
        }
        previous(info);
    }));
}

/// The dashboard's router with reporting: the route gets the reporter, and every answer of 500 to 599 is reported. It
/// goes outside the access and session checks.
pub fn with_reporter(app: axum::Router, reporter: Reporter) -> axum::Router {
    app.layer(Extension(reporter.clone()))
        .layer(middleware::from_fn_with_state(reporter, report_failures))
}

async fn report_failures(
    State(reporter): State<Reporter>,
    request: Request,
    next: Next,
) -> Response {
    let method = method_of(request.method());
    // The route's pattern, such as `/api/jobs/{id}`, and never the path that was asked for.
    let route = request
        .extensions()
        .get::<MatchedPath>()
        .map(|path| path.as_str().to_string());
    let response = next.run(request).await;
    let status = response.status();
    if status.is_server_error() {
        reporter.error(Fault::Answer {
            method,
            status: status.as_u16(),
            route,
        });
    }
    response
}

fn method_of(method: &http::Method) -> Method {
    match method.as_str() {
        "GET" => Method::Get,
        "HEAD" => Method::Head,
        "POST" => Method::Post,
        "PUT" => Method::Put,
        "PATCH" => Method::Patch,
        "DELETE" => Method::Delete,
        "OPTIONS" => Method::Options,
        _ => Method::Other,
    }
}

/// The route the dashboard sends its reports to. It needs a session, as every other write does.
pub(crate) fn routes(access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/reports", post(report))
        .with_state(access)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Report {
    Page {
        page: Page,
    },
    Error {
        page: Page,
        name: ErrorName,
        frames: Vec<ReportedFrame>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReportedFrame {
    file: String,
    line: u32,
    position: u32,
}

/// Takes one report and answers 204, whether or not anything can be sent, so that it cannot report itself.
async fn report(
    State(access): State<Arc<Access>>,
    reporter: Option<Extension<Reporter>>,
    request: Request,
) -> Response {
    let report: Report = match accept(&access, request, LIMIT).await {
        Ok(report) => report,
        Err(refused) => return refused,
    };
    let reporter = reporter.map_or_else(Reporter::off, |Extension(reporter)| reporter);
    match report {
        Report::Page { page } => reporter.page(page),
        Report::Error { page, name, frames } => {
            let count = frames.len();
            let frames: Option<Vec<Frame>> = frames
                .iter()
                .map(|frame| Frame::new(&frame.file, frame.line, frame.position))
                .collect();
            match frames {
                Some(frames) if count <= MAX_FRAMES => {
                    reporter.error(Fault::Browser { page, name, frames });
                }
                _ => return invalid("The request is not valid."),
            }
        }
    }
    StatusCode::NO_CONTENT.into_response()
}

/// `check-reporting`: one line for each service, and an error when a send failed. It needs no database.
pub async fn check_reporting(settings: ReportingSettings) -> Result<(), String> {
    let reporter = start(&settings);
    let check = tokio::task::spawn_blocking(move || reporter.check())
        .await
        .map_err(|_| "the check could not run".to_string())?;
    let mut failed = false;
    for (service, outcome) in [("GlitchTip", check.glitchtip), ("Umami", check.umami)] {
        match outcome {
            Outcome::Sent => println!("{service}: sent"),
            Outcome::Off => println!("{service}: off"),
            Outcome::Failed(failure) => {
                failed = true;
                println!("{service}: failed: {failure}");
            }
        }
    }
    if failed {
        Err("check-reporting: a report was not sent".to_string())
    } else {
        Ok(())
    }
}
