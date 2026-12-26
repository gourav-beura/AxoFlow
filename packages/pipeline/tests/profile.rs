//! The profile rules: what a reading keeps (AC4, AC5) and what a save refuses (AC4, AC5, AC9 and the edge cases).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use axoflow_pipeline::profile::{
    Certification, Details, Education, Experience, FileProblem, MAX_FILE_BYTES, Notice, Problem,
    Project, check_details, check_resume_file, read_details,
};

fn some(text: &str) -> Option<String> {
    Some(text.to_string())
}

/// The smallest profile that can be saved.
fn minimal() -> Details {
    Details {
        name: some("Ada Byron"),
        email: some("ada@example.com"),
        ..Details::default()
    }
}

fn refused(details: Details) -> (String, Problem) {
    let refused = check_details(details).unwrap_err();
    (refused.field, refused.problem)
}

#[test]
fn every_key_is_required_and_unknown_keys_are_refused() {
    let full = serde_json::to_value(Details::default()).unwrap();
    assert!(serde_json::from_value::<Details>(full.clone()).is_ok());
    for key in full.as_object().unwrap().keys() {
        let mut without = full.clone();
        without.as_object_mut().unwrap().remove(key);
        assert!(
            serde_json::from_value::<Details>(without).is_err(),
            "{key} may not be left out"
        );
    }
    let mut extra = full.clone();
    extra["dateOfBirth"] = serde_json::json!("2000-01-01");
    assert!(serde_json::from_value::<Details>(extra).is_err());
    let mut address = full;
    address["address"].as_object_mut().unwrap().remove("city");
    assert!(serde_json::from_value::<Details>(address).is_err());
}

/// Text that holds an ID number: a reading blanks it and a save refuses it.
const ID_NUMBERS: &[&str] = &[
    "123-45-6789",
    "123 45 6789",
    "My number: 123\u{2013}45\u{2013}6789.",
    "SSN 123456789",
    "Social Security number: 123456789",
    "social-security no. 123.45.6789",
    "Passport No: X1234567",
    "passport number is 123456789",
    // More than one separator between the groups.
    "123 - 45 - 6789",
    "123  45  6789",
    "SSN: 123 - 45 - 6789",
    "SSN 123  45  6789",
    // Fewer than six digits after a label.
    "SSN: 6789",
    "SSN 6789",
    "SSN (last four): 6789",
    "SSN (last 4) 6789",
    "Social Security number: 6789",
    "Passport no. 12345",
    // Other text or a slash between the label and the digits.
    "SSN/TIN: 123456789",
    "Passport number (US): 123456789",
    "Passport (USA) 123456789",
    "SSN for payroll: 123456789",
    "Passport issued in India 123456789",
    // A slash between the groups, and masked first digits.
    "SSN 123/45/6789",
    "Social Security: 123 / 45 / 6789",
    "SSN: XXX-XX-6789",
    "SSN: ***-**-6789",
    "SSN xxx xx 6789",
    // Passport numbers with letters among the digits.
    "Passport number: ABC123456",
    "Passport No: 12AB34567",
    "Passport number: C01X00T47",
    // Words a filler does not know between the label and a number.
    "Passport holder: C1234567",
    "Passport book number: C1234567",
    "Passport issued in India: Z1234567",
    "Passport details: A1234567",
    "Passport number issued by India: 1234567",
    // Masked first digits after the long label.
    "Social Security XXX-XX-6789",
    "Social Security ***-**-6789",
];

/// Text that only looks like one, such as a year, a phone number, a postal code or a count.
const NOT_ID_NUMBERS: &[&str] = &[
    "+1 (555) 010-1234",
    "555-010-1234",
    "60614-1234",
    "2019 - 2024",
    "Jan 2020 to Present",
    "Passport 2019 - 2020 program",
    "Social Security Administration 2019",
    "Social Security Administration, 2019 - 2023",
    "Social Security Administration: 2019-2023",
    "Built the Passport login library for 40000 users",
    "Passport services desk, +1 555 123 4567",
    "Worked with the Social Security Administration from 2015",
    "+91 98765 43210",
    // A range of years right after a label.
    "Passport, 2019-2021",
    "Social Security, 2019-2023",
    "Passport 2019-2021",
    "Passport (2019-2021)",
    "Social Security 2019\u{2013}2023",
    // A phone number or a count with other words after the label.
    "Passport office helpline: 5551234567",
    "Passport Seva support desk 9876543210",
    "Passport.js auth layer: 100000 users",
    // A second year of two digits.
    "Passport 2019-21",
    "Passport (2019-21)",
    "Social Security, 2019-21",
    // A single bullet between a label and a year is a separator, not a mask.
    "Passport \u{2022} 2019",
    "US Passport \u{2022} 2019",
    "Social Security \u{2022} 2019 \u{2013} Present",
];

