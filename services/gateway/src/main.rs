//! gateway: HTTP API.
//! - `/healthz`
//! - `/api/stats`: row counts, bank lines by status, groups by layer, Layer 3 usage

use std::collections::BTreeMap;

use anyhow::{Context, Result};
use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;
use tracing::info;

#[derive(Serialize)]
struct Stats {
    ledger_entries: i64,
    bank_lines: i64,
    bank_lines_unmatched: i64,
    match_groups: i64,
    bank_lines_by_status: BTreeMap<String, i64>,
    /// "layer N <state>" -> count, e.g. "layer 1 auto", "layer 3 suggested".
    match_groups_by_layer: BTreeMap<String, i64>,
    llm: LlmUsage,
}

#[derive(Serialize)]
struct LlmUsage {
    calls: i64,
    input_tokens: i64,
    output_tokens: i64,
}

fn internal(e: sqlx::Error) -> (StatusCode, String) {
    (StatusCode::INTERNAL_SERVER_ERROR, e.to_string())
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .init();

    let url =
        std::env::var("DATABASE_URL").context("environment variable DATABASE_URL is not set")?;
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&url)
        .await
        .context("connecting to Postgres")?;
    // Migrations are idempotent and guarded by an advisory lock, so running
    // them here and in ingest is safe.
    sqlx::migrate!("../../migrations")
        .run(&pool)
        .await
        .context("running migrations")?;

    let app = Router::new()
        .route("/healthz", get(|| async { "ok" }))
        .route("/api/stats", get(stats))
        .with_state(pool);

    let addr = std::env::var("GATEWAY_ADDR").unwrap_or_else(|_| "0.0.0.0:8080".into());
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    info!("gateway listening on {addr}");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn stats(State(pool): State<PgPool>) -> Result<Json<Stats>, (StatusCode, String)> {
    let row: (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT
            (SELECT count(*) FROM ledger_entries),
            (SELECT count(*) FROM bank_lines),
            (SELECT count(*) FROM bank_lines WHERE status = 'unmatched'),
            (SELECT count(*) FROM match_groups)",
    )
    .fetch_one(&pool)
    .await
    .map_err(internal)?;
    let by_status: Vec<(String, i64)> =
        sqlx::query_as("SELECT status, count(*) FROM bank_lines GROUP BY 1")
            .fetch_all(&pool)
            .await
            .map_err(internal)?;
    let by_layer: Vec<(String, i64)> = sqlx::query_as(
        "SELECT 'layer ' || layer || ' ' || state, count(*) FROM match_groups GROUP BY 1",
    )
    .fetch_all(&pool)
    .await
    .map_err(internal)?;
    let llm: (i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), COALESCE(sum(input_tokens), 0)::bigint,
                COALESCE(sum(output_tokens), 0)::bigint
         FROM llm_calls",
    )
    .fetch_one(&pool)
    .await
    .map_err(internal)?;
    Ok(Json(Stats {
        ledger_entries: row.0,
        bank_lines: row.1,
        bank_lines_unmatched: row.2,
        match_groups: row.3,
        bank_lines_by_status: by_status.into_iter().collect(),
        match_groups_by_layer: by_layer.into_iter().collect(),
        llm: LlmUsage {
            calls: llm.0,
            input_tokens: llm.1,
            output_tokens: llm.2,
        },
    }))
}
