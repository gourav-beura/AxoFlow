//! The calls of a take-over (docs/adr/0065-take-over.md): the user takes the form, renews, sends input and a file. The
//! worker is told what the user did and answers with what their device needs to know. Nothing here is printed or logged:
//! the input types have no `Debug` output of their values.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{CALL_LIMIT, Error, PLAN_LIMIT, Worker, checked_id, parsed};
use reqwest::Method;

/// The size of the user's screen, which the page is laid out at.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}

/// One thing the user did.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Input {
    Down {
        x: u32,
        y: u32,
    },
    Up {
        x: u32,
        y: u32,
    },
    Move {
        x: u32,
        y: u32,
    },
    Wheel {
        x: u32,
        y: u32,
        dx: i32,
        dy: i32,
    },
    Text {
        text: String,
    },
    Paste {
        text: String,
    },
    Key {
        key: String,
        shift: bool,
        ctrl: bool,
    },
    Choose {
        menu: String,
        options: Vec<u32>,
    },
    Resize {
        width: u32,
        height: u32,
    },
}

/// What the user did since the batch before, in order.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Batch {
    /// Grows by one with each batch: a batch that is not newer than the last is dropped.
    pub seq: u64,
    /// The size of the picture the user looked at.
    pub seen: Size,
    pub events: Vec<Input>,
}

impl core::fmt::Debug for Batch {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "Batch({})", self.seq)
    }
}

/// The file the user picked for a file box, with its bytes as base64.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ChosenFile {
    /// The file box, as the worker named it.
    #[serde(rename = "box")]
    pub field: String,
    pub name: String,
    #[serde(rename = "type")]
    pub media: String,
    pub data: String,
}

impl core::fmt::Debug for ChosenFile {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("ChosenFile(..)")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    pub label: String,
    pub selected: bool,
}

/// A native menu of the page, whose own popup the picture does not show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Menu {
    pub id: String,
    pub label: String,
    pub multiple: bool,
    pub options: Vec<Choice>,
}

/// A file box that waits for a file of the user's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FileWanted {
    pub id: String,
    pub accept: String,
}

/// What the user's device needs after what it sent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Feedback {
    /// Where the text boxes are, so that the device opens its keyboard on a tap there.
    pub boxes: Vec<Rect>,
    pub menu: Option<Menu>,
    pub file: Option<FileWanted>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Claimed {
    control: String,
    boxes: Vec<Rect>,
    menu: Option<Menu>,
    file: Option<FileWanted>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SharedClaim {
    control: String,
    boxes: Vec<Rect>,
    menu: Option<Menu>,
    file: Option<FileWanted>,
    dropped: bool,
}

impl Worker {
    async fn hands(
        &self,
        id: &str,
        what: &str,
        body: Value,
        limit: std::time::Duration,
    ) -> Result<reqwest::Response, Error> {
        let path = format!("fills/{}/hands{what}", checked_id(id)?);
        self.send(Method::POST, &path, Some(body), limit).await
    }

    async fn share_call(
        &self,
        id: &str,
        what: &str,
        body: Value,
        limit: std::time::Duration,
    ) -> Result<reqwest::Response, Error> {
        let path = format!("fills/{}/share{what}", checked_id(id)?);
        self.send(Method::POST, &path, Some(body), limit).await
    }

    async fn finish_call(
        &self,
        id: &str,
        what: &str,
        body: Value,
        limit: std::time::Duration,
    ) -> Result<reqwest::Response, Error> {
        let path = format!("fills/{}/finish-hands{what}", checked_id(id)?);
        self.send(Method::POST, &path, Some(body), limit).await
    }

    pub(crate) async fn finish_claim(
        &self,
        id: &str,
        size: Size,
    ) -> Result<(String, Feedback), Error> {
        let body = json!({ "width": size.width, "height": size.height });
        let claimed: Claimed = parsed(self.finish_call(id, "", body, PLAN_LIMIT).await?).await?;
        let feedback = Feedback {
            boxes: claimed.boxes,
            menu: claimed.menu,
            file: claimed.file,
        };
        Ok((claimed.control, feedback))
    }

    pub async fn finish_renew(&self, id: &str, control: &str) -> Result<Feedback, Error> {
        let body = json!({ "control": control });
        parsed(self.finish_call(id, "/renew", body, CALL_LIMIT).await?).await
    }

    pub async fn finish_input(
        &self,
        id: &str,
        control: &str,
        batch: &Batch,
    ) -> Result<Feedback, Error> {
        let body = json!({
            "control": control,
            "seq": batch.seq,
            "seen": batch.seen,
            "events": batch.events,
        });
        parsed(self.finish_call(id, "/input", body, PLAN_LIMIT).await?).await
    }

    /// The person takes shared control. Blocks stay on. `dropped` is true when a taking click was not forwarded.
    pub async fn share(
        &self,
        id: &str,
        size: Size,
        click: Option<(u32, u32)>,
    ) -> Result<(String, Feedback, bool), Error> {
        let mut body = json!({ "width": size.width, "height": size.height });
        if let Some((x, y)) = click {
            body["click"] = json!({ "x": x, "y": y });
        }
        let claimed: SharedClaim = parsed(self.share_call(id, "", body, PLAN_LIMIT).await?).await?;
        let feedback = Feedback {
            boxes: claimed.boxes,
            menu: claimed.menu,
            file: claimed.file,
        };
        Ok((claimed.control, feedback, claimed.dropped))
    }

    /// Hand control back after a reread. The report is the worker's.
    pub async fn hand_back(&self, id: &str, control: &str) -> Result<(), Error> {
        let body = json!({ "control": control });
        self.share_call(id, "/hand-back", body, PLAN_LIMIT).await?;
        Ok(())
    }

    /// The user takes over the fill, or takes control back on this device. The control ID before it stops working.
    pub async fn take_over(&self, id: &str, size: Size) -> Result<(String, Feedback), Error> {
        let body = json!({ "width": size.width, "height": size.height });
        let claimed: Claimed = parsed(self.hands(id, "", body, PLAN_LIMIT).await?).await?;
        let feedback = Feedback {
            boxes: claimed.boxes,
            menu: claimed.menu,
            file: claimed.file,
        };
        Ok((claimed.control, feedback))
    }

    /// The user's page is there: the block stays lifted for one more lease.
    pub async fn renew(&self, id: &str, control: &str) -> Result<Feedback, Error> {
        let body = json!({ "control": control });
        parsed(self.hands(id, "/renew", body, CALL_LIMIT).await?).await
    }

    pub async fn input(&self, id: &str, control: &str, batch: &Batch) -> Result<Feedback, Error> {
        let body = json!({
            "control": control,
            "seq": batch.seq,
            "seen": batch.seen,
            "events": batch.events,
        });
        parsed(self.hands(id, "/input", body, PLAN_LIMIT).await?).await
    }

    pub async fn attach(
        &self,
        id: &str,
        control: &str,
        file: &ChosenFile,
    ) -> Result<Feedback, Error> {
        let body = json!({
            "control": control,
            "box": file.field,
            "name": file.name,
            "type": file.media,
            "data": file.data,
        });
        parsed(self.hands(id, "/file", body, PLAN_LIMIT).await?).await
    }
}
