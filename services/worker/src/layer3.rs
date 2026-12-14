//! Layer 3 job: let the Claude investigator look at one `needs_agent` line and
//! store what it proposes as a `suggested` group (never auto; CLAUDE.md rule 4).
//!
//! Safe to run twice (rule 7):
//! - lines not in `needs_agent`, or with a Layer 3 group already, are skipped
//!   before any API call is made;
//! - the LLM runs outside any transaction; the write re-locks the line and
//!   re-checks its status, and `match_groups.job_id` is UNIQUE.

use std::collections::HashMap;

use agent::investigate::{CallLog, ToolCall};
use agent::proposal::Validated;
use agent::{investigate, AnthropicClient, CallRecord, Investigation, LineFacts, PgTools, Verdict};
use anyhow::{Context, Result};
use chrono::NaiveDate;
use recon_core::jobs::Job;
use rust_decimal::Decimal;
use serde_json::{json, Value};
use sqlx::PgPool;

use crate::process::{audit, Outcome};

pub const RULE: &str = "l3_agent";

pub struct Agent {
    pub llm: AnthropicClient,
    pub tools: PgTools,
    pub log: PgCallLog,
    pub cfg: agent::Config,
}

impl Agent {
    /// `None` when no API key is configured (Layer 3 off).
    pub fn from_env(pool: &PgPool) -> Result<Option<Self>> {
        Ok(AnthropicClient::from_env()?.map(|llm| Agent {
            llm,
            tools: PgTools::new(pool.clone()),
            log: PgCallLog(pool.clone()),
            cfg: agent::Config::default(),
        }))
    }
}

pub struct PgCallLog(pub PgPool);

impl CallLog for PgCallLog {
    async fn record(&self, bank_ref: &str, call: &CallRecord) -> Result<i64> {
        let id = sqlx::query_scalar(
            "INSERT INTO llm_calls (model, input_tokens, output_tokens, latency_ms, bank_ref, stop_reason)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id",
        )
        .bind(&call.model)
        .bind(i32::try_from(call.input_tokens).unwrap_or(i32::MAX))
        .bind(i32::try_from(call.output_tokens).unwrap_or(i32::MAX))
        .bind(i32::try_from(call.latency_ms).unwrap_or(i32::MAX))
        .bind(bank_ref)
        .bind(&call.stop_reason)
        .fetch_one(&self.0)
        .await
        .context("logging llm call")?;
        Ok(id)
    }
}

pub async fn handle(pool: &PgPool, agent: &Agent, job: &Job) -> Result<Outcome> {
    let row: Option<(String, NaiveDate, String, Decimal, String, String)> = sqlx::query_as(
        "SELECT bank_ref, value_date, narration, amount, currency, status
         FROM bank_lines WHERE id = $1",
    )
    .bind(job.bank_line_id)
    .fetch_optional(pool)
    .await?;
    let Some((bank_ref, value_date, narration, amount, currency, status)) = row else {
        return Ok(Outcome::Done(format!(
            "bank line {} no longer exists",
            job.bank_ref
        )));
    };
    if status != "needs_agent" {
        return Ok(Outcome::Done(format!(
            "{bank_ref} is {status}; agent not needed"
        )));
    }
    let (done,): (bool,) =
        sqlx::query_as("SELECT EXISTS (SELECT 1 FROM match_groups WHERE job_id = $1)")
            .bind(&job.job_id)
            .fetch_one(pool)
            .await?;
    if done {
        return Ok(Outcome::Done(format!("{bank_ref}: agent already answered")));
    }

    // What Layers 1-2 concluded, as context for the model.
    let prior: Value = sqlx::query_scalar(
        "SELECT payload FROM audit_log
         WHERE entity = 'bank_line' AND entity_id = $1 AND action = 'needs_agent'
         ORDER BY id DESC LIMIT 1",
    )
    .bind(&bank_ref)
    .fetch_optional(pool)
    .await?
    .map(|p: Value| json!({"reason": p["reason"], "rule": p["rule"], "options": p["options"]}))
    .unwrap_or(Value::Null);

    let line = LineFacts {
        bank_ref,
        value_date,
        narration,
        amount,
        currency,
        prior,
    };
    let inv = investigate(&agent.llm, &agent.tools, &agent.log, &line, &agent.cfg).await?;
    store(pool, job, &line, &inv).await
}

