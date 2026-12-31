//! The commands (AC18) and the settings `serve` refuses (AC16): a missing or invalid setting is named, and its value is not.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::commands::{Command, Target, execute, parse};
use axoflow_backend::settings::{Config, ConfigError, WorkerSettings};
use axoflow_pipeline::claim::Queue;
use support::{TOKEN, fresh};

fn args(text: &str) -> Vec<String> {
    text.split_whitespace().map(str::to_string).collect()
}

#[test]
fn the_commands_parse_and_bad_input_says_what_to_type() {
    assert_eq!(parse(&args("serve")), Ok(Command::Serve));
    assert_eq!(parse(&args("cap 25")), Ok(Command::Cap(25)));
    assert_eq!(parse(&args("check-reporting")), Ok(Command::CheckReporting));
    assert_eq!(
        parse(&args("remove-test-jobs")),
        Ok(Command::RemoveTestJobs)
    );
    assert_eq!(parse(&args("seed-test-env")), Ok(Command::SeedTestEnv));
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

/// AC3 through `Config::from_lookup`, the path `serve` takes: a bad `AXOFLOW_TOOLS_HOSTS` stops the start with the
/// setting's name and no value, so a parse error cannot be dropped on the way in.
#[test]
fn ac3_serve_refuses_a_bad_host_list_through_the_config_and_names_the_setting_only() {
    let base = [
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_TOOLS_TOKEN", TOKEN),
        ("AXOFLOW_STATIONS", "stand-in"),
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
    ];
    let with_hosts = |value: &'static str| {
        let mut pairs = base.to_vec();
        pairs.push(("AXOFLOW_TOOLS_HOSTS", value));
        pairs
    };

    let good = Config::from_lookup(env(&with_hosts("cephilab.tail6bc98a.ts.net:8444"))).unwrap();
    assert_eq!(
        good.hosts,
        vec!["cephilab.tail6bc98a.ts.net:8444".to_string()]
    );

    for value in [
        "a.example.net:8444,",
        "https://a.example.net:8444",
        "*.example.net",
        "a example.net",
        "a.example.net:65536",
        "a.example.net,,b.example.net",
    ] {
        let error = Config::from_lookup(env(&with_hosts(value))).unwrap_err();
        assert!(
            matches!(
                error,
                ConfigError::Invalid {
                    name: "AXOFLOW_TOOLS_HOSTS",
                    ..
                }
            ),
            "{value}: {error}"
        );
        let text = error.to_string();
        assert!(text.starts_with("AXOFLOW_TOOLS_HOSTS "), "{text}");
        assert!(
            !text.contains(value),
            "the message must not print the value: {text}"
        );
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
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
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

#[test]
fn add_refuses_a_flag_as_a_value_and_any_word_it_does_not_know() {
    let flag_as_value = parse(&args(
        "add --platform --company Acme --title T --url https://example.com/a",
    ));
    assert!(
        flag_as_value
            .unwrap_err()
            .contains("--platform needs a value"),
        "a flag name is never taken as a value"
    );

    let unquoted = parse(&args(
        "add --platform greenhouse --company Acme --title Senior Engineer --url https://example.com/a",
    ))
    .unwrap_err();
    assert!(unquoted.contains("\"Engineer\""), "{unquoted}");
    assert!(
        unquoted.contains("Quote"),
        "the message says what to type: {unquoted}"
    );

    let repeated = parse(&args(
        "add --platform greenhouse --platform greenhouse --company Acme --title T --url https://example.com/a",
    ));
    assert!(repeated.unwrap_err().contains("more than once"));

    let missing_url = parse(&args("add --platform greenhouse --company Acme --title T"));
    assert!(missing_url.unwrap_err().contains("--url is missing"));
}

#[tokio::test]
async fn add_says_when_the_job_was_already_stored_and_adds_nothing() {
    let (store, _options) = fresh("duplicate add").await;
    let line =
        "add --platform greenhouse --company Acme --title Engineer --url https://example.com/dup";
    execute(&store, parse(&args(line)).unwrap()).await.unwrap();
    let again = execute(
        &store,
        parse(&args(
            "add --platform lever --company Other --title Other --url https://example.com/dup",
        ))
        .unwrap(),
    )
    .await;
    let message = again.unwrap_err();
    assert!(message.contains("already stored"), "{message}");
    assert_eq!(store.board(Queue::Prepare).await.unwrap().waiting, 1);
}

#[test]
fn a_database_url_that_is_not_an_ip_address_names_the_setting_and_its_rule() {
    let with_localhost = [
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@localhost:5432/axoflow",
        ),
        ("AXOFLOW_TOOLS_TOKEN", TOKEN),
        ("AXOFLOW_STATIONS", "stand-in"),
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
    ];
    let text = Config::from_lookup(env(&with_localhost))
        .unwrap_err()
        .to_string();
    assert!(text.starts_with("DATABASE_URL must be"), "{text}");
    assert!(text.contains("127.0.0.1"), "{text}");
    assert!(!text.contains("secret-password"), "{text}");
}

/// Job ingest AC17: the pull is off unless the setting says on, and any other word stops the start and names it.
#[test]
fn the_pull_setting_is_on_or_off() {
    let settings = |value: Option<&'static str>| {
        let mut values = vec![
            (
                "DATABASE_URL",
                "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
            ),
            ("AXOFLOW_TOOLS_TOKEN", TOKEN),
            ("AXOFLOW_STATIONS", "stand-in"),
            ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ];
        values.extend(value.map(|value| ("AXOFLOW_PULL_JOBS", value)));
        Config::from_lookup(env(&values)).map(|config| config.pull_jobs)
    };
    assert_eq!(settings(Some("on")), Ok(true));
    assert_eq!(settings(Some("off")), Ok(false));
    assert_eq!(settings(None), Ok(false));
    let text = settings(Some("yes")).unwrap_err().to_string();
    assert_eq!(text, "AXOFLOW_PULL_JOBS must be on or off");
}

