//! worker: will consume `recon.jobs` and run the matchers/agent.
//!
//! Placeholder for the infrastructure step. It verifies NATS connectivity and
//! then idles. It deliberately does NOT subscribe yet: acking jobs without
//! processing them would lose them.

use anyhow::{Context, Result};
use tracing::info;

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let url = std::env::var("NATS_URL").context("environment variable NATS_URL is not set")?;
    let _client = async_nats::connect(&url)
        .await
        .with_context(|| format!("connecting to NATS at {url}"))?;
    info!("worker connected to NATS; matching not implemented yet, idling");

    shutdown_signal().await;
    info!("worker shutting down");
    Ok(())
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate()).expect("install SIGTERM handler");
        tokio::select! {
            _ = term.recv() => {}
            _ = tokio::signal::ctrl_c() => {}
        }
    }
    #[cfg(not(unix))]
    let _ = tokio::signal::ctrl_c().await;
}
