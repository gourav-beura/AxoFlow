//! Each account's one profile and the résumés it can be linked to. The rules for what a profile may hold are in
//! `axoflow_pipeline::profile`; this module checks the details through them on every read and write.
//!
//! Every read and write names the account, and a write first checks that the owner's session still stands.
//!
//! An upload and a save each take the same transaction lock first, so they run one after the other: two saves cannot both
//! pass the version check, and an upload cannot remove a résumé that a save is linking.

use axoflow_pipeline::profile::{Details, check_details};
use sqlx::{Postgres, Row, Transaction};

use crate::account::{Owner, require_session};
use crate::error::Error;
use crate::store::{Store, db_now};

/// The advisory lock that orders the writes to `resumes` and `profile`.
const PROFILE_LOCK: i64 = 0x4158_4f50_524f_4649;

/// The saved profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredProfile {
    pub version: i64,
    pub saved_at_ms: i64,
    pub resume: Option<StoredResume>,
    pub details: Details,
}

/// The résumé a profile is linked to. The file itself is not read back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredResume {
    pub file_name: String,
    pub uploaded_at_ms: i64,
}

const READ_PROFILE: &str = "SELECT p.version, p.saved_at_ms, p.details::text AS details, r.file_name, \
     r.uploaded_at_ms FROM profile p LEFT JOIN resumes r ON r.id = p.resume_id WHERE p.account_id = $1";

impl Store {
    /// The account's saved profile, or None before its first save. A stored profile the rules refuse is an error,
    /// never a missing profile.
    pub async fn profile(&self, account_id: i64) -> Result<Option<StoredProfile>, Error> {
        let row = sqlx::query(READ_PROFILE)
            .bind(account_id)
            .fetch_optional(&self.pool)
            .await?;
        row.map(|row| stored_profile(&row)).transpose()
    }

    /// Stores an uploaded résumé and returns its ID. The account's uploads that its profile is not linked to are
    /// removed first.
    pub async fn add_resume(
        &self,
        owner: &Owner,
        file_name: &str,
        pdf: &[u8],
    ) -> Result<i64, Error> {
        let mut tx = self.pool.begin().await?;
        lock(&mut tx).await?;
        require_session(&mut tx, owner).await?;
        sqlx::query(
            "DELETE FROM resumes WHERE account_id = $1 AND id NOT IN \
             (SELECT resume_id FROM profile WHERE account_id = $1 AND resume_id IS NOT NULL)",
        )
        .bind(owner.account_id)
        .execute(&mut *tx)
        .await?;
        let now = db_now(&mut tx).await?;
        let id: i64 = sqlx::query_scalar(
            "INSERT INTO resumes (file_name, pdf, uploaded_at_ms, account_id) VALUES ($1, $2, $3, $4) RETURNING id",
        )
        .bind(file_name.to_string())
        .bind(pdf.to_vec())
        .bind(now)
        .bind(owner.account_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(id)
    }

    /// Saves the account's profile. `version` is None for the first save and the loaded version afterwards. `resume_id` links
    /// that upload; None keeps the résumé the profile has, or none. A version that is not the stored one, or an upload
    /// that has gone, is `ProfileChanged`, and nothing is written.
    pub async fn save_profile(
        &self,
        owner: &Owner,
        version: Option<i64>,
        resume_id: Option<i64>,
        details: Details,
    ) -> Result<StoredProfile, Error> {
        let details = check_details(details).map_err(Error::InvalidProfile)?;
        let document = serde_json::to_string(&details).map_err(|_| Error::StoredProfile)?;
        let mut tx = self.pool.begin().await?;
        lock(&mut tx).await?;
        require_session(&mut tx, owner).await?;
        let current: Option<(i64, Option<i64>)> =
            sqlx::query_as("SELECT version, resume_id FROM profile WHERE account_id = $1")
                .bind(owner.account_id)
                .fetch_optional(&mut *tx)
                .await?;
        if version != current.map(|(stored, _)| stored) {
            return Err(Error::ProfileChanged);
        }
        if let Some(id) = resume_id {
            // Another account's résumé is one this account does not have.
            let found: Option<i64> =
                sqlx::query_scalar("SELECT id FROM resumes WHERE id = $1 AND account_id = $2")
                    .bind(id)
                    .bind(owner.account_id)
                    .fetch_optional(&mut *tx)
                    .await?;
            if found.is_none() {
                return Err(Error::ProfileChanged);
            }
        }
        let linked = resume_id.or(current.and_then(|(_, linked)| linked));
        let now = db_now(&mut tx).await?;
        sqlx::query(
            "INSERT INTO profile (version, details, resume_id, saved_at_ms, account_id) \
             VALUES ($1, $2::jsonb, $3, $4, $5) ON CONFLICT (account_id) DO UPDATE SET version = $1, details = $2::jsonb, resume_id = $3, saved_at_ms = $4",
        )
        .bind(version.unwrap_or(0).saturating_add(1))
        .bind(document)
        .bind(linked)
        .bind(now)
        .bind(owner.account_id)
        .execute(&mut *tx)
        .await?;
        // A save that links an upload leaves that résumé as the account's only one.
        if let Some(id) = resume_id {
            sqlx::query("DELETE FROM resumes WHERE account_id = $1 AND id <> $2")
                .bind(owner.account_id)
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        let row = sqlx::query(READ_PROFILE)
            .bind(owner.account_id)
            .fetch_one(&mut *tx)
            .await?;
        let saved = stored_profile(&row)?;
        tx.commit().await?;
        Ok(saved)
    }
}

async fn lock(tx: &mut Transaction<'_, Postgres>) -> Result<(), Error> {
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(PROFILE_LOCK)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn stored_profile(row: &sqlx::postgres::PgRow) -> Result<StoredProfile, Error> {
    let text: String = row.try_get("details")?;
    let parsed: Details = serde_json::from_str(&text).map_err(|_| Error::StoredProfile)?;
    // What is stored must already be what a save would store.
    let details = check_details(parsed.clone()).map_err(|_| Error::StoredProfile)?;
    if details != parsed {
        return Err(Error::StoredProfile);
    }
    let file_name: Option<String> = row.try_get("file_name")?;
    let uploaded_at_ms: Option<i64> = row.try_get("uploaded_at_ms")?;
    Ok(StoredProfile {
        version: row.try_get("version")?,
        saved_at_ms: row.try_get("saved_at_ms")?,
        resume: file_name
            .zip(uploaded_at_ms)
            .map(|(file_name, uploaded_at_ms)| StoredResume {
                file_name,
                uploaded_at_ms,
            }),
        details,
    })
}
