//! gateway: HTTP API. For now: /healthz and /api/stats (row counts).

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
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Json(Stats {
        ledger_entries: row.0,
        bank_lines: row.1,
        bank_lines_unmatched: row.2,
        match_groups: row.3,
    }))
}
