//! worker: pull reconciliation jobs from JetStream and write the results.
//! Run as many replicas as you like.
//!
//! Two queues:
//! - `recon.jobs` (durable consumer `workers`): Layers 1-2, pure matchers.
//!   Lines they can't settle become `needs_agent` and get a job on
//! - `recon.agent` (durable consumer `agents`): Layer 3, the Claude
//!   investigator. It only runs when ANTHROPIC_API_KEY is set; otherwise
//!   agent jobs wait in the stream until a worker with a key starts.
//!
//! `worker enqueue-agent` (re)publishes agent jobs for every `needs_agent`
//! line the agent hasn't answered yet, e.g. after adding an API key.
//!
//! Safety under at-least-once delivery (CLAUDE.md rule 7):
//! - the bank line row is locked (`FOR UPDATE`) and its status re-checked;
//! - `match_groups.job_id` is UNIQUE, so a replay can't create a second group;
//! - auto matches claim invoices with `UPDATE … WHERE status = 'open'`, and if
//!   another worker got there first the transaction rolls back and the job is
//!   retried (the claimed invoices are then no longer candidates).
//!
//! The pull uses JetStream's request API (`$JS.API.CONSUMER.MSG.NEXT`) directly,
//! because the async-nats stream API needs the `futures` crate, which isn't on
//! the approved dependency list.

mod layer3;
mod process;

use std::time::Duration;

use agent::Llm;
use anyhow::{Context, Result};
use async_nats::jetstream::{self, consumer::pull, stream};
use recon_core::jobs::{
    Job, AGENT_CONSUMER, AGENT_STREAM, AGENT_SUBJECT, CONSUMER, STREAM, SUBJECT,
};
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tracing::{error, info, warn};

use process::Outcome;

const PULL_EXPIRES: Duration = Duration::from_secs(5);
const RETRY_DELAY: Duration = Duration::from_secs(1);

#[derive(Clone, Copy)]
enum Queue {
    Match,
    Agent,
}

impl Queue {
    fn stream(self) -> &'static str {
        match self {
            Queue::Match => STREAM,
            Queue::Agent => AGENT_STREAM,
        }
    }
    fn subject(self) -> &'static str {
        match self {
            Queue::Match => SUBJECT,
            Queue::Agent => AGENT_SUBJECT,
        }
    }
    fn consumer(self) -> &'static str {
        match self {
            Queue::Match => CONSUMER,
            Queue::Agent => AGENT_CONSUMER,
        }
    }
    /// An investigation makes several API calls; give it room before redelivery.
    fn ack_wait(self) -> Duration {
        match self {
            Queue::Match => Duration::from_secs(60),
            Queue::Agent => Duration::from_secs(600),
        }
    }
    fn max_deliver(self) -> i64 {
        match self {
            Queue::Match => 5,
            Queue::Agent => 3,
        }
    }
}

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
        .max_connections(6)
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
    for q in [Queue::Match, Queue::Agent] {
        ensure_queue(&js, q).await?;
    }

    if std::env::args().nth(1).as_deref() == Some("enqueue-agent") {
        let (published, duplicates) = enqueue_agent_backlog(&pool, &js).await?;
        info!(
            published,
            duplicates, "agent jobs published to {AGENT_SUBJECT}"
        );
        return Ok(());
    }

    let cfg = matcher::Config::default();
    let agent = layer3::Agent::from_env(&pool)?;
    match &agent {
        Some(a) => info!(model = %a.llm.model(), "Layer 3 agent enabled"),
        None => {
            warn!("ANTHROPIC_API_KEY not set: Layer 3 disabled, agent jobs wait in {AGENT_SUBJECT}")
        }
    }
    info!("worker ready: consuming {SUBJECT} via durable consumer '{CONSUMER}'");

    let matching = consume(&client, &js, &pool, Queue::Match, &cfg, None);
    let investigating = async {
        match &agent {
            Some(a) => consume(&client, &js, &pool, Queue::Agent, &cfg, Some(a)).await,
            None => std::future::pending().await,
        }
    };
    tokio::select! {
        res = matching => res,
        res = investigating => res,
        _ = shutdown_signal() => { info!("worker shutting down"); Ok(()) }
    }
}

