//! ingest: load data/ledger.csv + data/bank.csv into Postgres (upsert), then
//! publish one JetStream job per unmatched bank line to `recon.jobs`.
//!
//! Reads exactly two files. It never opens data/ground_truth.csv (CLAUDE.md rule 2).

mod load;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use async_nats::jetstream::{self, stream};
use chrono::NaiveDate;
use recon_core::{BankLine, LedgerEntry};
use rust_decimal::Decimal;
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tracing::info;

const STREAM: &str = "RECON_JOBS";
const SUBJECT: &str = "recon.jobs";

fn env(key: &str) -> Result<String> {
    std::env::var(key).with_context(|| format!("environment variable {key} is not set"))
}

fn open(dir: &Path, name: &str) -> Result<File> {
    let path = dir.join(name);
    File::open(&path).with_context(|| format!("cannot open {}", path.display()))
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let data_dir = PathBuf::from(std::env::var("DATA_DIR").unwrap_or_else(|_| "data".into()));
    let ledger = load::parse_ledger(open(&data_dir, "ledger.csv")?)?;
    let bank = load::parse_bank(open(&data_dir, "bank.csv")?)?;
    info!(
        ledger = ledger.len(),
        bank = bank.len(),
        "parsed CSVs from {}",
        data_dir.display()
    );

    let pool = PgPoolOptions::new()
        .max_connections(4)
        .connect(&env("DATABASE_URL")?)
        .await
        .context("connecting to Postgres")?;
    sqlx::migrate!("../../migrations")
        .run(&pool)
        .await
        .context("running migrations")?;

    let (l_new, l_upd) = upsert_ledger(&pool, &ledger).await?;
    let (b_new, b_upd) = upsert_bank(&pool, &bank).await?;
    info!(inserted = l_new, updated = l_upd, "ledger_entries upserted");
    info!(inserted = b_new, updated = b_upd, "bank_lines upserted");

    let (published, duplicates) = publish_unmatched(&pool, &env("NATS_URL")?).await?;
    info!(published, duplicates, "jobs published to {SUBJECT}");

    sqlx::query(
        "INSERT INTO audit_log (entity, entity_id, action, payload) VALUES ('ingest', $1, 'run', $2)",
    )
    .bind(chrono::Utc::now().to_rfc3339())
    .bind(serde_json::json!({
        "ledger_rows": ledger.len(), "ledger_inserted": l_new, "ledger_updated": l_upd,
        "bank_rows": bank.len(), "bank_inserted": b_new, "bank_updated": b_upd,
        "jobs_published": published, "jobs_deduplicated": duplicates,
    }))
    .execute(&pool)
    .await?;

    Ok(())
}

/// Count rows that were inserted (xmax = 0) vs updated by an upsert.
fn split_counts(flags: &[bool]) -> (usize, usize) {
    let inserted = flags.iter().filter(|f| **f).count();
    (inserted, flags.len() - inserted)
}

/// Upsert by doc_id in one statement. `status` is never overwritten, so
/// re-running ingest doesn't reset reconciliation progress.
async fn upsert_ledger(pool: &PgPool, rows: &[LedgerEntry]) -> Result<(usize, usize)> {
    let mut doc: Vec<&str> = Vec::with_capacity(rows.len());
    let mut cust: Vec<&str> = Vec::with_capacity(rows.len());
    let mut name: Vec<&str> = Vec::with_capacity(rows.len());
    let mut amount: Vec<Decimal> = Vec::with_capacity(rows.len());
    let mut ccy: Vec<&str> = Vec::with_capacity(rows.len());
    let mut posted: Vec<NaiveDate> = Vec::with_capacity(rows.len());
    let mut due: Vec<NaiveDate> = Vec::with_capacity(rows.len());
    for r in rows {
        doc.push(&r.doc_id);
        cust.push(&r.customer_id);
        name.push(&r.customer_name);
        amount.push(r.money.amount);
        ccy.push(r.money.currency.as_str());
        posted.push(r.posting_date);
        due.push(r.due_date);
    }
    let flags: Vec<bool> = sqlx::query_scalar(
        "INSERT INTO ledger_entries
             (doc_id, customer_id, customer_name, amount, currency, posting_date, due_date)
         SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[], $4::numeric[], $5::text[], $6::date[], $7::date[])
         ON CONFLICT (doc_id) DO UPDATE SET
             customer_id = EXCLUDED.customer_id, customer_name = EXCLUDED.customer_name,
             amount = EXCLUDED.amount, currency = EXCLUDED.currency,
             posting_date = EXCLUDED.posting_date, due_date = EXCLUDED.due_date,
             updated_at = now()
         RETURNING (xmax = 0)",
    )
    .bind(&doc)
    .bind(&cust)
    .bind(&name)
    .bind(&amount)
    .bind(&ccy)
    .bind(&posted)
    .bind(&due)
    .fetch_all(pool)
    .await
    .context("upserting ledger_entries")?;
    Ok(split_counts(&flags))
}

