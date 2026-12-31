//! The settings the tools server takes from the environment. `serve` refuses to start when one is missing or invalid,
//! and names it without printing its value: the token and the database password never reach a message.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

use axoflow_reporting::{Dsn, Umami};
use axoflow_storage::Storage;

/// The address when `AXOFLOW_TOOLS_ADDR` is not set. Loopback only.
pub const DEFAULT_ADDR: &str = "127.0.0.1:8787";

/// The address when `AXOFLOW_DASHBOARD_ADDR` is not set: the local one, which Vite's development proxy calls. The server
/// sets its own (8131) in the Compose file. Loopback only, and separate from the tools address.
pub const DEFAULT_DASHBOARD_ADDR: &str = "127.0.0.1:8788";

/// The shortest token the endpoint accepts.
pub const MIN_TOKEN_CHARS: usize = 32;

/// The one station set this build runs.
pub const STAND_IN: &str = "stand-in";

/// The value `seed-test-env` requires. Stand-in stations and loopback stores are also the server `backend.env`, so
/// this extra flag is what keeps `docker exec` of the command from writing the invented account there.
pub const TEST_ENV: &str = "1";

/// The settings a process needs. Commands need only the database; `serve` needs all of them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub database_url: String,
    pub addr: SocketAddr,
    pub token: String,
    /// The extra `Host` names the endpoint accepts, from `AXOFLOW_TOOLS_HOSTS`. The loopback names are always
    /// accepted as well, so this list only adds to them.
    pub hosts: Vec<String>,
    /// The dashboard listener: the login that may create the first account, its address and host names, and the built
    /// files it serves.
    pub dashboard: Dashboard,
    /// The Claude API key, from `ANTHROPIC_API_KEY`. None, when it is not set or blank, reads no résumés.
    pub anthropic_api_key: Option<ApiKey>,
    /// The object store that holds the résumé files. None, when none of its four variables is set, reads no résumés.
    pub storage: Option<StorageSettings>,
    /// Whether the company boards are read three times a day, from `AXOFLOW_PULL_JOBS`. Off when it is not set.
    pub pull_jobs: bool,
    /// The Langfuse that gets a trace of each model call. None, when none of its three variables is set, sends nothing.
    pub tracing: Option<TracingSettings>,
    /// Where errors and page views are reported. A wrong setting turns its service off and never stops the start.
    pub reporting: ReportingSettings,
    /// Server master switch for a real delegated click. Off unless `AXOFLOW_DELEGATED_SUBMIT_MASTER` is `on`.
    pub delegated_submit_master: bool,
}

/// The settings of reporting (docs/adr/0057-reporting-through-the-backend.md), and the deployed commit that an error
/// names. Its `Debug` output holds no key, ID or address.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct ReportingSettings {
    glitchtip: Option<Dsn>,
    umami: Option<Umami>,
    release: Option<String>,
    problems: Vec<ConfigError>,
}

impl core::fmt::Debug for ReportingSettings {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("ReportingSettings(..)")
    }
}

impl ReportingSettings {
    /// Reads `GLITCHTIP_DSN`, `UMAMI_URL` and `UMAMI_WEBSITE_ID`. Blank is not set. It does not fail: each wrong or
    /// missing setting is a problem that names it, and never its value.
    pub fn from_lookup(get: &impl Fn(&str) -> Option<String>) -> ReportingSettings {
        let set = |name: &str| {
            get(name)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        };
        let mut problems = Vec::new();
        let glitchtip = set("GLITCHTIP_DSN").and_then(|text| {
            let dsn = Dsn::parse(&text);
            if dsn.is_none() {
                problems.push(ConfigError::Invalid {
                    name: "GLITCHTIP_DSN",
                    reason: "must be https://key@host/project, with a project that is a whole number above 0",
                });
            }
            dsn
        });
        let umami = match (set("UMAMI_URL"), set("UMAMI_WEBSITE_ID")) {
            (None, None) => None,
            (None, Some(_)) => {
                problems.push(ConfigError::Missing("UMAMI_URL"));
                None
            }
            (Some(_), None) => {
                problems.push(ConfigError::Missing("UMAMI_WEBSITE_ID"));
                None
            }
            (Some(url), Some(website)) => {
                let umami = Umami::new(&url, &website);
                if umami.is_none() {
                    problems.push(if Umami::valid_url(&url) {
                        ConfigError::Invalid {
                            name: "UMAMI_WEBSITE_ID",
                            reason: "must be the website's ID, a UUID",
                        }
                    } else {
                        ConfigError::Invalid {
                            name: "UMAMI_URL",
                            reason: "must be an https address with no user name, query or fragment",
                        }
                    });
                }
                umami
            }
        };
        ReportingSettings {
            glitchtip,
            umami,
            release: set(RELEASE_NAME),
            problems,
        }
    }