/// AC18 at the process boundary: bad input exits non-zero and prints what to fix. The binary is run with no database,
/// so the parse is what decides the exit code.
#[test]
fn bad_input_exits_non_zero_with_a_message_that_says_what_to_fix() {
    let binary = env!("CARGO_BIN_EXE_axoflow-backend");
    let run = |text: &str| {
        std::process::Command::new(binary)
            .args(text.split_whitespace())
            .env_clear()
            .output()
            .unwrap()
    };
    let flag_as_value = run("add --platform --company Acme --title T --url https://example.com/a");
    assert!(!flag_as_value.status.success(), "bad input exits non-zero");
    let stderr = String::from_utf8_lossy(&flag_as_value.stderr);
    assert!(stderr.contains("--platform needs a value"), "{stderr}");

    let unknown = run("bogus");
    assert!(!unknown.status.success());
    assert!(String::from_utf8_lossy(&unknown.stderr).starts_with("usage:"));
}

/// Reporting AC10: the check needs no database setting, and with nothing set each service is off.
#[test]
fn check_reporting_with_nothing_set_says_off_and_needs_no_database() {
    let binary = env!("CARGO_BIN_EXE_axoflow-backend");
    let output = std::process::Command::new(binary)
        .arg("check-reporting")
        .env_clear()
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        "GlitchTip: off\nUmami: off\n"
    );
    assert_eq!(String::from_utf8_lossy(&output.stderr), "");
}