async fn upsert_bank(pool: &PgPool, rows: &[BankLine]) -> Result<(usize, usize)> {
    let mut bref: Vec<&str> = Vec::with_capacity(rows.len());
    let mut vdate: Vec<NaiveDate> = Vec::with_capacity(rows.len());
    let mut narr: Vec<&str> = Vec::with_capacity(rows.len());
    let mut amount: Vec<Decimal> = Vec::with_capacity(rows.len());
    let mut ccy: Vec<&str> = Vec::with_capacity(rows.len());
    for r in rows {
        bref.push(&r.bank_ref);
        vdate.push(r.value_date);
        narr.push(&r.narration);
        amount.push(r.money.amount);
        ccy.push(r.money.currency.as_str());
    }
    let flags: Vec<bool> = sqlx::query_scalar(
        "INSERT INTO bank_lines (bank_ref, value_date, narration, amount, currency)
         SELECT * FROM UNNEST($1::text[], $2::date[], $3::text[], $4::numeric[], $5::text[])
         ON CONFLICT (bank_ref) DO UPDATE SET
             value_date = EXCLUDED.value_date, narration = EXCLUDED.narration,
             amount = EXCLUDED.amount, currency = EXCLUDED.currency,
             updated_at = now()
         RETURNING (xmax = 0)",
    )
    .bind(&bref)
    .bind(&vdate)
    .bind(&narr)
    .bind(&amount)
    .bind(&ccy)
    .fetch_all(pool)
    .await
    .context("upserting bank_lines")?;
    Ok(split_counts(&flags))
}

/// Stable per-line job id. Used as the JetStream Nats-Msg-Id so re-publishing
/// the same line inside the duplicate window is dropped by the server.
fn job_id(bank_ref: &str) -> String {
    format!("recon.job.bank.{bank_ref}")
}

/// Publish one job per bank line still `unmatched`. Returns (published, deduplicated).
async fn publish_unmatched(pool: &PgPool, nats_url: &str) -> Result<(usize, usize)> {
    let client = async_nats::connect(nats_url)
        .await
        .with_context(|| format!("connecting to NATS at {nats_url}"))?;
    let js = jetstream::new(client);
    js.get_or_create_stream(stream::Config {
        name: STREAM.into(),
        subjects: vec![SUBJECT.into()],
        storage: stream::StorageType::File,
        duplicate_window: Duration::from_secs(24 * 60 * 60),
        ..Default::default()
    })
    .await
    .context("creating JetStream stream")?;

    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT id, bank_ref FROM bank_lines WHERE status = 'unmatched' ORDER BY id",
    )
    .fetch_all(pool)
    .await?;

    let mut acks = Vec::with_capacity(rows.len());
    for (id, bank_ref) in &rows {
        let jid = job_id(bank_ref);
        let mut headers = async_nats::HeaderMap::new();
        headers.insert(async_nats::header::NATS_MESSAGE_ID, jid.as_str());
        let body = serde_json::to_vec(&serde_json::json!({
            "job_id": jid, "bank_line_id": id, "bank_ref": bank_ref,
        }))?;
        acks.push(
            js.publish_with_headers(SUBJECT, headers, body.into())
                .await?,
        );
    }
    let mut duplicates = 0;
    for ack in acks {
        if ack.await.context("waiting for JetStream ack")?.duplicate {
            duplicates += 1;
        }
    }
    Ok((rows.len() - duplicates, duplicates))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn job_id_is_stable_for_the_same_line() {
        assert_eq!(job_id("BNK-000042"), job_id("BNK-000042"));
        assert_ne!(job_id("BNK-000042"), job_id("BNK-000043"));
    }

    #[test]
    fn split_counts_separates_inserts_from_updates() {
        assert_eq!(split_counts(&[true, false, true]), (2, 1));
        assert_eq!(split_counts(&[]), (0, 0));
    }
}