    pub fn glitchtip(&self) -> Option<&Dsn> {
        self.glitchtip.as_ref()
    }

    pub fn umami(&self) -> Option<&Umami> {
        self.umami.as_ref()
    }

    pub fn release(&self) -> Option<&str> {
        self.release.as_deref()
    }

    /// The settings that are wrong, each of which leaves its service off.
    pub fn problems(&self) -> &[ConfigError] {
        &self.problems
    }
}

/// The three settings of tracing, and the deployed commit that each trace names. The three are set together or not at
/// all. Its `Debug` output holds no key and no address.
#[derive(Clone, PartialEq, Eq)]
pub struct TracingSettings {
    url: String,
    project_id: String,
    secret_key: ApiKey,
    release: Option<String>,
}

/// The deployed commit, which the image sets. Alone it turns nothing on.
const RELEASE_NAME: &str = "AXOFLOW_RELEASE";

/// A full commit: 40 lower-case hex characters.
fn is_commit(text: &str) -> bool {
    text.len() == 40
        && text
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// The variables of tracing: Langfuse's address on this machine, the project and its secret key.
const TRACING_NAMES: [&str; 3] = [
    "AXOFLOW_LANGFUSE_URL",
    "AXOFLOW_LANGFUSE_PROJECT_ID",
    "AXOFLOW_LANGFUSE_SECRET_KEY",
];

impl core::fmt::Debug for TracingSettings {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("TracingSettings(..)")
    }
}

impl TracingSettings {
    /// None when none of the three is set. When only some are, the first missing one is named, never a value. A
    /// release that is not a commit is left out and stops nothing.
    pub fn from_lookup(
        get: &impl Fn(&str) -> Option<String>,
    ) -> Result<Option<TracingSettings>, ConfigError> {
        let values = TRACING_NAMES.map(|name| {
            get(name)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        });
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        let [url, project_id, secret_key] = values;
        let missing = |index: usize| ConfigError::Missing(TRACING_NAMES[index]);
        let url = url.ok_or_else(|| missing(0))?;
        let project_id = project_id.ok_or_else(|| missing(1))?;
        let secret_key = secret_key
            .as_deref()
            .and_then(ApiKey::new)
            .ok_or_else(|| missing(2))?;
        if !axoflow_langfuse::valid_url(&url) {
            return Err(ConfigError::Invalid {
                name: TRACING_NAMES[0],
                reason: "must be http:// with a loopback IP address, a port and at most a base path, such as http://127.0.0.1:8151/llmops",
            });
        }
        for (index, value) in [(1, project_id.as_str()), (2, secret_key.expose())] {
            if !value.bytes().all(|byte| byte.is_ascii_graphic()) {
                return Err(ConfigError::Invalid {
                    name: TRACING_NAMES[index],
                    reason: "must be visible ASCII with no spaces",
                });
            }
        }
        Ok(Some(TracingSettings {
            url,
            project_id,
            secret_key,
            release: get(RELEASE_NAME).filter(|value| is_commit(value)),
        }))
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub fn project_id(&self) -> &str {
        &self.project_id
    }

    pub fn secret_key(&self) -> &str {
        self.secret_key.expose()
    }

    pub fn release(&self) -> Option<&str> {
        self.release.as_deref()
    }
}

/// The four settings of the object store. They are set together or not at all. Its `Debug` output holds no key.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageSettings {
    endpoint: String,
    bucket: String,
    access_key: ApiKey,
    secret_key: ApiKey,
}

/// The variables of the object store: the address, the bucket and the two credentials.
const STORAGE_NAMES: [&str; 4] = [
    "AXOFLOW_STORAGE_ENDPOINT",
    "AXOFLOW_STORAGE_BUCKET",
    "AXOFLOW_STORAGE_ACCESS_KEY",
    "AXOFLOW_STORAGE_SECRET_KEY",
];

