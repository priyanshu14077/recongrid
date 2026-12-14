//! worker: pull reconciliation jobs from JetStream, run Layer 1 + Layer 2,
//! write the result. Run as many replicas as you like.
//!
//! Safety under at-least-once delivery (CLAUDE.md rule 7):
//! - the bank line row is locked (`FOR UPDATE`) and skipped unless `unmatched`;
//! - `match_groups.job_id` is UNIQUE, so a replay can't create a second group;
//! - auto matches claim invoices with `UPDATE … WHERE status = 'open'`, and if
//!   another worker got there first the transaction rolls back and the job is
//!   retried (the claimed invoices are then no longer candidates).
//!
//! The pull uses JetStream's request API (`$JS.API.CONSUMER.MSG.NEXT`) directly,
//! because the async-nats stream API needs the `futures` crate, which isn't on
//! the approved dependency list.

mod process;

use std::time::Duration;

use anyhow::{Context, Result};
use async_nats::jetstream::{self, consumer::pull, stream};
use recon_core::jobs::{Job, CONSUMER, STREAM, SUBJECT};
use sqlx::postgres::PgPoolOptions;
use tracing::{error, info, warn};

use process::Outcome;

const PULL_EXPIRES: Duration = Duration::from_secs(5);
const RETRY_DELAY: Duration = Duration::from_secs(1);

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let db_url = std::env::var("DATABASE_URL").context("DATABASE_URL is not set")?;
    let nats_url = std::env::var("NATS_URL").context("NATS_URL is not set")?;

    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(&db_url)
        .await
        .context("connecting to Postgres")?;
    sqlx::migrate!("../../migrations")
        .run(&pool)
        .await
        .context("running migrations")?;

    let client = async_nats::connect(&nats_url)
        .await
        .with_context(|| format!("connecting to NATS at {nats_url}"))?;
    let js = jetstream::new(client.clone());
    let stream = js
        .get_or_create_stream(stream::Config {
            name: STREAM.into(),
            subjects: vec![SUBJECT.into()],
            storage: stream::StorageType::File,
            duplicate_window: Duration::from_secs(24 * 60 * 60),
            ..Default::default()
        })
        .await
        .context("creating JetStream stream")?;
    stream
        .get_or_create_consumer(
            CONSUMER,
            pull::Config {
                durable_name: Some(CONSUMER.into()),
                ack_policy: jetstream::consumer::AckPolicy::Explicit,
                ack_wait: Duration::from_secs(60),
                max_deliver: 5,
                ..Default::default()
            },
        )
        .await
        .context("creating durable consumer")?;
    info!("worker ready: consuming {SUBJECT} via durable consumer '{CONSUMER}'");

    let cfg = matcher::Config::default();
    tokio::select! {
        res = consume(&client, &pool, &cfg) => res,
        _ = shutdown_signal() => { info!("worker shutting down"); Ok(()) }
    }
}

async fn consume(
    client: &async_nats::Client,
    pool: &sqlx::PgPool,
    cfg: &matcher::Config,
) -> Result<()> {
    let next_subject = format!("$JS.API.CONSUMER.MSG.NEXT.{STREAM}.{CONSUMER}");
    let pull_request = format!(r#"{{"batch":1,"expires":{}}}"#, PULL_EXPIRES.as_nanos());
    loop {
        // An explicit inbox matters: JetStream delivers the pulled message under
        // its original subject (`recon.jobs`), which the client's shared request
        // multiplexer can't route, so plain `request()` would time out on every job.
        // With its own inbox, async-nats takes the next message on that subscription.
        let pull = async_nats::Request::new()
            .payload(pull_request.clone().into())
            .inbox(client.new_inbox())
            .timeout(Some(PULL_EXPIRES * 2));
        let msg = match client.send_request(next_subject.clone(), pull).await {
            Ok(m) => m,
            Err(e) if e.kind() == async_nats::RequestErrorKind::TimedOut => {
                warn!("pull timed out without a server reply; retrying");
                continue;
            }
            Err(e) => {
                warn!("pull failed: {e}; retrying");
                tokio::time::sleep(RETRY_DELAY).await;
                continue;
            }
        };
        // 404 (no messages) / 408 (request expired) arrive as status-only replies.
        if msg.status.is_some_and(|s| s != async_nats::StatusCode::OK) {
            continue;
        }
        let Some(ack_subject) = msg.reply.clone() else {
            warn!("message without ack subject; skipping");
            continue;
        };

        let job: Job = match serde_json::from_slice(&msg.payload) {
            Ok(j) => j,
            Err(e) => {
                error!("unparseable job, terminating it: {e}");
                client.publish(ack_subject, "+TERM".into()).await?;
                continue;
            }
        };

        match process::handle(pool, cfg, &job).await {
            Ok(Outcome::Done(what)) => {
                info!(job = %job.job_id, "{what}");
                // Request (not publish) so the server confirms the ack.
                if let Err(e) = client.request(ack_subject, "+ACK".into()).await {
                    warn!(job = %job.job_id, "ack not confirmed ({e}); a redelivery is harmless");
                }
            }
            Ok(Outcome::Retry(why)) => {
                info!(job = %job.job_id, "retrying: {why}");
                let nak = format!(r#"-NAK {{"delay":{}}}"#, RETRY_DELAY.as_nanos());
                client.publish(ack_subject, nak.into()).await?;
            }
            Err(e) => {
                error!(job = %job.job_id, "failed: {e:#}");
                let nak = format!(r#"-NAK {{"delay":{}}}"#, (RETRY_DELAY * 5).as_nanos());
                client.publish(ack_subject, nak.into()).await?;
            }
        }
    }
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