#[test]
fn a_reading_leaves_out_id_numbers_and_says_so() {
    for &text in ID_NUMBERS {
        let reading = read_details(Details {
            summary: some(text),
            skills: vec!["Rust".into(), text.into()],
            ..minimal()
        });
        assert_eq!(reading.details.summary, None, "{text}");
        assert_eq!(reading.details.skills, vec!["Rust".to_string()], "{text}");
        assert_eq!(reading.notices, vec![Notice::IdNumberRemoved], "{text}");
        let mut details = minimal();
        details.summary = some(text);
        assert_eq!(
            refused(details),
            ("summary".to_string(), Problem::IdNumber),
            "{text}"
        );
    }
}

#[test]
fn phone_numbers_postal_codes_and_years_are_not_id_numbers() {
    for &text in NOT_ID_NUMBERS {
        let mut details = minimal();
        details.phone = some(text);
        details.summary = some(text);
        let reading = read_details(details.clone());
        assert_eq!(reading.details.phone.as_deref(), Some(text));
        assert_eq!(reading.details.summary.as_deref(), Some(text));
        assert!(reading.notices.is_empty(), "{text}");
        assert!(check_details(details).is_ok(), "{text}");
    }
}

#[test]
fn a_reading_shortens_to_the_limit_and_a_save_refuses_it() {
    let long = "é".repeat(201);
    let reading = read_details(Details {
        name: some(&long),
        skills: (0..201).map(|i| format!("skill {i}")).collect(),
        education: vec![
            Education {
                school: some("A"),
                ..Education::default()
            };
            31
        ],
        ..Details::default()
    });
    assert_eq!(reading.details.name.unwrap().chars().count(), 200);
    assert_eq!(reading.details.skills.len(), 200);
    assert_eq!(reading.details.education.len(), 30);
    assert_eq!(reading.notices, vec![Notice::Shortened]);

    let mut details = minimal();
    details.name = some(&long);
    assert_eq!(
        refused(details),
        ("name".to_string(), Problem::TooLong(200))
    );
    // 200 emoji are 200 characters, not 400 or 800.
    let mut details = minimal();
    details.name = some(&"\u{1f600}".repeat(200));
    assert!(check_details(details).is_ok());
    let mut details = minimal();
    details.skills = vec!["x".into(); 201];
    assert_eq!(
        refused(details),
        ("skills".to_string(), Problem::TooMany(200))
    );
    let mut details = minimal();
    details.experience = vec![Experience {
        company: some("Acme"),
        highlights: vec!["ok".into(), "x".repeat(1001)],
        ..Experience::default()
    }];
    assert_eq!(
        refused(details),
        (
            "experience[0].highlights[1]".to_string(),
            Problem::TooLong(1000)
        )
    );
}

#[test]
fn text_is_cleaned_and_blank_entries_are_dropped() {
    let mut details = minimal();
    details.name = some("  Ada\u{0} \tByron\u{feff} ");
    details.phone = some(" \n ");
    details.summary = some("one\r\ntwo\u{7}");
    details.experience = vec![
        Experience::default(),
        Experience {
            title: some("Engineer"),
            highlights: vec!["  ".into(), "Built it".into()],
            ..Experience::default()
        },
    ];
    details.certifications = vec![Certification::default()];
    let saved = check_details(details).unwrap();
    assert_eq!(saved.name.as_deref(), Some("Ada  Byron"));
    assert_eq!(saved.phone, None);
    assert_eq!(saved.summary.as_deref(), Some("one\ntwo"));
    assert_eq!(saved.experience.len(), 1);
    assert_eq!(saved.experience[0].highlights, vec!["Built it".to_string()]);
    assert!(saved.certifications.is_empty());
}