/// Reporting AC10: one line for each service with what it answered, and exit status 1 when a send failed.
#[test]
fn check_reporting_prints_sent_and_failed_and_exits_1_when_one_failed() {
    let check = |errors: std::net::SocketAddr, views: std::net::SocketAddr| {
        let output = std::process::Command::new(env!("CARGO_BIN_EXE_axoflow-backend"))
            .arg("check-reporting")
            .env_clear()
            .envs([
                ("GLITCHTIP_DSN", format!("http://abc123@{errors}/errors/2")),
                ("UMAMI_URL", format!("http://{views}/analytics")),
                (
                    "UMAMI_WEBSITE_ID",
                    "00000000-1111-2222-3333-444444444444".to_string(),
                ),
            ])
            .output()
            .unwrap();
        (
            output.status.code(),
            String::from_utf8_lossy(&output.stdout).into_owned(),
        )
    };
    let (errors, _got_error) = support::stand_in();
    let (views, _got_view) = support::stand_in();
    assert_eq!(
        check(errors, views),
        (Some(0), "GlitchTip: sent\nUmami: sent\n".to_string())
    );

    // A port with no listener: the listener is dropped at once.
    let refused = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let (bot, _got_bot) = support::stand_in_answering(r#"{"beep":"boop"}"#);
    assert_eq!(
        check(refused, bot),
        (
            Some(1),
            "GlitchTip: failed: unreachable\nUmami: failed: ignored as a bot\n".to_string()
        )
    );
}

#[test]
fn ac3_the_host_list_is_read_strictly_and_a_bad_entry_names_the_setting_only() {
    use axoflow_backend::settings::parse_hosts;

    assert_eq!(parse_hosts("").unwrap(), Vec::<String>::new());
    assert_eq!(parse_hosts("   ").unwrap(), Vec::<String>::new());
    assert_eq!(
        parse_hosts("CephiLab.tail6bc98a.ts.net:8444,other.example.net").unwrap(),
        vec![
            "cephilab.tail6bc98a.ts.net:8444".to_string(),
            "other.example.net".to_string()
        ]
    );

    let bad = [
        "a.example.net:8444,",
        ",a.example.net",
        "a.example.net,,b.example.net",
        "https://a.example.net:8444",
        "a.example.net/path",
        "*.example.net",
        "user@a.example.net",
        "a example.net",
        "a.example.net:",
        "a.example.net:0",
        "a.example.net:65536",
        "a.example.net:8444:8444",
        "a.example.net:http",
        "a..example.net",
    ];
    for value in bad {
        let error = parse_hosts(value).unwrap_err().to_string();
        assert!(error.starts_with("AXOFLOW_TOOLS_HOSTS "), "{error}");
        assert!(
            !error.contains(value),
            "the message must not print the value: {error}"
        );
    }
}

/// The apply worker's two settings: none, one alone, an address off loopback and a short token.
#[test]
fn the_worker_settings_come_as_a_pair_for_a_loopback_worker() {
    let read = |pairs: &[(&str, &str)]| WorkerSettings::from_lookup(&env(pairs));
    let url = ("AXOFLOW_WORKER_URL", "http://127.0.0.1:8161");
    let token = ("AXOFLOW_WORKER_TOKEN", TOKEN);
    assert!(read(&[]).unwrap().is_none());
    assert!(read(&[("AXOFLOW_WORKER_URL", " ")]).unwrap().is_none());
    assert!(read(&[url, token]).unwrap().is_some());
    for (given, missing) in [(url, "AXOFLOW_WORKER_TOKEN"), (token, "AXOFLOW_WORKER_URL")] {
        let error = read(&[given]).unwrap_err();
        assert!(
            matches!(error, ConfigError::Missing(name) if name == missing),
            "{error}"
        );
    }
    for pairs in [
        [("AXOFLOW_WORKER_URL", "http://10.0.0.1:8161"), token],
        [url, ("AXOFLOW_WORKER_TOKEN", "too-short-token")],
    ] {
        let error = read(&pairs).unwrap_err().to_string();
        assert!(error.starts_with("AXOFLOW_WORKER_URL "), "{error}");
        assert!(
            !error.contains("10.0.0.1") && !error.contains("too-short-token"),
            "{error}"
        );
    }
}
