//! The adapter against the pinned MinIO image, and against a port where nothing listens.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axoflow_storage::{Error, MAX_OBJECT_BYTES, Storage, new_key, sha256_hex};

/// The throwaway store's address and credentials: `AXOFLOW_TEST_STORAGE_URL`, `http://key:secret@127.0.0.1:port`.
fn server() -> (String, String, String) {
    #[expect(
        clippy::disallowed_methods,
        reason = "the tests read the throwaway store's address from this variable, and no other"
    )]
    let url = std::env::var("AXOFLOW_TEST_STORAGE_URL").expect(
        "AXOFLOW_TEST_STORAGE_URL is not set: run through node scripts/with-test-db.mjs -- cargo test",
    );
    let rest = url.strip_prefix("http://").expect("an http URL");
    let (credentials, address) = rest.split_once('@').expect("credentials in the URL");
    let (key, secret) = credentials.split_once(':').expect("a key and a secret");
    assert!(address.starts_with("127.0.0.1:"), "loopback only");
    (format!("http://{address}"), key.into(), secret.into())
}

fn bucket_name(hint: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("test-{hint}-{}-{nanos}", std::process::id())
}

#[tokio::test]
async fn a_file_is_put_and_read_back_in_a_bucket_made_on_first_use() {
    let (endpoint, key, secret) = server();
    let storage = Storage::new(&endpoint, &bucket_name("put"), &key, &secret).unwrap();
    let name = new_key(b"%PDF-1.7 invented").unwrap();
    // The bucket is not there yet, so a put makes it.
    storage
        .put_checked(&name, b"%PDF-1.7 invented")
        .await
        .unwrap();
    storage.ensure_bucket().await.unwrap();
    storage.ensure_bucket().await.unwrap();
    assert_eq!(storage.get(&name).await.unwrap(), b"%PDF-1.7 invented");
    assert_eq!(storage.get("resumes/none").await, Err(Error::Missing));

    let largest = vec![7u8; MAX_OBJECT_BYTES];
    let name = new_key(&largest).unwrap();
    storage.put_checked(&name, &largest).await.unwrap();
    assert_eq!(storage.get(&name).await.unwrap(), largest);
}

#[tokio::test]
async fn a_request_without_the_credentials_is_refused() {
    let (endpoint, key, secret) = server();
    let bucket = bucket_name("creds");
    let storage = Storage::new(&endpoint, &bucket, &key, &secret).unwrap();
    storage.put("resumes/kept", b"private").await.unwrap();

    let wrong = Storage::new(&endpoint, &bucket, &key, "not-the-secret").unwrap();
    assert_eq!(wrong.get("resumes/kept").await, Err(Error::Unavailable));
    assert_eq!(
        wrong.put("resumes/kept", b"other").await,
        Err(Error::Unavailable)
    );

    let anonymous = format!("{endpoint}/{bucket}/resumes/kept");
    let status = reqwest::Client::new()
        .get(anonymous)
        .send()
        .await
        .unwrap()
        .status();
    assert_eq!(status.as_u16(), 403);
}

#[tokio::test]
async fn a_store_that_is_down_is_unavailable() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    let storage = Storage::new(&format!("http://127.0.0.1:{port}"), "b", "k", "s").unwrap();
    assert_eq!(storage.ensure_bucket().await, Err(Error::Unavailable));
    assert_eq!(
        storage.put("resumes/a", b"x").await,
        Err(Error::Unavailable)
    );
    assert_eq!(storage.get("resumes/a").await, Err(Error::Unavailable));
}

#[tokio::test]
async fn a_store_that_never_answers_is_given_up_on() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((stream, _)) = listener.accept().await {
            held.push(stream);
        }
    });
    let storage = Storage::new(&format!("http://127.0.0.1:{port}"), "b", "k", "s").unwrap();
    let answer = tokio::time::timeout(Duration::from_secs(25), storage.get("resumes/a")).await;
    assert_eq!(
        answer.expect("given up within the limit"),
        Err(Error::Unavailable)
    );
}

#[tokio::test]
async fn a_redirect_is_not_followed() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let other = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let other_port = other.local_addr().unwrap().port();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request).await.unwrap();
        let answer = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://127.0.0.1:{other_port}/x\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        stream.write_all(answer.as_bytes()).await.unwrap();
    });
    let storage = Storage::new(&format!("http://127.0.0.1:{port}"), "b", "k", "s").unwrap();
    assert_eq!(storage.get("resumes/a").await, Err(Error::Unavailable));
    let visited = tokio::time::timeout(Duration::from_millis(200), other.accept()).await;
    assert!(visited.is_err(), "the redirect target was called");
}

#[test]
fn names_say_the_hash_and_two_of_the_same_bytes_differ() {
    let first = new_key(b"same").unwrap();
    let second = new_key(b"same").unwrap();
    assert_ne!(first, second);
    for name in [first, second] {
        let rest = name.strip_prefix("resumes/").unwrap();
        let (random, hash) = rest.split_once('-').unwrap();
        assert_eq!(random.len(), 32);
        assert_eq!(hash, sha256_hex(b"same"));
    }
}

#[test]
fn settings_that_name_no_store_are_refused_and_nothing_secret_is_shown() {
    for endpoint in [
        "",
        "127.0.0.1:9000",
        "https://127.0.0.1:9000",
        "http://user:pass@127.0.0.1:9000",
        "http://127.0.0.1:9000/path",
        "http://127.0.0.1:9000?x=1",
    ] {
        assert!(matches!(
            Storage::new(endpoint, "b", "k", "s"),
            Err(Error::Settings)
        ));
    }
    for (bucket, key, secret) in [
        ("", "k", "s"),
        ("B/c", "k", "s"),
        ("b", "", "s"),
        ("b", "k", ""),
    ] {
        assert!(Storage::new("http://127.0.0.1:9000", bucket, key, secret).is_err());
    }
    let storage = Storage::new("http://127.0.0.1:9000", "b", "the-key", "the-secret").unwrap();
    assert_eq!(format!("{storage:?}"), "Storage(..)");
}