async fn ensure_queue(js: &jetstream::Context, q: Queue) -> Result<()> {
    let stream = js
        .get_or_create_stream(stream::Config {
            name: q.stream().into(),
            subjects: vec![q.subject().into()],
            storage: stream::StorageType::File,
            duplicate_window: Duration::from_secs(24 * 60 * 60),
            ..Default::default()
        })
        .await
        .with_context(|| format!("creating JetStream stream {}", q.stream()))?;
    stream
        .get_or_create_consumer(
            q.consumer(),
            pull::Config {
                durable_name: Some(q.consumer().into()),
                ack_policy: jetstream::consumer::AckPolicy::Explicit,
                ack_wait: q.ack_wait(),
                max_deliver: q.max_deliver(),
                ..Default::default()
            },
        )
        .await
        .with_context(|| format!("creating durable consumer {}", q.consumer()))?;
    Ok(())
}

/// Publish an agent job; the stable id makes repeats inside the duplicate
/// window a no-op. Returns true if JetStream saw it as a duplicate.
async fn publish_agent_job(
    js: &jetstream::Context,
    bank_line_id: i64,
    bank_ref: &str,
) -> Result<bool> {
    let job = Job::for_agent(bank_line_id, bank_ref);
    let mut headers = async_nats::HeaderMap::new();
    headers.insert(async_nats::header::NATS_MESSAGE_ID, job.job_id.as_str());
    let ack = js
        .publish_with_headers(AGENT_SUBJECT, headers, serde_json::to_vec(&job)?.into())
        .await?
        .await
        .context("waiting for JetStream ack")?;
    Ok(ack.duplicate)
}

/// Agent jobs for `needs_agent` lines the agent hasn't answered or given up on.
async fn enqueue_agent_backlog(pool: &PgPool, js: &jetstream::Context) -> Result<(usize, usize)> {
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT b.id, b.bank_ref FROM bank_lines b
         WHERE b.status = 'needs_agent'
           AND NOT EXISTS (SELECT 1 FROM audit_log a
                           WHERE a.entity = 'bank_line' AND a.entity_id = b.bank_ref
                             AND a.action IN ('agent_failed', 'agent_conflict'))
         ORDER BY b.id",
    )
    .fetch_all(pool)
    .await?;
    let mut duplicates = 0;
    for (id, bank_ref) in &rows {
        if publish_agent_job(js, *id, bank_ref).await? {
            duplicates += 1;
        }
    }
    Ok((rows.len() - duplicates, duplicates))
}

async fn consume(
    client: &async_nats::Client,
    js: &jetstream::Context,
    pool: &PgPool,
    queue: Queue,
    cfg: &matcher::Config,
    agent: Option<&layer3::Agent>,
) -> Result<()> {
    let next_subject = format!(
        "$JS.API.CONSUMER.MSG.NEXT.{}.{}",
        queue.stream(),
        queue.consumer()
    );
    let pull_request = format!(r#"{{"batch":1,"expires":{}}}"#, PULL_EXPIRES.as_nanos());
    loop {
        // An explicit inbox matters: JetStream delivers the pulled message under
        // its original subject, which the client's shared request multiplexer
        // can't route, so plain `request()` would time out on every job.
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

        let result = match agent {
            None => process::handle(pool, cfg, &job).await,
            Some(a) => layer3::handle(pool, a, &job).await,
        };
        let result = match result {
            // Queue Layer 3 before acking. If publishing fails, the job is
            // redelivered but finds the line already `needs_agent` and does
            // nothing; `worker enqueue-agent` is the backstop for that case.
            Ok(Outcome::Escalate(what)) => {
                match publish_agent_job(js, job.bank_line_id, &job.bank_ref).await {
                    Ok(_) => Ok(Outcome::Done(format!("{what}; agent job queued"))),
                    Err(e) => Err(e.context("queueing agent job")),
                }
            }
            other => other,
        };
        match result {
            Ok(Outcome::Done(what)) | Ok(Outcome::Escalate(what)) => {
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