impl StorageSettings {
    /// None when none of the four is set. When only some are, the first missing one is named, never a value.
    pub fn from_lookup(
        get: &impl Fn(&str) -> Option<String>,
    ) -> Result<Option<StorageSettings>, ConfigError> {
        let values = STORAGE_NAMES.map(|name| get(name).filter(|value| !value.trim().is_empty()));
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        let [endpoint, bucket, access_key, secret_key] = values;
        let missing = |index: usize| ConfigError::Missing(STORAGE_NAMES[index]);
        let key = |value: Option<String>, index: usize| {
            value
                .as_deref()
                .and_then(ApiKey::new)
                .ok_or_else(|| missing(index))
        };
        let settings = StorageSettings {
            endpoint: endpoint.ok_or_else(|| missing(0))?,
            bucket: bucket.ok_or_else(|| missing(1))?,
            access_key: key(access_key, 2)?,
            secret_key: key(secret_key, 3)?,
        };
        settings.open()?;
        Ok(Some(settings))
    }

    /// The store these settings name. Nothing is sent.
    pub fn open(&self) -> Result<Storage, ConfigError> {
        Storage::new(
            &self.endpoint,
            &self.bucket,
            self.access_key.expose(),
            self.secret_key.expose(),
        )
        .map_err(|_| ConfigError::Invalid {
            name: "AXOFLOW_STORAGE_ENDPOINT",
            reason: "and AXOFLOW_STORAGE_BUCKET must be http://host:port and a name of lower-case letters, digits and hyphens",
        })
    }
}

/// The apply worker that fills forms: its address and token, from `AXOFLOW_WORKER_URL` and `AXOFLOW_WORKER_TOKEN`
/// (docs/adr/0062-live-filling.md). Its `Debug` output holds neither.
#[derive(Debug, Clone)]
pub struct WorkerSettings(axoflow_worker_client::Worker);

/// The variables of the apply worker.
const WORKER_NAMES: [&str; 2] = ["AXOFLOW_WORKER_URL", "AXOFLOW_WORKER_TOKEN"];

impl WorkerSettings {
    /// None when neither is set, and nothing is then filled. When one is set alone, the other is named.
    pub fn from_lookup(
        get: &impl Fn(&str) -> Option<String>,
    ) -> Result<Option<WorkerSettings>, ConfigError> {
        let values = WORKER_NAMES.map(|name| get(name).filter(|value| !value.trim().is_empty()));
        if values.iter().all(Option::is_none) {
            return Ok(None);
        }
        let [address, token] = values;
        let address = address.ok_or(ConfigError::Missing(WORKER_NAMES[0]))?;
        let token = token.ok_or(ConfigError::Missing(WORKER_NAMES[1]))?;
        axoflow_worker_client::Worker::new(address.trim(), token.trim())
            .map(|worker| Some(WorkerSettings(worker)))
            .map_err(|_| ConfigError::Invalid {
                name: WORKER_NAMES[0],
                reason: "must be http:// with a loopback IP address and a port, and AXOFLOW_WORKER_TOKEN at least 32 visible characters",
            })
    }

    /// The client of the worker these settings name. Nothing has been sent.
    pub fn worker(self) -> axoflow_worker_client::Worker {
        self.0
    }
}

/// A secret key. Its `Debug` output does not hold it, and no message does.
#[derive(Clone, PartialEq, Eq)]
pub struct ApiKey(String);

impl ApiKey {
    pub fn new(key: &str) -> Option<ApiKey> {
        let key = key.trim();
        (!key.is_empty()).then(|| ApiKey(key.to_string()))
    }

    /// The key itself, for the one client that sends it.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl core::fmt::Debug for ApiKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("ApiKey(..)")
    }
}

/// The dashboard's settings. The login is the Tailscale login that may create the first account; it is never printed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dashboard {
    pub login: String,
    pub addr: SocketAddr,
    /// The extra `Host` names the dashboard accepts, from `AXOFLOW_DASHBOARD_HOSTS`, on top of the loopback names.
    pub hosts: Vec<String>,
    /// The folder of built dashboard files, from `AXOFLOW_DASHBOARD_FILES`. None serves no files.
    pub files: Option<PathBuf>,
}

