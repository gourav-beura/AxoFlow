use alloc::{string::String, vec::Vec};
use serde::Deserialize;

/// A posting. Field names follow the JSON the scripts send (camelCase).
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub title: String,
    pub company: String,
    /// The company name the board sent, when it sends one. The stored company stays the board's web name.
    #[serde(default)]
    pub company_name: Option<String>,
    pub url: String,
    /// The employer's own ID for the opening, when the feed gives one.
    pub requisition_id: Option<String>,
    pub location: Option<String>,
    /// Plain text or HTML.
    pub description: Option<String>,
    /// Epoch milliseconds.
    pub posted_at: Option<f64>,
    pub salary: Option<Salary>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Salary {
    pub min: Option<f64>,
    pub max: Option<f64>,
    pub currency: Option<String>,
}

/// What the user is looking for.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Criteria {
    pub titles: Option<Titles>,
    pub locations: Option<Locations>,
    pub exclude_companies: Option<Vec<String>>,
    pub max_age_days: Option<f64>,
    /// Drop postings that require more years than this.
    pub max_required_years: Option<f64>,
    pub min_salary: Option<MinSalary>,
    pub prescore_threshold: Option<f64>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Titles {
    /// A title must match one of these, if any are given.
    pub include: Option<Vec<String>>,
    pub exclude: Option<Vec<String>>,
    /// Roles wanted most, and close alternatives. Used by the pre-score.
    pub targets: Option<Vec<String>>,
    pub adjacent: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Locations {
    pub always_allow: Option<Vec<String>>,
    pub block: Option<Vec<String>>,
    pub allow: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MinSalary {
    pub amount: f64,
    pub currency: String,
}

/// Facts about the applicant.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub skills: Option<Vec<String>>,
    pub years: Option<f64>,
    pub stretch_years: Option<f64>,
    pub needs_sponsorship: Option<bool>,
}
