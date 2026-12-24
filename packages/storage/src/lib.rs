//! The adapter for AxoFlow's object store: it makes the bucket ready, puts a file and gets a file, with plain S3 calls
//! (docs/adr/0049-resume-files-in-minio.md). `rusty-s3` signs each request and `reqwest` sends it to the configured
//! address only: no redirect is followed and no proxy setting is read from the environment.
//!
//! No error holds a key, an address, a signed link or a credential.

use std::time::Duration;

use reqwest::{Client, Method, Response, StatusCode, Url, redirect};
use rusty_s3::{Bucket, Credentials, S3Action, UrlStyle};
use sha2::{Digest, Sha256};

/// How long one request may take, connecting included. An upload makes a few requests one after another, and the whole
/// answer must still come within 30 seconds when the store is stuck.
const REQUEST_LIMIT: Duration = Duration::from_secs(12);
const CONNECT_LIMIT: Duration = Duration::from_secs(3);
/// How long a signed link is good for. It is used at once and never leaves this crate.
const LINK_LIFETIME: Duration = Duration::from_secs(60);
/// The region every S3-compatible store accepts.
const REGION: &str = "us-east-1";

/// The largest file read back: the largest résumé (5 MiB).
pub const MAX_OBJECT_BYTES: usize = 5 * 1024 * 1024;

/// Why a store operation failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    /// The settings cannot name a store.
    Settings,
    /// The store did not answer, or refused the request.
    Unavailable,
    /// The store has no file under the key.
    Missing,
    /// The file is not the one that was expected.
    Mismatch,
    /// The operating system gave no random bytes.
    NoRandom,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(match self {
            Error::Settings => "the storage settings are not valid",
            Error::Unavailable => "the file store did not answer, or refused the request",
            Error::Missing => "the file store does not have the file",
            Error::Mismatch => "the stored file does not match",
            Error::NoRandom => "no random bytes",
        })
    }
}

impl core::error::Error for Error {}

/// One bucket in one store. Its `Debug` output holds no credential and no address.
#[derive(Clone)]
pub struct Storage {
    client: Client,
    bucket: Bucket,
    credentials: Credentials,
}

impl core::fmt::Debug for Storage {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Storage(..)")
    }
}

/// The SHA-256 of some bytes, in lower-case hex.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// A new name for a file: `resumes/<32 random hex>-<SHA-256 of the file>`. It says nothing about the person, no stored
/// file is ever overwritten, and a script can check a file by its name.
pub fn new_key(bytes: &[u8]) -> Result<String, Error> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| Error::NoRandom)?;
    Ok(format!("resumes/{}-{}", hex(&random), sha256_hex(bytes)))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

impl Storage {
    /// The store at `endpoint` (`http://host:port`, with no path, user or query) and its bucket. Nothing is sent.
    pub fn new(
        endpoint: &str,
        bucket: &str,
        access_key: &str,
        secret_key: &str,
    ) -> Result<Storage, Error> {
        let url = Url::parse(endpoint).map_err(|_| Error::Settings)?;
        let plain = url.scheme() == "http"
            && url.has_host()
            && url.path() == "/"
            && url.query().is_none()
            && url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none();
        let named = !bucket.is_empty()
            && bucket
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
        if !plain || !named || access_key.is_empty() || secret_key.is_empty() {
            return Err(Error::Settings);
        }
        let bucket = Bucket::new(url, UrlStyle::Path, bucket.to_string(), REGION)
            .map_err(|_| Error::Settings)?;
        let client = Client::builder()
            .no_proxy()
            .redirect(redirect::Policy::none())
            .connect_timeout(CONNECT_LIMIT)
            .timeout(REQUEST_LIMIT)
            .build()
            .map_err(|_| Error::Settings)?;
        Ok(Storage {
            client,
            bucket,
            credentials: Credentials::new(access_key, secret_key),
        })
    }

    /// Makes sure the bucket is there, creating it when it is not.
    pub async fn ensure_bucket(&self) -> Result<(), Error> {
        let url = self
            .bucket
            .head_bucket(Some(&self.credentials))
            .sign(LINK_LIFETIME);
        match self.send(Method::HEAD, url, None).await?.status() {
            status if status.is_success() => Ok(()),
            StatusCode::NOT_FOUND => {
                let url = self
                    .bucket
                    .create_bucket(&self.credentials)
                    .sign(LINK_LIFETIME);
                let status = self.send(Method::PUT, url, None).await?.status();
                // Another caller may have made it in between.
                if status.is_success() || status == StatusCode::CONFLICT {
                    Ok(())
                } else {
                    Err(Error::Unavailable)
                }
            }
            _ => Err(Error::Unavailable),
        }
    }

    /// Stores the bytes under the key. A bucket that is not there yet is made first.
    pub async fn put(&self, key: &str, bytes: &[u8]) -> Result<(), Error> {
        let mut status = self.put_once(key, bytes).await?;
        if status == StatusCode::NOT_FOUND {
            self.ensure_bucket().await?;
            status = self.put_once(key, bytes).await?;
        }
        if status.is_success() {
            Ok(())
        } else {
            Err(Error::Unavailable)
        }
    }

    async fn put_once(&self, key: &str, bytes: &[u8]) -> Result<StatusCode, Error> {
        let url = self
            .bucket
            .put_object(Some(&self.credentials), key)
            .sign(LINK_LIFETIME);
        Ok(self
            .send(Method::PUT, url, Some(bytes.to_vec()))
            .await?
            .status())
    }

    /// The file under the key. One larger than a résumé can be is a `Mismatch`, and is not read to its end.
    pub async fn get(&self, key: &str) -> Result<Vec<u8>, Error> {
        let url = self
            .bucket
            .get_object(Some(&self.credentials), key)
            .sign(LINK_LIFETIME);
        let mut response = self.send(Method::GET, url, None).await?;
        match response.status() {
            status if status.is_success() => {}
            StatusCode::NOT_FOUND => return Err(Error::Missing),
            _ => return Err(Error::Unavailable),
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Unavailable)? {
            if bytes.len() + chunk.len() > MAX_OBJECT_BYTES {
                return Err(Error::Mismatch);
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    /// Stores the bytes and reads them back. Only an equal size and SHA-256 count as stored.
    pub async fn put_checked(&self, key: &str, bytes: &[u8]) -> Result<(), Error> {
        self.put(key, bytes).await?;
        let read = self.get(key).await?;
        if read.len() == bytes.len() && sha256_hex(&read) == sha256_hex(bytes) {
            Ok(())
        } else {
            Err(Error::Mismatch)
        }
    }

    async fn send(
        &self,
        method: Method,
        url: Url,
        body: Option<Vec<u8>>,
    ) -> Result<Response, Error> {
        let mut request = self.client.request(method, url);
        if let Some(body) = body {
            request = request.body(body);
        }
        // The error holds the signed link, so it is dropped here.
        request.send().await.map_err(|_| Error::Unavailable)
    }
}