fn tool_calls_json(calls: &[ToolCall]) -> Value {
    Value::Array(
        calls
            .iter()
            .map(|t| {
                json!({"result_id": t.result_id, "tool": t.name, "input": t.input,
                       "rows": t.rows, "error": t.error})
            })
            .collect(),
    )
}

fn usage_json(inv: &Investigation) -> Value {
    json!({
        "model": inv.calls.last().map(|c| c.model.clone()),
        "api_calls": inv.calls.len(),
        "input_tokens": inv.input_tokens(),
        "output_tokens": inv.output_tokens(),
        "latency_ms": inv.calls.iter().map(|c| u64::from(c.latency_ms)).sum::<u64>(),
    })
}

async fn store(pool: &PgPool, job: &Job, line: &LineFacts, inv: &Investigation) -> Result<Outcome> {
    let mut tx = pool.begin().await?;
    let status: Option<String> =
        sqlx::query_scalar("SELECT status FROM bank_lines WHERE bank_ref = $1 FOR UPDATE")
            .bind(&line.bank_ref)
            .fetch_optional(&mut *tx)
            .await?;
    if status.as_deref() != Some("needs_agent") {
        tx.rollback().await?;
        return Ok(Outcome::Done(format!(
            "{}: resolved elsewhere while the agent ran; answer discarded",
            line.bank_ref
        )));
    }

    let p = match &inv.verdict {
        Verdict::Proposal(p) => p,
        Verdict::Failed(why) => {
            audit(
                &mut tx,
                &line.bank_ref,
                "agent_failed",
                json!({"job_id": job.job_id, "reason": why, "usage": usage_json(inv),
                       "tool_calls": tool_calls_json(&inv.tool_calls), "final_text": inv.final_text}),
            )
            .await?;
            tx.commit().await?;
            return Ok(Outcome::Done(format!(
                "{}: agent gave no usable answer ({why})",
                line.bank_ref
            )));
        }
    };

    // Re-read invoice amounts inside the transaction and re-check the balance
    // against the DB, not the model (rule 5). Proposed invoices must still be open.
    let rows: Vec<(String, Decimal, String)> =
        sqlx::query_as("SELECT doc_id, amount, status FROM ledger_entries WHERE doc_id = ANY($1)")
            .bind(&p.doc_ids)
            .fetch_all(&mut *tx)
            .await?;
    let amounts: HashMap<String, Decimal> = rows.iter().map(|(d, a, _)| (d.clone(), *a)).collect();
    let closed: Vec<&String> = rows
        .iter()
        .filter(|r| r.2 != "open")
        .map(|r| &r.0)
        .collect();
    if amounts.len() != p.doc_ids.len() || !closed.is_empty() {
        audit(
            &mut tx,
            &line.bank_ref,
            "agent_conflict",
            json!({"job_id": job.job_id, "doc_ids": p.doc_ids, "no_longer_open": closed,
                   "usage": usage_json(inv)}),
        )
        .await?;
        tx.commit().await?;
        return Ok(Outcome::Done(format!(
            "{}: proposed invoices are no longer open; left for a human",
            line.bank_ref
        )));
    }
    let ledger_total: Decimal = p.doc_ids.iter().map(|d| amounts[d]).sum();
    if !p.doc_ids.is_empty() {
        anyhow::ensure!(
            ledger_total - line.amount == p.difference,
            "{}: agent proposal no longer balances (ledger {ledger_total}, bank {}, difference {})",
            line.bank_ref,
            line.amount,
            p.difference
        );
    }

    let group_id = insert_group(&mut tx, job, line, p).await?;
    let Some(group_id) = group_id else {
        tx.rollback().await?;
        return Ok(Outcome::Done(format!(
            "{}: group already written for {}",
            line.bank_ref, job.job_id
        )));
    };

    let mut sides = vec!["bank".to_owned()];
    let mut refs = vec![line.bank_ref.clone()];
    let mut link_amounts = vec![line.amount];
    for d in &p.doc_ids {
        sides.push("ledger".into());
        refs.push(d.clone());
        link_amounts.push(amounts[d]);
    }
    sqlx::query(
        "INSERT INTO match_links (group_id, side, ref_id, amount, currency)
         SELECT $1, s, r, a, $5 FROM UNNEST($2::text[], $3::text[], $4::numeric[]) AS t(s, r, a)
         ON CONFLICT DO NOTHING",
    )
    .bind(group_id)
    .bind(&sides)
    .bind(&refs)
    .bind(&link_amounts)
    .bind(&line.currency)
    .execute(&mut *tx)
    .await?;

    sqlx::query("UPDATE llm_calls SET group_id = $1 WHERE id = ANY($2)")
        .bind(group_id)
        .bind(&inv.call_ids)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE bank_lines SET status = 'suggested', updated_at = now() WHERE bank_ref = $1",
    )
    .bind(&line.bank_ref)
    .execute(&mut *tx)
    .await?;

    audit(
        &mut tx,
        &line.bank_ref,
        "agent_suggested",
        json!({
            "job_id": job.job_id,
            "group_id": group_id.to_string(),
            "layer": 3,
            "rule": RULE,
            "case_type": p.case_type.storage_name(),
            "classification": p.classification,
            "confidence": p.confidence.to_string(),
            "doc_ids": p.doc_ids,
            "difference": p.difference.to_string(),
            "difference_reason": p.difference_reason.map(|r| r.as_str()),
            "reasoning": p.reasoning,
            "evidence": p.evidence,
            "alternatives": p.alternatives.iter()
                .map(|a| json!({"doc_ids": a.doc_ids, "confidence": a.confidence.to_string()}))
                .collect::<Vec<_>>(),
            "dropped_alternatives": p.dropped_alternatives,
            "usage": usage_json(inv),
            "tool_calls": tool_calls_json(&inv.tool_calls),
        }),
    )
    .await?;
    tx.commit().await?;

    Ok(Outcome::Done(format!(
        "{} -> {} {:?} (layer 3, confidence {}, {} calls, {}+{} tokens)",
        line.bank_ref,
        p.case_type.storage_name(),
        p.doc_ids,
        p.confidence,
        inv.calls.len(),
        inv.input_tokens(),
        inv.output_tokens()
    )))
}

async fn insert_group(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    job: &Job,
    line: &LineFacts,
    p: &Validated,
) -> Result<Option<sqlx::types::Uuid>> {
    let reasoning = match &p.classification {
        Some(c) => format!("[{c}] {}", p.reasoning),
        None => p.reasoning.clone(),
    };
    Ok(sqlx::query_scalar(
        "INSERT INTO match_groups
             (layer, rule, case_type, confidence, state, currency, difference, difference_reason, reasoning, job_id)
         VALUES (3, $1, $2, $3, 'suggested', $4, $5, $6, $7, $8)
         ON CONFLICT (job_id) DO NOTHING
         RETURNING id",
    )
    .bind(RULE)
    .bind(p.case_type.storage_name())
    .bind(p.confidence)
    .bind(&line.currency)
    .bind(p.difference)
    .bind(p.difference_reason.map(|r| r.as_str()))
    .bind(reasoning)
    .bind(&job.job_id)
    .fetch_optional(&mut **tx)
    .await?)
}
