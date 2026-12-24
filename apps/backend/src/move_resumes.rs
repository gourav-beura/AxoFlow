//! `move-resumes` and `check-storage`, which the deploy runs (docs/adr/0049-resume-files-in-minio.md). A PDF leaves
//! Postgres only after the object store gave the same bytes back, and only if the row still holds them.

use axoflow_db::{Error, Store, StoredFile};
use axoflow_storage::{Storage, new_key, sha256_hex};

/// The name of the fixed file `check-storage` writes. It is not under `resumes/`, so the backups leave it alone.
const CHECK_KEY: &str = "check/storage";
const CHECK_BYTES: &[u8] = b"axoflow storage check";

/// What one run did: how many rows moved, and the IDs of the rows that failed and keep their PDF.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Moved {
    pub moved: usize,
    pub failed: Vec<i64>,
}

impl Moved {
    /// The line to print, or the failure's message. It holds counts and row IDs only.
    pub fn line(&self) -> Result<String, String> {
        if self.failed.is_empty() {
            return Ok(format!("moved {} résumés", self.moved));
        }
        let ids: Vec<String> = self.failed.iter().map(i64::to_string).collect();
        Err(format!(
            "moved {} résumés; {} failed and keep their PDF in the database, rows: {}",
            self.moved,
            self.failed.len(),
            ids.join(", ")
        ))
    }
}

/// Moves every PDF still in Postgres to the store, one row at a time, so that one failure stops no other. A row that was
/// removed or changed while its file was stored is left as it is.
pub async fn move_resumes(store: &Store, storage: &Storage) -> Result<Moved, String> {
    let ids = store
        .unmoved_resumes()
        .await
        .map_err(|error| error.to_string())?;
    let mut outcome = Moved {
        moved: 0,
        failed: Vec::new(),
    };
    for id in ids {
        match move_one(store, storage, id).await {
            Ok(true) => outcome.moved += 1,
            Ok(false) => {}
            Err(()) => outcome.failed.push(id),
        }
    }
    Ok(outcome)
}

async fn move_one(store: &Store, storage: &Storage, id: i64) -> Result<bool, ()> {
    let unstored = |_: Error| ();
    let Some(pdf) = store.unmoved_resume(id).await.map_err(unstored)? else {
        return Ok(false);
    };
    let key = new_key(&pdf).map_err(|_| ())?;
    storage.put_checked(&key, &pdf).await.map_err(|_| ())?;
    let file = StoredFile {
        key,
        size_bytes: i64::try_from(pdf.len()).map_err(|_| ())?,
        sha256: sha256_hex(&pdf),
    };
    store
        .mark_resume_moved(id, &pdf, &file)
        .await
        .map_err(unstored)
}

/// Puts a small fixed file, reads it back and matches it.
pub async fn check_storage(storage: &Storage) -> Result<String, String> {
    storage
        .ensure_bucket()
        .await
        .map_err(|error| error.to_string())?;
    storage
        .put_checked(CHECK_KEY, CHECK_BYTES)
        .await
        .map_err(|error| error.to_string())?;
    Ok("the file store works".to_string())
}
