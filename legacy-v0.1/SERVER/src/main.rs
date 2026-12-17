//! Prismatik server entrypoint. Author: gh0stinthemirr0r · Version 0.1.0 · 2026-07-07
//! Archive only. No network listener, credentials, broker or session startup.

mod api;
mod broker;
mod config;
mod data;
mod engine;
mod journal;
mod live;
mod strategy;
mod types;
mod walkforward;

fn main() -> std::process::ExitCode {
    eprintln!("PRISMATIK v0.1 is an archived source snapshot. Server startup is disabled.");
    std::process::ExitCode::FAILURE
}

#[cfg(any())]
use prismatik_determinism::{Clock, SystemClock};
#[cfg(any())]
use std::sync::Arc;

// Historical startup wiring, excluded from all builds including tests.
#[cfg(any())]
async fn archived_startup() {
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let settings = match config::Settings::from_env() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("configuration error: {e}");
            std::process::exit(1);
        },
    };

    let ui_dir = std::env::var("PRISMATIK_UI_DIR")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|_| std::path::PathBuf::from("../ui/build"));
    let clock = Arc::new(SystemClock::new());
    let boot_nanos = clock.monotonic_nanos();

    let state = api::AppState {
        settings: settings.clone(),
        jobs: Arc::new(tokio::sync::Mutex::new(Default::default())),
        sessions: Arc::new(tokio::sync::Mutex::new(Default::default())),
        ui_dir: Arc::new(ui_dir),
        clock,
        boot_nanos,
    };

    let addr = std::net::SocketAddr::from((std::net::Ipv4Addr::LOCALHOST, settings.port));
    let listener = tokio::net::TcpListener::bind(addr).await.expect("bind");
    axum::serve(listener, api::router(state))
        .await
        .expect("serve");
}
