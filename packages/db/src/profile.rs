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

/// The résumé a profile is linked to, as the profile shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredResume {
    pub file_name: String,
    pub uploaded_at_ms: i64,
}

/// A file in the object store, as a row names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredFile {
    pub key: String,
    pub size_bytes: i64,
    pub sha256: String,
}

/// Where the bytes of a résumé are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResumePlace {
    /// Still in Postgres, as before the move to the object store.
    Database(Vec<u8>),
    Store(StoredFile),
}

/// The file of the résumé an account's profile is linked to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResumeFile {
    pub id: i64,
    pub place: ResumePlace,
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

    /// Records an uploaded résumé whose file is already in the object store and was read back, and returns its ID. The
    /// account's uploads that its profile is not linked to are removed first.
    pub async fn add_resume(
        &self,
        owner: &Owner,
        file_name: &str,
        file: &StoredFile,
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
            "INSERT INTO resumes (file_name, storage_key, size_bytes, sha256, uploaded_at_ms, account_id) \
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        )
        .bind(file_name.to_string())
        .bind(file.key.clone())
        .bind(file.size_bytes)
        .bind(file.sha256.clone())
        .bind(now)
        .bind(owner.account_id)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(id)
    }

    /// The file of the résumé the account's saved profile is linked to, or None.
    pub async fn resume_file(&self, account_id: i64) -> Result<Option<ResumeFile>, Error> {
        let row = sqlx::query(
            "SELECT r.id, r.pdf, r.storage_key, r.size_bytes, r.sha256 FROM profile p \
             JOIN resumes r ON r.id = p.resume_id AND r.account_id = p.account_id WHERE p.account_id = $1",
        )
        .bind(account_id)
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let place = match row.try_get::<Option<Vec<u8>>, _>("pdf")? {
            Some(pdf) => ResumePlace::Database(pdf),
            None => ResumePlace::Store(StoredFile {
                key: row.try_get("storage_key")?,
                size_bytes: row.try_get("size_bytes")?,
                sha256: row.try_get("sha256")?,
            }),
        };
        Ok(Some(ResumeFile {
            id: row.try_get("id")?,
            place,
        }))
    }

    /// The IDs of the résumés whose PDF is still in Postgres, of every account and of none.
    pub async fn unmoved_resumes(&self) -> Result<Vec<i64>, Error> {
        let ids = sqlx::query_scalar("SELECT id FROM resumes WHERE pdf IS NOT NULL ORDER BY id")
            .fetch_all(&self.pool)
            .await?;
        Ok(ids)
    }

    /// The PDF a row still holds. None when the row is gone or has moved.
    pub async fn unmoved_resume(&self, id: i64) -> Result<Option<Vec<u8>>, Error> {
        let pdf: Option<Option<Vec<u8>>> =
            sqlx::query_scalar("SELECT pdf FROM resumes WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?;
        Ok(pdf.flatten())
    }

    /// Switches a row to its stored file and empties the PDF, in one statement that changes nothing unless the row
    /// still holds exactly the bytes that were stored. False when it did not.
    pub async fn mark_resume_moved(
        &self,
        id: i64,
        pdf: &[u8],
        file: &StoredFile,
    ) -> Result<bool, Error> {
        let done = sqlx::query(
            "UPDATE resumes SET storage_key = $2, size_bytes = $3, sha256 = $4, pdf = NULL \
             WHERE id = $1 AND pdf = $5",
        )
        .bind(id)
        .bind(file.key.clone())
        .bind(file.size_bytes)
        .bind(file.sha256.clone())
        .bind(pdf.to_vec())
        .execute(&self.pool)
        .await?;
        Ok(done.rows_affected() == 1)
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
