//! Password hashing and the count of failed logins (docs/adr/0047-accounts.md).
//!
//! A hash is Argon2id with 19 MiB, 2 passes and 1 lane (the OWASP minimum) and a random salt, stored as a PHC string.
//! It runs off the async threads, and only a few run at once, so logins cannot stall the tools server or use up
//! memory.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use argon2::{Algorithm, Argon2, Params, PasswordHasher, PasswordVerifier, Version};
use tokio::sync::Semaphore;

/// How many hashes run at once: 38 MiB at most.
const HASHES_AT_ONCE: usize = 2;

const SALT_BYTES: usize = 16;

/// Compared with for an email that no account has, so that such a login does the same one hash. It matches no
/// password.
pub const DUMMY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/// The failed logins in a row that stop further tries.
pub const MAX_FAILURES: u32 = 10;

/// How long after the last failure the stop lasts.
pub const LOCKED_FOR: Duration = Duration::from_secs(15 * 60);

/// The most emails whose failures are remembered.
const MAX_TRACKED: usize = 10_000;

/// Why a hash could not be made or compared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HashFailed;

#[derive(Debug)]
pub struct Hasher {
    slots: Arc<Semaphore>,
}

impl Default for Hasher {
    fn default() -> Hasher {
        Hasher {
            slots: Arc::new(Semaphore::new(HASHES_AT_ONCE)),
        }
    }
}

impl Hasher {
    /// The PHC string of a new password.
    pub async fn hash(&self, password: String) -> Result<String, HashFailed> {
        self.run(move || hash_now(&password)).await?
    }

    /// True when the password is the one the PHC string was made from.
    pub async fn verify(&self, password: String, hash: String) -> Result<bool, HashFailed> {
        self.run(move || argon2().map(|argon2| verify_now(&argon2, &password, &hash)))
            .await?
    }

    /// Runs the work on a blocking thread. The slot goes with it, so a request that is given up does not free it while
    /// the work still runs.
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce() -> T + Send + 'static,
    ) -> Result<T, HashFailed> {
        let slot = Arc::clone(&self.slots)
            .acquire_owned()
            .await
            .map_err(|_| HashFailed)?;
        tokio::task::spawn_blocking(move || {
            let _slot = slot;
            work()
        })
        .await
        .map_err(|_| HashFailed)
    }
}

fn argon2() -> Result<Argon2<'static>, HashFailed> {
    let params = Params::new(19 * 1024, 2, 1, None).map_err(|_| HashFailed)?;
    Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
}

fn hash_now(password: &str) -> Result<String, HashFailed> {
    let mut salt = [0u8; SALT_BYTES];
    getrandom::fill(&mut salt).map_err(|_| HashFailed)?;
    argon2()?
        .hash_password_with_salt(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| HashFailed)
}

fn verify_now(argon2: &Argon2<'_>, password: &str, hash: &str) -> bool {
    PasswordVerifier::<str>::verify_password(argon2, password.as_bytes(), hash).is_ok()
}

/// The failed logins for each email, known or not, in memory. A restart clears them.
#[derive(Debug, Default)]
pub struct Attempts {
    tries: Mutex<HashMap<[u8; 32], (u32, Instant)>>,
}

impl Attempts {
    /// Counts one try before its password is checked, so tries made at the same moment cannot pass the limit
    /// together. False, with nothing counted, when the email is stopped. A successful login clears the count.
    pub fn begin(&self, email: [u8; 32], now: Instant) -> bool {
        let mut tries = self.tries.lock().unwrap_or_else(PoisonError::into_inner);
        let fresh = |last: Instant| now.saturating_duration_since(last) < LOCKED_FOR;
        let count = tries
            .get(&email)
            .filter(|(_, last)| fresh(*last))
            .map_or(0, |(count, _)| *count);
        if count >= MAX_FAILURES {
            return false;
        }
        if tries.len() >= MAX_TRACKED && !tries.contains_key(&email) {
            tries.retain(|_, (_, last)| fresh(*last));
            // Still full: forget the email with the fewest failures, the oldest of those, so a stopped one stays.
            if tries.len() >= MAX_TRACKED
                && let Some(least) = tries
                    .iter()
                    .min_by_key(|(_, (count, last))| (*count, *last))
                    .map(|(key, _)| *key)
            {
                tries.remove(&least);
            }
        }
        tries.insert(email, (count + 1, now));
        true
    }

    pub fn clear(&self, email: [u8; 32]) {
        self.tries
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&email);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_eleventh_try_waits_15_minutes_after_the_last_failure() {
        let attempts = Attempts::default();
        let start = Instant::now();
        let email = [1; 32];
        for second in 0..10 {
            assert!(attempts.begin(email, start + Duration::from_secs(second)));
        }
        let last = start + Duration::from_secs(9);
        assert!(!attempts.begin(email, last + LOCKED_FOR - Duration::from_secs(1)));
        assert!(
            attempts.begin([2; 32], last),
            "another email is not stopped"
        );
        assert!(attempts.begin(email, last + LOCKED_FOR));
    }

    #[test]
    fn a_success_clears_the_count() {
        let attempts = Attempts::default();
        let now = Instant::now();
        for _ in 0..10 {
            assert!(attempts.begin([1; 32], now));
        }
        attempts.clear([1; 32]);
        assert!(attempts.begin([1; 32], now));
    }

    #[test]
    fn the_count_of_emails_is_bounded_and_a_stopped_one_stays() {
        let attempts = Attempts::default();
        let now = Instant::now();
        for _ in 0..10 {
            attempts.begin([255; 32], now);
        }
        for number in 0..(MAX_TRACKED as u64 + 20) {
            let mut email = [0; 32];
            email[..8].copy_from_slice(&number.to_le_bytes());
            assert!(attempts.begin(email, now));
        }
        assert_eq!(attempts.tries.lock().unwrap().len(), MAX_TRACKED);
        assert!(!attempts.begin([255; 32], now));
    }

    #[test]
    fn a_hash_is_argon2id_with_a_new_salt_and_only_its_password_matches() {
        let password = "an invented long password";
        let first = hash_now(password).unwrap();
        assert!(
            first.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"),
            "{first}"
        );
        assert_ne!(first, hash_now(password).unwrap());
        let argon2 = argon2().unwrap();
        assert!(verify_now(&argon2, password, &first));
        assert!(!verify_now(&argon2, "an invented long passwore", &first));
        assert!(!verify_now(&argon2, password, DUMMY_HASH));
    }

    /// The dummy must be a string the library reads, so that it costs one hash.
    #[test]
    fn the_dummy_hash_is_one_the_library_reads() {
        assert!(argon2::PasswordHash::new(DUMMY_HASH).is_ok());
    }
}
