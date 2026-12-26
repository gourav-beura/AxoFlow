//! Umami: the website's settings, and one page view.

use serde_json::json;

use crate::address::{self, Address};
use crate::{Outgoing, Page};

/// Umami ignores a sender its bot check matches, silently. This text passed that check; `AxoFlow` alone does not.
const USER_AGENT: &str = "Mozilla/5.0 (X11; Linux x86_64) AxoFlow/1.0";

/// Where page views go. Its `Debug` output holds neither the address nor the website ID.
#[derive(Clone, PartialEq, Eq)]
pub struct Umami {
    url: String,
    website: String,
}

impl core::fmt::Debug for Umami {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("Umami(..)")
    }
}

impl Umami {
    /// True when `url` can name an Umami: `https`, or `http` to this machine, with no user name, query or fragment.
    pub fn valid_url(url: &str) -> bool {
        address::parse(url).is_some()
    }

    /// The website of this ID, a UUID, on the Umami at `url`. None when either is not valid.
    pub fn new(url: &str, website: &str) -> Option<Umami> {
        let address = address::parse(url)?;
        let parts: Vec<&str> = website.split('-').collect();
        let uuid = parts.iter().map(|part| part.len()).eq([8, 4, 4, 4, 12])
            && parts
                .iter()
                .all(|part| part.bytes().all(|byte| byte.is_ascii_hexdigit()));
        uuid.then(|| Umami {
            url: format!(
                "{}/api/send",
                Address::base(address.scheme, address.authority, address.path)
            ),
            website: website.to_string(),
        })
    }

    /// The request that counts one view of `page`.
    pub(crate) fn view(&self, path: &str, title: &str) -> Outgoing {
        let body = json!({
            "type": "event",
            "payload": {
                "website": self.website,
                "hostname": "axoflow",
                "url": path,
                "title": title,
            },
        });
        Outgoing {
            url: self.url.clone(),
            headers: vec![
                ("Content-Type", "application/json".to_string()),
                ("User-Agent", USER_AGENT.to_string()),
            ],
            body: body.to_string(),
        }
    }

    pub(crate) fn page(&self, page: Page) -> Outgoing {
        self.view(page.path(), page.title())
    }
}
