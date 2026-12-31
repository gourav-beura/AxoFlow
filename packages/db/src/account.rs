//! Accounts, sessions and reset codes. This module stores hashes only: the backend hashes each password, token and code
//! before it calls, and no plain one reaches the database. The rules for an email and a password are in
//! `axoflow_pipeline::account`.
//!
//! A write to an account's data is made for an `Owner`, and its transaction first checks that the owner's session still
//! stands, so nothing is written for a session that has ended.

use sqlx::{Postgres, Row, Transaction};

use crate::error::Error;
use crate::store::{Store, db_now};

/// The advisory lock that orders the sign-ups, so that only one of them can be the first.
pub(crate) const ACCOUNTS_LOCK: i64 = 0x4158_4f41_4343_544e;

/// Gives the jobs stored before any account existed to the first one. It writes the owner and no stage.
const CLAIM_UNOWNED_JOBS: &str = "UPDATE jobs SET account_id = $1 WHERE account_id IS NULL";

/// How long a session lasts after it starts.
const SESSION_MS: i64 = 30 * 24 * 60 * 60 * 1000;

/// How long a reset code works.
const RESET_CODE_MS: i64 = 60 * 60 * 1000;

/// A signed-in account: who it is, and the session it signed in with.
#[derive(Clone, PartialEq, Eq)]
pub struct Owner {
    pub account_id: i64,
    pub email: String,
    /// The first account: the stored jobs are its jobs.
    pub first: bool,
    /// The SHA-256 of the session token.
    pub session: [u8; 32],
}

/// Holds no email and no token hash, so a log line cannot show them.
impl core::fmt::Debug for Owner {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Owner")
            .field("account_id", &self.account_id)
            .field("first", &self.first)
            .finish_non_exhaustive()
    }
}

/// What a login compares the password with.
#[derive(Clone)]
pub struct Credentials {
    pub account_id: i64,
    pub password_hash: String,
}

