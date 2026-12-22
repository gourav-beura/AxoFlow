//! The commands (AC18) and the settings `serve` refuses (AC16): a missing or invalid setting is named, and its value is not.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::commands::{Command, Target, execute, parse};
use axoflow_backend::settings::{Config, ConfigError};
use axoflow_pipeline::claim::Queue;
use support::{TOKEN, fresh};

fn args(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}

#[test]
fn the_commands_parse_and_bad_input_says_what_to_type() {
    assert_eq!(parse(&args("serve")), Ok(Command::Serve));
    assert_eq!(parse(&args("cap 25")), Ok(Command::Cap(25)));
    assert_eq!(parse(&args("pause 7")), Ok(Command::Pause(Target::Job(7))));
    assert_eq!(
        parse(&args("resume --all")),
        Ok(Command::Resume(Target::All))
    );
    assert_eq!(
        parse(&args(
            "add --platform greenhouse --company Acme --title Engineer --url https://example.com/a"
        )),
        Ok(Command::Add {
            platform: "greenhouse".into(),
            company: "Acme".into(),
            title: "Engineer".into(),
            url: "https://example.com/a".into(),
        })
    );
    assert!(
        parse(&args("cap lots"))
            .unwrap_err()
            .contains("whole number")
    );
    assert!(parse(&args("pause 0")).unwrap_err().contains("1 or more"));
    assert!(
        parse(&args("add --platform greenhouse"))
            .unwrap_err()
            .contains("--company")
    );
    assert!(parse(&args("bogus")).unwrap_err().starts_with("usage:"));
}

#[tokio::test]
async fn the_commands_change_the_database_and_the_board_shows_it() {
    let (store, _options) = fresh("commands").await;
    let added = execute(
        &store,
        parse(&args("add --platform greenhouse --company Acme --title Engineer --url https://example.com/cmd"))
            .unwrap(),
    )
    .await
    .unwrap();
    assert!(added.ends_with("is found"), "{added}");
    let id = store.board(Queue::Prepare).await.unwrap().first_waiting[0].id;
    assert!(store.board(Queue::Prepare).await.unwrap().first_waiting[0].sent_by_you);

    execute(&store, parse(&args(&format!("pause {id}"))).unwrap())
        .await
        .unwrap();
    assert_eq!(store.board(Queue::Prepare).await.unwrap().paused, 1);
    execute(&store, parse(&args(&format!("resume {id}"))).unwrap())
        .await
        .unwrap();
    assert_eq!(store.board(Queue::Prepare).await.unwrap().paused, 0);

    execute(&store, parse(&args("pause --all")).unwrap())
        .await
        .unwrap();
    assert!(
        store
            .board(Queue::Prepare)
            .await
            .unwrap()
            .settings
            .pause_all
    );
    execute(&store, parse(&args("resume --all")).unwrap())
        .await
        .unwrap();
    assert!(
        !store
            .board(Queue::Prepare)
            .await
            .unwrap()
            .settings
            .pause_all
    );

    execute(&store, parse(&args("cap 3")).unwrap())
        .await
        .unwrap();
    assert_eq!(
        store
            .board(Queue::Prepare)
            .await
            .unwrap()
            .settings
            .daily_cap,
        3
    );
}

#[tokio::test]
async fn a_bad_command_fails_with_a_message_and_changes_nothing() {
    let (store, _options) = fresh("bad commands").await;
    let missing = execute(&store, parse(&args("pause 999")).unwrap()).await;
    assert!(missing.unwrap_err().contains("999"));
    let bad_url = execute(
        &store,
        parse(&args(
            "add --platform greenhouse --company Acme --title Engineer --url ftp://x",
        ))
        .unwrap(),
    )
    .await;
    assert!(bad_url.unwrap_err().contains("http"));
    assert_eq!(store.board(Queue::Prepare).await.unwrap().waiting, 0);
}

fn env(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let owned: Vec<(String, String)> = pairs
        .iter()
        .map(|(key, value)| ((*key).to_string(), (*value).to_string()))
        .collect();
    move |name: &str| {
        owned
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.clone())
    }
}

#[test]
fn ac16_serve_refuses_a_missing_or_bad_setting_and_names_it_without_its_value() {
    let good = [
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_TOOLS_TOKEN", TOKEN),
        ("AXOFLOW_STATIONS", "stand-in"),
    ];
    let config = Config::from_lookup(env(&good)).unwrap();
    assert_eq!(
        config.addr.to_string(),
        "127.0.0.1:8787",
        "the default is loopback"
    );

    let without_stations: Vec<(&str, &str)> = good
        .iter()
        .copied()
        .filter(|(k, _)| *k != "AXOFLOW_STATIONS")
        .collect();
    assert_eq!(
        Config::from_lookup(env(&without_stations)),
        Err(ConfigError::Missing("AXOFLOW_STATIONS"))
    );

    let short = [("AXOFLOW_TOOLS_TOKEN", "too-short")];
    let mut short_env: Vec<(&str, &str)> = good
        .iter()
        .copied()
        .filter(|(k, _)| *k != "AXOFLOW_TOOLS_TOKEN")
        .collect();
    short_env.extend(short);
    let error = Config::from_lookup(env(&short_env)).unwrap_err();
    assert_eq!(
        error.to_string(),
        "AXOFLOW_TOOLS_TOKEN must be at least 32 characters"
    );

    let mut public: Vec<(&str, &str)> = good.to_vec();
    public.push(("AXOFLOW_TOOLS_ADDR", "0.0.0.0:8787"));
    let error = Config::from_lookup(env(&public)).unwrap_err().to_string();
    assert!(error.contains("loopback"), "{error}");

    let mut wrong_stations: Vec<(&str, &str)> = good
        .iter()
        .copied()
        .filter(|(k, _)| *k != "AXOFLOW_STATIONS")
        .collect();
    wrong_stations.push(("AXOFLOW_STATIONS", "real"));
    let error = Config::from_lookup(env(&wrong_stations))
        .unwrap_err()
        .to_string();
    assert_eq!(error, "AXOFLOW_STATIONS must be stand-in");

    for error in [
        Config::from_lookup(env(&without_stations)).unwrap_err(),
        Config::from_lookup(env(&public)).unwrap_err(),
    ] {
        let text = error.to_string();
        assert!(
            !text.contains("secret-password") && !text.contains(TOKEN),
            "{text}"
        );
    }
}