#[test]
fn a_save_needs_a_name_an_email_and_what_names_each_entry() {
    assert_eq!(
        refused(Details::default()),
        ("name".to_string(), Problem::Required)
    );
    let mut details = minimal();
    details.email = None;
    assert_eq!(refused(details), ("email".to_string(), Problem::Required));
    for text in ["ada", "ada@example", "a b@example.com", "a@b@example.com"] {
        let mut details = minimal();
        details.email = some(text);
        assert_eq!(
            refused(details),
            ("email".to_string(), Problem::NotAnEmail),
            "{text}"
        );
    }
    let mut details = minimal();
    details.experience = vec![
        Experience::default(),
        Experience {
            location: some("Remote"),
            ..Experience::default()
        },
    ];
    // The index is the one that was sent, so the page can focus that entry.
    assert_eq!(
        refused(details),
        (
            "experience[1].company".to_string(),
            Problem::NeedsCompanyOrTitle
        )
    );
    let mut details = minimal();
    details.education = vec![Education {
        start: some("2019"),
        ..Education::default()
    }];
    assert_eq!(
        refused(details),
        (
            "education[0].school".to_string(),
            Problem::NeedsSchoolOrDegree
        )
    );
    let mut details = minimal();
    details.projects = vec![Project {
        link: some("example.com"),
        ..Project::default()
    }];
    assert_eq!(
        refused(details),
        ("projects[0].name".to_string(), Problem::Required)
    );
    let mut details = minimal();
    details.certifications = vec![Certification {
        issuer: some("Acme"),
        ..Certification::default()
    }];
    assert_eq!(
        refused(details),
        ("certifications[0].name".to_string(), Problem::Required)
    );
}

#[test]
fn links_get_https_and_other_schemes_are_refused_or_left_blank() {
    for (given, kept) in [
        ("linkedin.com/in/ada", "https://linkedin.com/in/ada"),
        ("HTTP://example.com", "http://example.com"),
        ("www.example.com:8080/a", "https://www.example.com:8080/a"),
    ] {
        let mut details = minimal();
        details.linkedin = some(given);
        assert_eq!(
            check_details(details).unwrap().linkedin.as_deref(),
            Some(kept)
        );
    }
    for given in [
        "javascript:alert(1)",
        "mailto:ada@example.com",
        "ftp://example.com/a",
        "LinkedIn",
        "example.com/a b",
    ] {
        let mut details = minimal();
        details.website = some(given);
        let reading = read_details(details.clone());
        assert_eq!(reading.details.website, None, "{given}");
        assert!(reading.notices.is_empty(), "{given}");
        assert_eq!(
            refused(details),
            ("website".to_string(), Problem::NotALink),
            "{given}"
        );
    }
}

#[test]
fn a_refusal_names_the_field_and_never_the_value() {
    let mut details = minimal();
    details.phone = some("123-45-6789");
    let message = check_details(details).unwrap_err().to_string();
    assert!(message.starts_with("phone: "), "{message}");
    assert!(!message.contains("6789"), "{message}");
}

#[test]
fn only_a_named_pdf_within_the_size_limit_is_a_resume() {
    assert_eq!(
        check_resume_file("cv\u{0}.pdf", b"%PDF-1.7"),
        Ok("cv.pdf".to_string())
    );
    assert_eq!(check_resume_file("cv.pdf", b""), Err(FileProblem::NotPdf));
    assert_eq!(
        check_resume_file("cv.pdf", b"PK\x03\x04"),
        Err(FileProblem::NotPdf)
    );
    assert_eq!(
        check_resume_file(" ", b"%PDF-1.7"),
        Err(FileProblem::NoName)
    );
    assert_eq!(
        check_resume_file(&"a".repeat(201), b"%PDF-1.7"),
        Err(FileProblem::NameTooLong)
    );
    let mut bytes = b"%PDF-".to_vec();
    bytes.resize(MAX_FILE_BYTES, b' ');
    assert!(check_resume_file("cv.pdf", &bytes).is_ok());
    bytes.push(b' ');
    assert_eq!(
        check_resume_file("cv.pdf", &bytes),
        Err(FileProblem::TooLarge)
    );
}
