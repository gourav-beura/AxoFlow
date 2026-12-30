//! `seed-test-env`: the invented first account, résumé, profile, answers and board jobs for the loopback harness
//! (`docs/adr/0067-test-env-harness.md`). The caller has already refused unless `AXOFLOW_TEST_ENV=1`, the stand-in
//! stations are set and the database and storage addresses are literal loopback IPs. It never reads a résumé through Claude.

use axoflow_db::{Owner, Store, StoredFile};
use axoflow_pipeline::account::{check_email, check_password};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::profile::{Address, Details, Experience};
use axoflow_storage::{Storage, new_key, sha256_hex};

use crate::password::Hasher;
use crate::session::new_token;
use crate::test_jobs;

/// The invented sign-in email. It is not a person.
pub const EMAIL: &str = "tester@example.com";

/// The invented password. It meets the 15-character rule and is documented with the harness, not a secret.
pub const PASSWORD: &str = "axoflow-test-env-1";

const NAME: &str = "Casey Example";
const FILE_NAME: &str = "casey-example.pdf";

/// A one-page PDF that names the invented person. Built here so no PDF file is committed.
pub fn invented_pdf() -> Vec<u8> {
    b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 44>>stream\nBT /F1 24 Tf 72 720 Td (Casey Example) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n".to_vec()
}

/// Creates the invented account, stores the PDF, saves the profile and answers, then adds the test jobs. Prints one
/// line, with the email and no password.
pub async fn run(store: &Store, storage: &Storage) -> Result<String, String> {
    let email = check_email(EMAIL).map_err(|refused| refused.to_string())?;
    check_password(PASSWORD, &email).map_err(|refused| refused.to_string())?;
    let hash = Hasher::default()
        .hash(PASSWORD.to_string())
        .await
        .map_err(|_| "the password could not be hashed".to_string())?;
    let (_, session) = new_token().map_err(|_| "no random bytes".to_string())?;
    let owner = store
        .create_account(&email, &hash, true, session)
        .await
        .map_err(|error| error.to_string())?;
    let pdf = invented_pdf();
    let resume_id = store_resume(store, storage, &owner, &pdf).await?;
    store
        .save_profile(&owner, None, Some(resume_id), invented_details())
        .await
        .map_err(|error| error.to_string())?;
    store
        .save_answers(&owner, invented_answers())
        .await
        .map_err(|error| error.to_string())?;
    test_jobs::add_test_jobs(store).await?;
    Ok(format!("seeded {EMAIL}"))
}

async fn store_resume(
    store: &Store,
    storage: &Storage,
    owner: &Owner,
    pdf: &[u8],
) -> Result<i64, String> {
    let key = new_key(pdf).map_err(|error| error.to_string())?;
    storage
        .put_checked(&key, pdf)
        .await
        .map_err(|error| error.to_string())?;
    let size_bytes = i64::try_from(pdf.len()).map_err(|_| "the résumé is too large".to_string())?;
    store
        .add_resume(
            owner,
            FILE_NAME,
            &StoredFile {
                key,
                size_bytes,
                sha256: sha256_hex(pdf),
            },
        )
        .await
        .map_err(|error| error.to_string())
}

fn invented_details() -> Details {
    Details {
        name: Some(NAME.to_string()),
        email: Some(EMAIL.to_string()),
        summary: Some(
            "Invented test profile for the loopback harness. Not a real person.".to_string(),
        ),
        address: Address {
            city: Some("Example City".to_string()),
            region: Some("EX".to_string()),
            country: Some("United States".to_string()),
            ..Address::default()
        },
        experience: vec![Experience {
            company: Some("Example Labs".to_string()),
            title: Some("Software Engineer".to_string()),
            start: Some("2020".to_string()),
            end: Some("2024".to_string()),
            highlights: vec!["Wrote tests for an invented product.".to_string()],
            ..Experience::default()
        }],
        skills: vec!["Rust".to_string(), "TypeScript".to_string()],
        ..Details::default()
    }
}

fn invented_answers() -> Vec<Change> {
    vec![
        Change {
            question: "target_titles".to_string(),
            country: None,
            from: None,
            to: Some(Reply::Answered {
                values: vec!["Software Engineer".to_string()],
            }),
        },
        Change {
            question: "work_arrangement".to_string(),
            country: None,
            from: None,
            to: Some(Reply::Answered {
                values: vec!["remote".to_string()],
            }),
        },
        Change {
            question: "employment_type".to_string(),
            country: None,
            from: None,
            to: Some(Reply::Answered {
                values: vec!["full_time".to_string()],
            }),
        },
    ]
}