/// A setting that is missing or invalid. The name is the variable's; the value is never in it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    Missing(&'static str),
    Invalid {
        name: &'static str,
        reason: &'static str,
    },
}

impl core::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            ConfigError::Missing(name) => write!(f, "{name} is not set"),
            ConfigError::Invalid { name, reason } => write!(f, "{name} {reason}"),
        }
    }
}

impl core::error::Error for ConfigError {}

impl Config {
    /// Reads the settings with `get`, which returns a variable's value or None. Tests pass their own lookup.
    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Config, ConfigError> {
        let database_url = required(&get, "DATABASE_URL")?;
        check_database_url(&database_url)?;
        let addr_text = get("AXOFLOW_TOOLS_ADDR").unwrap_or_else(|| DEFAULT_ADDR.to_string());
        let addr: SocketAddr = addr_text.parse().map_err(|_| ConfigError::Invalid {
            name: "AXOFLOW_TOOLS_ADDR",
            reason: "must be an address and a port, such as 127.0.0.1:8787",
        })?;
        if !addr.ip().is_loopback() {
            return Err(ConfigError::Invalid {
                name: "AXOFLOW_TOOLS_ADDR",
                reason: "must be a loopback address (127.0.0.1, ::1)",
            });
        }
        let token = required(&get, "AXOFLOW_TOOLS_TOKEN")?;
        if token.chars().count() < MIN_TOKEN_CHARS {
            return Err(ConfigError::Invalid {
                name: "AXOFLOW_TOOLS_TOKEN",
                reason: "must be at least 32 characters",
            });
        }
        let stations = required(&get, "AXOFLOW_STATIONS")?;
        if stations != STAND_IN {
            return Err(ConfigError::Invalid {
                name: "AXOFLOW_STATIONS",
                reason: "must be stand-in",
            });
        }
        let hosts = parse_hosts(&get("AXOFLOW_TOOLS_HOSTS").unwrap_or_default())?;
        let dashboard = Dashboard::from_lookup(&get)?;
        let anthropic_api_key = get("ANTHROPIC_API_KEY").and_then(|key| ApiKey::new(&key));
        let storage = StorageSettings::from_lookup(&get)?;
        let tracing = TracingSettings::from_lookup(&get)?;
        let reporting = ReportingSettings::from_lookup(&get);
        let pull_jobs = match get("AXOFLOW_PULL_JOBS").as_deref().map(str::trim) {
            Some("on") => true,
            None | Some("" | "off") => false,
            Some(_) => {
                return Err(ConfigError::Invalid {
                    name: "AXOFLOW_PULL_JOBS",
                    reason: "must be on or off",
                });
            }
        };
        let delegated_submit_master = match get("AXOFLOW_DELEGATED_SUBMIT_MASTER")
            .as_deref()
            .map(str::trim)
        {
            Some("on") => true,
            None | Some("" | "off") => false,
            Some(_) => {
                return Err(ConfigError::Invalid {
                    name: "AXOFLOW_DELEGATED_SUBMIT_MASTER",
                    reason: "must be on or off",
                });
            }
        };
        Ok(Config {
            pull_jobs,
            delegated_submit_master,
            storage,
            tracing,
            reporting,
            database_url,
            addr,
            token,
            hosts,
            dashboard,
            anthropic_api_key,
        })
    }

