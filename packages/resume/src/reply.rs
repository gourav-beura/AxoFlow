//! The shape of the model's answer. The request's schema is derived from these types, every property is required, and
//! a scalar may be null. The API does not enforce text lengths, so the core does.

use axoflow_pipeline::profile::{Address, Certification, Details, Education, Experience, Project};
use schemars::{JsonSchema, Schema};
use serde::Deserialize;

/// Lists every property as required. Without this an optional value could be left out instead of set to null.
pub(crate) fn require_all(schema: &mut Schema) {
    let names: Option<Vec<String>> = schema
        .get("properties")
        .and_then(|properties| properties.as_object())
        .map(|properties| properties.keys().cloned().collect());
    if let Some(names) = names {
        schema.insert("required".to_string(), names.into());
    }
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
pub(crate) struct Answer {
    name: Option<String>,
    email: Option<String>,
    phone: Option<String>,
    address: AnswerAddress,
    linkedin: Option<String>,
    github: Option<String>,
    website: Option<String>,
    summary: Option<String>,
    education: Vec<AnswerEducation>,
    experience: Vec<AnswerExperience>,
    projects: Vec<AnswerProject>,
    skills: Vec<String>,
    certifications: Vec<AnswerCertification>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
struct AnswerAddress {
    street: Option<String>,
    city: Option<String>,
    region: Option<String>,
    #[serde(rename = "postalCode")]
    postal_code: Option<String>,
    country: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
struct AnswerEducation {
    school: Option<String>,
    degree: Option<String>,
    field: Option<String>,
    start: Option<String>,
    end: Option<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
struct AnswerExperience {
    company: Option<String>,
    title: Option<String>,
    location: Option<String>,
    start: Option<String>,
    end: Option<String>,
    highlights: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
struct AnswerProject {
    name: Option<String>,
    link: Option<String>,
    highlights: Vec<String>,
}

#[derive(Deserialize, JsonSchema)]
#[schemars(transform = require_all)]
struct AnswerCertification {
    name: Option<String>,
    issuer: Option<String>,
    date: Option<String>,
}

impl Answer {
    pub(crate) fn into_details(self) -> Details {
        let a = self.address;
        Details {
            name: self.name,
            email: self.email,
            phone: self.phone,
            address: Address {
                street: a.street,
                city: a.city,
                region: a.region,
                postal_code: a.postal_code,
                country: a.country,
            },
            linkedin: self.linkedin,
            github: self.github,
            website: self.website,
            summary: self.summary,
            education: self
                .education
                .into_iter()
                .map(|e| Education {
                    school: e.school,
                    degree: e.degree,
                    field: e.field,
                    start: e.start,
                    end: e.end,
                })
                .collect(),
            experience: self
                .experience
                .into_iter()
                .map(|e| Experience {
                    company: e.company,
                    title: e.title,
                    location: e.location,
                    start: e.start,
                    end: e.end,
                    highlights: e.highlights,
                })
                .collect(),
            projects: self
                .projects
                .into_iter()
                .map(|p| Project {
                    name: p.name,
                    link: p.link,
                    highlights: p.highlights,
                })
                .collect(),
            skills: self.skills,
            certifications: self
                .certifications
                .into_iter()
                .map(|c| Certification {
                    name: c.name,
                    issuer: c.issuer,
                    date: c.date,
                })
                .collect(),
        }
    }
}
