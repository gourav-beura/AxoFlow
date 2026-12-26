//! The one settings row: pause all, the daily cap, the time zone the day is counted in, and the lease and renewal
//! lengths. Each change is checked here before the database sees it, and the table checks it again.

use sqlx::Row;

use crate::error::Error;
use crate::store::Store;

/// The settings row as it stands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub pause_all: bool,
    pub daily_cap: i64,
    pub time_zone: String,
    pub lease_seconds: i64,
    pub renew_seconds: i64,
}

const READ_SETTINGS: &str = "SELECT pause_all, daily_cap, time_zone, lease_seconds, renew_seconds FROM settings WHERE id = 1";

impl Store {
    /// The settings row.
    pub async fn settings(&self) -> Result<Settings, Error> {
        let row = sqlx::query(READ_SETTINGS).fetch_one(&self.pool).await?;
        Ok(Settings {
            pause_all: row.try_get("pause_all")?,
            daily_cap: i64::from(row.try_get::<i32, _>("daily_cap")?),
            time_zone: row.try_get("time_zone")?,
            lease_seconds: i64::from(row.try_get::<i32, _>("lease_seconds")?),
            renew_seconds: i64::from(row.try_get::<i32, _>("renew_seconds")?),
        })
    }

    /// Turns pause all on or off.
    pub async fn set_pause_all(&self, on: bool) -> Result<(), Error> {
        sqlx::query("UPDATE settings SET pause_all = $1 WHERE id = 1")
            .bind(on)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Sets the daily cap. A negative cap is refused; zero starts nothing.
    pub async fn set_daily_cap(&self, cap: i64) -> Result<(), Error> {
        if cap < 0 {
            return Err(Error::BadSetting {
                setting: "daily cap",
                reason: "must be 0 or more",
            });
        }
        let cap = i32::try_from(cap).map_err(|_| Error::BadSetting {
            setting: "daily cap",
            reason: "is too large",
        })?;
        sqlx::query("UPDATE settings SET daily_cap = $1 WHERE id = 1")
            .bind(cap)
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Sets the time zone the day is counted in. A name Postgres does not know is refused, and nothing is set.
    pub async fn set_time_zone(&self, zone: &str) -> Result<(), Error> {
        let known: Result<String, sqlx::Error> =
            sqlx::query_scalar("SELECT (now() AT TIME ZONE $1)::text")
                .bind(zone.to_string())
                .fetch_one(&self.pool)
                .await;
        if known.is_err() || zone.is_empty() || zone.chars().count() > 64 {
            return Err(Error::BadSetting {
                setting: "time zone",
                reason: "is not a time zone that Postgres knows",
            });
        }
        sqlx::query("UPDATE settings SET time_zone = $1 WHERE id = 1")
            .bind(zone.to_string())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Sets the lease length and the renewal interval, in seconds. The renewal must be at least 1 and at most half the
    /// lease. The next pickup uses the new values.
    pub async fn set_lease_timing(
        &self,
        lease_seconds: i64,
        renew_seconds: i64,
    ) -> Result<(), Error> {
        if !(1..=86_400).contains(&lease_seconds) {
            return Err(Error::BadSetting {
                setting: "lease",
                reason: "must be 1 to 86400 seconds",
            });
        }
        if renew_seconds < 1 || renew_seconds * 2 > lease_seconds {
            return Err(Error::BadSetting {
                setting: "renewal interval",
                reason: "must be at least 1 second and at most half the lease",
            });
        }
        sqlx::query("UPDATE settings SET lease_seconds = $1, renew_seconds = $2 WHERE id = 1")
            .bind(i32::try_from(lease_seconds).unwrap_or(i32::MAX))
            .bind(i32::try_from(renew_seconds).unwrap_or(i32::MAX))
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