    /// Reads the settings from the process environment.
    #[expect(
        clippy::disallowed_methods,
        reason = "the settings are read here and nowhere else in the app"
    )]
    pub fn from_env() -> Result<Config, ConfigError> {
        Config::from_lookup(|name| std::env::var(name).ok())
    }

    /// Reads the apply worker's settings, for `serve`.
    #[expect(
        clippy::disallowed_methods,
        reason = "the settings are read here and nowhere else in the app"
    )]
    pub fn worker_from_env() -> Result<Option<WorkerSettings>, ConfigError> {
        WorkerSettings::from_lookup(&|name: &str| std::env::var(name).ok())
    }

    /// Reads only the object store's settings, for the commands that use it. They must be set.
    #[expect(
        clippy::disallowed_methods,
        reason = "the commands read the storage settings here, as serve does"
    )]
    pub fn storage_from_env() -> Result<Storage, ConfigError> {
        StorageSettings::from_lookup(&|name: &str| std::env::var(name).ok())?
            .ok_or(ConfigError::Missing(STORAGE_NAMES[0]))?
            .open()
    }

    /// Reads only tracing's settings, for `check-tracing`. They must be set.
    #[expect(
        clippy::disallowed_methods,
        reason = "the command reads the tracing settings here, as serve does"
    )]
    pub fn tracing_from_env() -> Result<TracingSettings, ConfigError> {
        TracingSettings::from_lookup(&|name: &str| std::env::var(name).ok())?
            .ok_or(ConfigError::Missing(TRACING_NAMES[0]))
    }

    /// Reads only reporting's settings, for `check-reporting`.
    #[expect(
        clippy::disallowed_methods,
        reason = "the command reads the reporting settings here, as serve does"
    )]
    pub fn reporting_from_env() -> ReportingSettings {
        ReportingSettings::from_lookup(&|name: &str| std::env::var(name).ok())
    }

    /// Reads only the database URL, for the commands.
    #[expect(
        clippy::disallowed_methods,
        reason = "the commands read the database URL here, as serve does"
    )]
    pub fn database_from_env() -> Result<String, ConfigError> {
        let url = required(&|name: &str| std::env::var(name).ok(), "DATABASE_URL")?;
        check_database_url(&url)?;
        Ok(url)
    }
}

impl Dashboard {
    /// Reads the dashboard settings. The login is required; the address must be loopback; the files folder, when set,
    /// is checked by `serve` when it opens it. No setting turns the login or session checks off.
    fn from_lookup(get: &impl Fn(&str) -> Option<String>) -> Result<Dashboard, ConfigError> {
        let login = required(get, "AXOFLOW_DASHBOARD_LOGIN")?;
        if !valid_login(&login) {
            return Err(ConfigError::Invalid {
                name: "AXOFLOW_DASHBOARD_LOGIN",
                reason: "must be one login with a single @ and no spaces, quotes, $, #, backslash, comma or =",
            });
        }
        let addr_text =
            get("AXOFLOW_DASHBOARD_ADDR").unwrap_or_else(|| DEFAULT_DASHBOARD_ADDR.to_string());
        let addr: SocketAddr = addr_text.parse().map_err(|_| ConfigError::Invalid {
            name: "AXOFLOW_DASHBOARD_ADDR",
            reason: "must be an address and a port, such as 127.0.0.1:8788",
        })?;
        if !addr.ip().is_loopback() {
            return Err(ConfigError::Invalid {
                name: "AXOFLOW_DASHBOARD_ADDR",
                reason: "must be a loopback address (127.0.0.1, ::1)",
            });
        }
        let hosts = parse_dashboard_hosts(&get("AXOFLOW_DASHBOARD_HOSTS").unwrap_or_default())?;
        let files = match get("AXOFLOW_DASHBOARD_FILES") {
            Some(folder) if !folder.trim().is_empty() => Some(PathBuf::from(folder)),
            _ => None,
        };
        Ok(Dashboard {
            login,
            addr,
            hosts,
            files,
        })
    }
}

/// One login: exactly one `@`, with text on both sides, and only visible ASCII that is not a quote, `$`, `#`, backslash,
/// comma or `=`. A login such as `name@github` is valid.
pub fn valid_login(login: &str) -> bool {
    let visible = login.bytes().all(|byte| {
        (0x21..=0x7e).contains(&byte)
            && !matches!(byte, b'"' | b'\'' | b'$' | b'#' | b'\\' | b',' | b'=')
    });
    visible
        && login.bytes().filter(|byte| *byte == b'@').count() == 1
        && !login.starts_with('@')
        && !login.ends_with('@')
}

/// Reads `AXOFLOW_DASHBOARD_HOSTS`: the same rules as `AXOFLOW_TOOLS_HOSTS`, under the dashboard's name.
pub fn parse_dashboard_hosts(text: &str) -> Result<Vec<String>, ConfigError> {
    parse_hosts(text).map_err(|_| ConfigError::Invalid {
        name: "AXOFLOW_DASHBOARD_HOSTS",
        reason: "must be host names separated by commas, each with an optional port such as name.example.net:8446; an entry must not be empty and must not have a scheme, a path, a wildcard, user information or white space, and a port must be 1 to 65535",
    })
}

