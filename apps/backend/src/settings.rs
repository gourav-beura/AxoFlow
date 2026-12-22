//! The settings the tools server takes from the environment. `serve` refuses to start when one is missing or invalid,
//! and names it without printing its value: the token and the database password never reach a message.

use std::net::SocketAddr;

/// The address when `AXOFLOW_TOOLS_ADDR` is not set. Loopback only.
pub const DEFAULT_ADDR: &str = "127.0.0.1:8787";

/// The shortest token the endpoint accepts.
pub const MIN_TOKEN_CHARS: usize = 32;

/// The one station set this build runs.
pub const STAND_IN: &str = "stand-in";

/// The settings a process needs. Commands need only the database; `serve` needs all of them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Config {
    pub database_url: String,
    pub addr: SocketAddr,
    pub token: String,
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
        Ok(Config {
            database_url,
            addr,
            token,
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