impl Store {
    /// Creates an account and signs it in, in one transaction. While no account exists only a caller with
    /// `may_be_first` gets one, and that first account takes every stored profile, résumé, answer and job. An email that is
    /// already used is `EmailTaken`.
    pub async fn create_account(
        &self,
        email: &str,
        password_hash: &str,
        may_be_first: bool,
        session: [u8; 32],
    ) -> Result<Owner, Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(ACCOUNTS_LOCK)
            .execute(&mut *tx)
            .await?;
        let any: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM accounts)")
            .fetch_one(&mut *tx)
            .await?;
        let first = !any;
        if first && !may_be_first {
            return Err(Error::FirstAccountNeeded);
        }
        let now = db_now(&mut tx).await?;
        let id: Option<i64> = sqlx::query_scalar(
            "INSERT INTO accounts (email, password_hash, is_first, created_at_ms) VALUES ($1, $2, $3, $4) \
             ON CONFLICT (email) DO NOTHING RETURNING id",
        )
        .bind(email.to_string())
        .bind(password_hash.to_string())
        .bind(first)
        .bind(now)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(account_id) = id else {
            return Err(Error::EmailTaken);
        };
        if first {
            // The résumés go first: an owned profile must find its résumé already owned.
            for claim in [
                "UPDATE resumes SET account_id = $1 WHERE account_id IS NULL",
                "UPDATE profile SET account_id = $1 WHERE account_id IS NULL",
                "UPDATE application_answers SET account_id = $1 WHERE account_id IS NULL",
                CLAIM_UNOWNED_JOBS,
            ] {
                sqlx::query(claim)
                    .bind(account_id)
                    .execute(&mut *tx)
                    .await?;
            }
        }
        insert_session(&mut tx, account_id, session, now).await?;
        tx.commit().await?;
        Ok(Owner {
            account_id,
            email: email.to_string(),
            first,
            session,
        })
    }

    /// The account's delegated-submit mode: `off`, `dry_run` or `on`. Default `off`.
    pub async fn delegated_submit(&self, owner: &Owner) -> Result<String, Error> {
        let mut tx = self.pool.begin().await?;
        require_session(&mut tx, owner).await?;
        let mode: String =
            sqlx::query_scalar("SELECT delegated_submit FROM accounts WHERE id = $1")
                .bind(owner.account_id)
                .fetch_one(&mut *tx)
                .await?;
        tx.commit().await?;
        Ok(mode)
    }

    /// Sets this account's delegated-submit mode. The caller passes only `off`, `dry_run` or `on`.
    pub async fn set_delegated_submit(&self, owner: &Owner, mode: &str) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        require_session(&mut tx, owner).await?;
        sqlx::query("UPDATE accounts SET delegated_submit = $1 WHERE id = $2")
            .bind(mode)
            .bind(owner.account_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// The account's email, or None.
    pub async fn account_email(&self, account_id: i64) -> Result<Option<String>, Error> {
        Ok(
            sqlx::query_scalar("SELECT email FROM accounts WHERE id = $1")
                .bind(account_id)
                .fetch_optional(&self.pool)
                .await?,
        )
    }

    /// The account with this email, or None.
    pub async fn credentials(&self, email: &str) -> Result<Option<Credentials>, Error> {
        let found: Option<(i64, String)> =
            sqlx::query_as("SELECT id, password_hash FROM accounts WHERE email = $1")
                .bind(email.to_string())
                .fetch_optional(&self.pool)
                .await?;
        Ok(found.map(|(account_id, password_hash)| Credentials {
            account_id,
            password_hash,
        }))
    }

    /// Signs in the account whose password was just checked, and removes the sessions and codes that have run out.
    /// None when the password has changed since it was read, so a reset also ends a login that was under way.
    pub async fn start_session(
        &self,
        checked: &Credentials,
        session: [u8; 32],
    ) -> Result<Option<Owner>, Error> {
        let mut tx = self.pool.begin().await?;
        let now = db_now(&mut tx).await?;
        for expired in [
            "DELETE FROM sessions WHERE expires_at_ms <= $1",
            "DELETE FROM reset_codes WHERE expires_at_ms <= $1",
        ] {
            sqlx::query(expired).bind(now).execute(&mut *tx).await?;
        }
        let row = sqlx::query(
            "SELECT email, is_first FROM accounts WHERE id = $1 AND password_hash = $2 FOR SHARE",
        )
        .bind(checked.account_id)
        .bind(checked.password_hash.clone())
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        insert_session(&mut tx, checked.account_id, session, now).await?;
        let owner = Owner {
            account_id: checked.account_id,
            email: row.try_get("email")?,
            first: row.try_get("is_first")?,
            session,
        };
        tx.commit().await?;
        Ok(Some(owner))
    }

    /// The account of a session that has not ended, or None.
    pub async fn session(&self, session: [u8; 32]) -> Result<Option<Owner>, Error> {
        let row = sqlx::query(
            "SELECT a.id, a.email, a.is_first FROM sessions s JOIN accounts a ON a.id = s.account_id \
             WHERE s.token_sha256 = $1 \
             AND s.expires_at_ms > floor(extract(epoch from clock_timestamp()) * 1000)::bigint",
        )
        .bind(session.to_vec())
        .fetch_optional(&self.pool)
        .await?;
        row.map(|row| {
            Ok(Owner {
                account_id: row.try_get("id")?,
                email: row.try_get("email")?,
                first: row.try_get("is_first")?,
                session,
            })
        })
        .transpose()
    }

    /// Ends one session. The account's other sessions stay.
    pub async fn end_session(&self, session: [u8; 32]) -> Result<(), Error> {
        sqlx::query("DELETE FROM sessions WHERE token_sha256 = $1")
            .bind(session.to_vec())
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Stores a reset code for the account with this email, in place of any earlier one. False, with nothing written,
    /// when no account has the email.
    pub async fn set_reset_code(&self, email: &str, code: [u8; 32]) -> Result<bool, Error> {
        let mut tx = self.pool.begin().await?;
        let now = db_now(&mut tx).await?;
        let written = sqlx::query(
            "INSERT INTO reset_codes (account_id, code_sha256, expires_at_ms) \
             SELECT id, $2, $3 FROM accounts WHERE email = $1 \
             ON CONFLICT (account_id) DO UPDATE SET code_sha256 = excluded.code_sha256, \
             expires_at_ms = excluded.expires_at_ms",
        )
        .bind(email.to_string())
        .bind(code.to_vec())
        .bind(now.saturating_add(RESET_CODE_MS))
        .execute(&mut *tx)
        .await?
        .rows_affected();
        tx.commit().await?;
        Ok(written == 1)
    }

    /// True when the code works for this email now. It is not used up.
    pub async fn reset_code_works(&self, email: &str, code: [u8; 32]) -> Result<bool, Error> {
        Ok(sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM reset_codes c JOIN accounts a ON a.id = c.account_id \
             WHERE a.email = $1 AND c.code_sha256 = $2 \
             AND c.expires_at_ms > floor(extract(epoch from clock_timestamp()) * 1000)::bigint)",
        )
        .bind(email.to_string())
        .bind(code.to_vec())
        .fetch_one(&self.pool)
        .await?)
    }

    /// Uses up the code: sets the new password, ends every session of the account and signs it in again, in one
    /// transaction. None, with nothing written, when the code does not work.
    pub async fn reset_password(
        &self,
        email: &str,
        code: [u8; 32],
        password_hash: &str,
        session: [u8; 32],
    ) -> Result<Option<Owner>, Error> {
        let mut tx = self.pool.begin().await?;
        let now = db_now(&mut tx).await?;
        let used: Option<i64> = sqlx::query_scalar(
            "DELETE FROM reset_codes c USING accounts a WHERE a.id = c.account_id AND a.email = $1 \
             AND c.code_sha256 = $2 AND c.expires_at_ms > $3 RETURNING c.account_id",
        )
        .bind(email.to_string())
        .bind(code.to_vec())
        .bind(now)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(account_id) = used else {
            return Ok(None);
        };
        // The update locks the account's row first, so a login that is under way commits its session before the delete.
        let first: bool = sqlx::query_scalar(
            "UPDATE accounts SET password_hash = $2 WHERE id = $1 RETURNING is_first",
        )
        .bind(account_id)
        .bind(password_hash.to_string())
        .fetch_one(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM sessions WHERE account_id = $1")
            .bind(account_id)
            .execute(&mut *tx)
            .await?;
        insert_session(&mut tx, account_id, session, now).await?;
        tx.commit().await?;
        Ok(Some(Owner {
            account_id,
            email: email.to_string(),
            first,
            session,
        }))
    }
}

async fn insert_session(
    tx: &mut Transaction<'_, Postgres>,
    account_id: i64,
    session: [u8; 32],
    now: i64,
) -> Result<(), Error> {
    sqlx::query(
        "INSERT INTO sessions (token_sha256, account_id, expires_at_ms) VALUES ($1, $2, $3)",
    )
    .bind(session.to_vec())
    .bind(account_id)
    .bind(now.saturating_add(SESSION_MS))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

/// Inside a write's transaction: refuses with `SignedOut` when the owner's session has ended, and holds the session row
/// so that it cannot end before the write commits.
pub(crate) async fn require_session(
    tx: &mut Transaction<'_, Postgres>,
    owner: &Owner,
) -> Result<(), Error> {
    let now = db_now(tx).await?;
    let held: Option<i64> = sqlx::query_scalar(
        "SELECT account_id FROM sessions WHERE token_sha256 = $1 AND account_id = $2 AND expires_at_ms > $3 FOR SHARE",
    )
    .bind(owner.session.to_vec())
    .bind(owner.account_id)
    .bind(now)
    .fetch_optional(&mut **tx)
    .await?;
    held.map(|_| ()).ok_or(Error::SignedOut)
}