/// The check `add-test-jobs` and `seed-test-env` run before they write anything: the stand-in stations must be the ones set.
pub fn check_stand_in(stations: Option<&str>) -> Result<(), ConfigError> {
    match stations {
        Some(value) if value == STAND_IN => Ok(()),
        Some(_) => Err(ConfigError::Invalid {
            name: "AXOFLOW_STATIONS",
            reason: "must be stand-in",
        }),
        None => Err(ConfigError::Missing("AXOFLOW_STATIONS")),
    }
}

/// Reads `AXOFLOW_STATIONS` for `add-test-jobs`, and refuses unless it is the stand-in set.
#[expect(
    clippy::disallowed_methods,
    reason = "the settings are read here and nowhere else in the app"
)]
pub fn stand_in_from_env() -> Result<(), ConfigError> {
    check_stand_in(std::env::var("AXOFLOW_STATIONS").ok().as_deref())
}

/// The check `seed-test-env` runs first: `AXOFLOW_TEST_ENV` must be `1`. Stand-in stations and loopback addresses
/// alone are the server `backend.env`.
pub fn check_test_env(value: Option<&str>) -> Result<(), ConfigError> {
    match value {
        Some(TEST_ENV) => Ok(()),
        Some(_) => Err(ConfigError::Invalid {
            name: "AXOFLOW_TEST_ENV",
            reason: "must be 1",
        }),
        None => Err(ConfigError::Missing("AXOFLOW_TEST_ENV")),
    }
}

/// The settings `seed-test-env` needs: a loopback database URL and a loopback object store. It never reads Claude.
#[derive(Debug, Clone)]
pub struct SeedSettings {
    pub database_url: String,
    storage: StorageSettings,
}

impl SeedSettings {
    /// The store these settings name. Nothing is sent.
    pub fn open_storage(&self) -> Result<Storage, ConfigError> {
        self.storage.open()
    }
}

/// The database URL must name a literal loopback IP (`127.0.0.1` or `::1`), not a host name and not another address.
pub fn require_loopback_database(url: &str) -> Result<(), ConfigError> {
    check_database_url(url)?;
    let rest = url
        .strip_prefix("postgres://")
        .or_else(|| url.strip_prefix("postgresql://"))
        .ok_or_else(invalid_database)?;
    let authority = rest
        .split_once('/')
        .map(|(head, _)| head)
        .ok_or_else(invalid_database)?;
    let hostport = authority
        .rsplit_once('@')
        .map(|(_, hostport)| hostport)
        .ok_or_else(invalid_database)?;
    let host = match hostport.strip_prefix('[') {
        Some(bracketed) => bracketed
            .split_once(']')
            .map(|(host, _)| host)
            .ok_or_else(invalid_database)?,
        None => hostport
            .rsplit_once(':')
            .map(|(host, _)| host)
            .ok_or_else(invalid_database)?,
    };
    loopback_ip(host, "DATABASE_URL")
}

/// The object-store address must be `http://` with a literal loopback IP and a port, not a host name.
pub fn require_loopback_storage(endpoint: &str) -> Result<(), ConfigError> {
    let rest = endpoint
        .strip_prefix("http://")
        .ok_or_else(invalid_storage)?;
    let hostport = rest.strip_suffix('/').unwrap_or(rest);
    if hostport.contains('/')
        || hostport.contains('?')
        || hostport.contains('#')
        || hostport.contains('@')
    {
        return Err(invalid_storage());
    }
    let (host, port) = match hostport.strip_prefix('[') {
        Some(bracketed) => {
            let (host, tail) = bracketed.split_once(']').ok_or_else(invalid_storage)?;
            (host, tail.strip_prefix(':').ok_or_else(invalid_storage)?)
        }
        None => hostport.rsplit_once(':').ok_or_else(invalid_storage)?,
    };
    if port.parse::<u16>().is_err() {
        return Err(invalid_storage());
    }
    loopback_ip(host, "AXOFLOW_STORAGE_ENDPOINT")
}

