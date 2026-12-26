//! What an account's email and password may be (docs/adr/0047-accounts.md). No message here holds a value that was
//! sent.

use alloc::string::String;

/// The longest email, in Unicode characters.
pub const MAX_EMAIL_CHARS: usize = 254;

/// NIST SP 800-63B-4 asks for 15 characters when a password is the only factor.
pub const MIN_PASSWORD_CHARS: usize = 15;

/// The longest password, in Unicode characters.
pub const MAX_PASSWORD_CHARS: usize = 200;

/// Common passwords that are long enough to pass the length rule, in lower case. Shorter ones are refused anyway.
const COMMON_PASSWORDS: &[&str] = &[
    "000000000000000000000",
    "123123123123123",
    "123456123456123456",
    "123456789012345",
    "1234567890123456",
    "12345678901234567890",
    "1234567890qwertyuiop",
    "1q2w3e4r5t6y7u8i",
    "1q2w3e4r5t6y7u8i9o0p",
    "1qaz2wsx3edc4rfv",
    "abc123abc123abc123",
    "abcdefghijklmnop",
    "adminadminadminadmin",
    "changemechangeme",
    "correcthorsebatterystaple",
    "iloveyouiloveyou",
    "letmeinletmeinletmein",
    "mypasswordispassword",
    "password1234567",
    "password12345678",
    "password123456789",
    "passwordpassword",
    "passwordpassword1",
    "qwerty123456789",
    "qwertyqwertyqwerty",
    "qwertyuiop123456",
    "qwertyuiopasdfgh",
    "qwertyuiopasdfghjkl",
    "thisismypassword",
    "welcomewelcome1",
    "zxcvbnmasdfghjkl",
];

/// Why an email or a password cannot be used. `field` is `email` or `password`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Refused {
    pub field: &'static str,
    pub reason: &'static str,
}

impl core::fmt::Display for Refused {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "{}: {}", self.field, self.reason)
    }
}

const fn email(reason: &'static str) -> Refused {
    Refused {
        field: "email",
        reason,
    }
}

const fn password(reason: &'static str) -> Refused {
    Refused {
        field: "password",
        reason,
    }
}

/// The email as it is stored and compared: trimmed and in lower case.
pub fn check_email(text: &str) -> Result<String, Refused> {
    let trimmed = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let lower = trimmed.to_lowercase();
    if lower.chars().count() > MAX_EMAIL_CHARS {
        return Err(email("Use at most 254 characters."));
    }
    let parts = lower.split_once('@');
    let one_at = parts.is_some_and(|(name, domain)| {
        !name.is_empty() && !domain.is_empty() && !domain.contains('@')
    });
    let clean = !lower
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '\u{feff}');
    if !one_at || !clean {
        return Err(email("Enter a valid email address."));
    }
    Ok(lower)
}

/// Checks a new password. `account_email` is the email as `check_email` returned it. The password is never trimmed or
/// changed.
pub fn check_password(text: &str, account_email: &str) -> Result<(), Refused> {
    let length = text.chars().count();
    if length < MIN_PASSWORD_CHARS {
        return Err(password("Use at least 15 characters."));
    }
    if length > MAX_PASSWORD_CHARS {
        return Err(password("Use at most 200 characters."));
    }
    let lower = text.to_lowercase();
    if lower == account_email {
        return Err(password("Do not use your email as the password."));
    }
    let mut characters = text.chars();
    let first = characters.next();
    if characters.all(|c| Some(c) == first) {
        return Err(password("Do not repeat one character."));
    }
    if COMMON_PASSWORDS.contains(&lower.as_str()) {
        return Err(password("This password is too common. Choose another."));
    }
    Ok(())
}