/// Reads the settings `seed-test-env` needs. `AXOFLOW_TEST_ENV=1`, stand-in stations and loopback addresses are
/// checked before a store is opened. Claude's key is never read.
pub fn seed_test_env_from_lookup(
    get: &impl Fn(&str) -> Option<String>,
) -> Result<SeedSettings, ConfigError> {
    check_test_env(get("AXOFLOW_TEST_ENV").as_deref())?;
    check_stand_in(get("AXOFLOW_STATIONS").as_deref())?;
    let database_url = required(get, "DATABASE_URL")?;
    require_loopback_database(&database_url)?;
    let endpoint = required(get, "AXOFLOW_STORAGE_ENDPOINT")?;
    require_loopback_storage(&endpoint)?;
    let storage =
        StorageSettings::from_lookup(get)?.ok_or(ConfigError::Missing(STORAGE_NAMES[0]))?;
    Ok(SeedSettings {
        database_url,
        storage,
    })
}

/// Reads `seed-test-env` settings from the process environment.
#[expect(
    clippy::disallowed_methods,
    reason = "the command reads its settings here, as add-test-jobs does"
)]
pub fn seed_test_env_from_env() -> Result<SeedSettings, ConfigError> {
    seed_test_env_from_lookup(&|name: &str| std::env::var(name).ok())
}

fn loopback_ip(host: &str, name: &'static str) -> Result<(), ConfigError> {
    let ip: IpAddr = host.parse().map_err(|_| ConfigError::Invalid {
        name,
        reason: "must use a loopback IP address (127.0.0.1, ::1), not a host name",
    })?;
    if ip.is_loopback() {
        Ok(())
    } else {
        Err(ConfigError::Invalid {
            name,
            reason: "must use a loopback IP address (127.0.0.1, ::1), not a host name",
        })
    }
}

fn invalid_database() -> ConfigError {
    ConfigError::Invalid {
        name: "DATABASE_URL",
        reason: "must be postgres://user:password@ADDRESS:port/database, where ADDRESS is an IP address such as 127.0.0.1 (not localhost)",
    }
}

fn invalid_storage() -> ConfigError {
    ConfigError::Invalid {
        name: "AXOFLOW_STORAGE_ENDPOINT",
        reason: "must be http:// with a loopback IP address and a port, not a host name",
    }
}

/// Reads `AXOFLOW_TOOLS_HOSTS`: a comma-separated list of host names, each with an optional port, such as
/// `cephilab.tail6bc98a.ts.net:8444`. Blank means none. An entry without a port matches any port. An empty entry, a
/// scheme, a path, a wildcard, user information, white space or a bad port is refused, and the message gives the rule,
/// never the value.
pub fn parse_hosts(text: &str) -> Result<Vec<String>, ConfigError> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    text.split(',')
        .map(|entry| {
            let entry = entry.to_ascii_lowercase();
            if valid_host_entry(&entry) {
                Ok(entry)
            } else {
                Err(ConfigError::Invalid {
                    name: "AXOFLOW_TOOLS_HOSTS",
                    reason: "must be host names separated by commas, each with an optional port such as name.example.net:8444; an entry must not be empty and must not have a scheme, a path, a wildcard, user information or white space, and a port must be 1 to 65535",
                })
            }
        })
        .collect()
}

/// One entry: a host name made of letters, digits, hyphens and dots, and at most one port.
fn valid_host_entry(entry: &str) -> bool {
    let (host, port) = match entry.split_once(':') {
        Some((host, port)) => (host, Some(port)),
        None => (entry, None),
    };
    if let Some(port) = port {
        let digits = !port.is_empty() && port.bytes().all(|byte| byte.is_ascii_digit());
        let in_range = port.parse::<u16>().is_ok_and(|number| number != 0);
        if !digits || !in_range {
            return false;
        }
    }
    !host.is_empty()
        && host.len() <= 253
        && !host.contains("..")
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'.')
}

/// The database URL must have the shape the store accepts. The message names the setting and the rule, never the URL.
fn check_database_url(url: &str) -> Result<(), ConfigError> {
    axoflow_db::Store::connect_options(url)
        .map(|_| ())
        .map_err(|_| ConfigError::Invalid {
            name: "DATABASE_URL",
            reason: "must be postgres://user:password@ADDRESS:port/database, where ADDRESS is an IP address such as 127.0.0.1 (not localhost)",
        })
}

fn required(
    get: &impl Fn(&str) -> Option<String>,
    name: &'static str,
) -> Result<String, ConfigError> {
    match get(name) {
        Some(value) if !value.trim().is_empty() => Ok(value),
        _ => Err(ConfigError::Missing(name)),
    }
}
