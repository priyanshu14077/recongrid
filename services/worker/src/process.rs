//! One job: load the bank line and nearby open invoices, decide, write.

use std::collections::HashMap;

use anyhow::{Context, Result};
use chrono::NaiveDate;
use matcher::{candidate_due_range, reconcile, Decision, Proposal};
use recon_core::jobs::Job;
use recon_core::{BankLine, LedgerEntry, Money};
use rust_decimal::Decimal;
use serde_json::json;
use sqlx::{PgPool, Postgres, Transaction};

pub enum Outcome {
    Done(String),
    /// Done here, and the line now needs Layer 3: queue an agent job.
    Escalate(String),
    Retry(String),
}

type LedgerRow = (
    String,
    String,
    String,
    Decimal,
    String,
    NaiveDate,
    NaiveDate,
);

pub async fn handle(pool: &PgPool, cfg: &matcher::Config, job: &Job) -> Result<Outcome> {
    let mut tx = pool.begin().await?;

    // Lock the line: concurrent deliveries of the same job serialise here.
    let row: Option<(String, NaiveDate, String, Decimal, String, String)> = sqlx::query_as(
        "SELECT bank_ref, value_date, narration, amount, currency, status
         FROM bank_lines WHERE id = $1 FOR UPDATE",
    )
    .bind(job.bank_line_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((bank_ref, value_date, narration, amount, currency, status)) = row else {
        return Ok(Outcome::Done(format!(
            "bank line {} no longer exists",
            job.bank_ref
        )));
    };
    if status != "unmatched" {
        return Ok(Outcome::Done(format!(
            "{bank_ref} already {status}; nothing to do"
        )));
    }
    let line = BankLine {
        bank_ref,
        value_date,
        narration,
        money: Money {
            amount,
            currency: currency.parse()?,
        },
    };

    let (due_from, due_to) = candidate_due_range(line.value_date, cfg);
    let rows: Vec<LedgerRow> = sqlx::query_as(
        "SELECT doc_id, customer_id, customer_name, amount, currency, posting_date, due_date
         FROM ledger_entries
         WHERE status = 'open' AND currency = $1 AND due_date BETWEEN $2 AND $3
         ORDER BY doc_id",
    )
    .bind(line.money.currency.as_str())
    .bind(due_from)
    .bind(due_to)
    .fetch_all(&mut *tx)
    .await?;
    let open: Vec<LedgerEntry> = rows
        .into_iter()
        .map(
            |(doc_id, customer_id, customer_name, amount, ccy, posting_date, due_date)| {
                Ok(LedgerEntry {
                    doc_id,
                    customer_id,
                    customer_name,
                    money: Money {
                        amount,
                        currency: ccy.parse()?,
                    },
                    posting_date,
                    due_date,
                })
            },
        )
        .collect::<Result<_>>()?;

    let decision = reconcile(&line, &open, cfg);
    let inputs = json!({
        "bank_ref": line.bank_ref,
        "value_date": line.value_date,
        "narration": line.narration,
        "amount": line.money.amount.to_string(),
        "currency": line.money.currency.as_str(),
        "candidates_considered": open.len(),
    });

    let outcome = match decision {
        Decision::Match(p) => {
            let amounts: HashMap<&str, Decimal> = open
                .iter()
                .map(|e| (e.doc_id.as_str(), e.money.amount))
                .collect();
            write_group(&mut tx, job, &line, &p, &amounts, inputs).await?
        }
        Decision::Ambiguous { rule, options } => {
            needs_agent(
                &mut tx,
                &line,
                json!({
                    "job_id": job.job_id, "reason": "ambiguous", "rule": rule,
                    "options": options, "inputs": inputs,
                }),
            )
            .await?;
            Outcome::Escalate(format!(
                "{} ambiguous ({rule}, {} options) -> needs_agent",
                line.bank_ref,
                options.len()
            ))
        }
        Decision::NoMatch => {
            needs_agent(
                &mut tx,
                &line,
                json!({
                    "job_id": job.job_id, "reason": "no_match", "inputs": inputs,
                }),
            )
            .await?;
            Outcome::Escalate(format!(
                "{} no layer 1/2 match -> needs_agent",
                line.bank_ref
            ))
        }
    };

    match outcome {
        Outcome::Done(_) | Outcome::Escalate(_) => tx.commit().await?,
        Outcome::Retry(_) => tx.rollback().await?,
    }
    Ok(outcome)
}

async fn needs_agent(
    tx: &mut Transaction<'_, Postgres>,
    line: &BankLine,
    payload: serde_json::Value,
) -> Result<()> {
    sqlx::query(
        "UPDATE bank_lines SET status = 'needs_agent', updated_at = now() WHERE bank_ref = $1",
    )
    .bind(&line.bank_ref)
    .execute(&mut **tx)
    .await?;
    audit(tx, &line.bank_ref, "needs_agent", payload).await
}

async fn write_group(
    tx: &mut Transaction<'_, Postgres>,
    job: &Job,
    line: &BankLine,
    p: &Proposal,
    amounts: &HashMap<&str, Decimal>,
    inputs: serde_json::Value,
) -> Result<Outcome> {
    // Rule 5: re-check the balance here, independent of the matcher.
    let ledger_total: Decimal = p
        .doc_ids
        .iter()
        .map(|d| {
            amounts
                .get(d.as_str())
                .copied()
                .context("proposal names an unknown invoice")
        })
        .sum::<Result<Decimal>>()?;
    anyhow::ensure!(
        ledger_total - line.money.amount == p.difference
            && (p.difference.is_zero() || p.difference_reason.is_some()),
        "unbalanced proposal for {}: ledger {} bank {} difference {}",
        line.bank_ref,
        ledger_total,
        line.money.amount,
        p.difference
    );

    let auto = p.layer == 1;
    if auto {
        let claimed = sqlx::query(
            "UPDATE ledger_entries SET status = 'matched', updated_at = now()
             WHERE doc_id = ANY($1) AND status = 'open'",
        )
        .bind(&p.doc_ids)
        .execute(&mut **tx)
        .await?
        .rows_affected();
        if claimed != p.doc_ids.len() as u64 {
            return Ok(Outcome::Retry(format!(
                "{}: invoice(s) {:?} were claimed by another line",
                line.bank_ref, p.doc_ids
            )));
        }
    }

    let group_id: Option<sqlx::types::Uuid> = sqlx::query_scalar(
        "INSERT INTO match_groups
             (layer, rule, case_type, confidence, state, currency, difference, difference_reason, reasoning, job_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (job_id) DO NOTHING
         RETURNING id",
    )
    .bind(i16::from(p.layer))
    .bind(p.rule)
    .bind(p.case_type)
    .bind(Decimal::new(i64::from(p.confidence_milli), 3))
    .bind(if auto { "auto" } else { "suggested" })
    .bind(line.money.currency.as_str())
    .bind(p.difference)
    .bind(p.difference_reason.map(|r| r.as_str()))
    .bind(&p.reasoning)
    .bind(&job.job_id)
    .fetch_optional(&mut **tx)
    .await?;
    let Some(group_id) = group_id else {
        return Ok(Outcome::Done(format!(
            "{}: group already written for {}",
            line.bank_ref, job.job_id
        )));
    };

    let mut sides = vec!["bank"];
    let mut refs = vec![line.bank_ref.clone()];
    let mut link_amounts = vec![line.money.amount];
    for d in &p.doc_ids {
        sides.push("ledger");
        refs.push(d.clone());
        link_amounts.push(amounts[d.as_str()]);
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
    .bind(line.money.currency.as_str())
    .execute(&mut **tx)
    .await?;

    let new_status = if auto { "matched" } else { "suggested" };
    sqlx::query("UPDATE bank_lines SET status = $1, updated_at = now() WHERE bank_ref = $2")
        .bind(new_status)
        .bind(&line.bank_ref)
        .execute(&mut **tx)
        .await?;

    audit(
        tx,
        &line.bank_ref,
        if auto {
            "match_auto"
        } else {
            "match_suggested"
        },
        json!({
            "job_id": job.job_id,
            "group_id": group_id.to_string(),
            "layer": p.layer,
            "rule": p.rule,
            "case_type": p.case_type,
            "confidence": Decimal::new(i64::from(p.confidence_milli), 3).to_string(),
            "doc_ids": p.doc_ids,
            "difference": p.difference.to_string(),
            "difference_reason": p.difference_reason.map(|r| r.as_str()),
            "reasoning": p.reasoning,
            "inputs": inputs,
        }),
    )
    .await?;

    Ok(Outcome::Done(format!(
        "{} -> {:?} via {} (layer {}, {})",
        line.bank_ref, p.doc_ids, p.rule, p.layer, new_status
    )))
}

pub(crate) async fn audit(
    tx: &mut Transaction<'_, Postgres>,
    bank_ref: &str,
    action: &str,
    payload: serde_json::Value,
) -> Result<()> {
    sqlx::query(
        "INSERT INTO audit_log (entity, entity_id, action, payload) VALUES ('bank_line', $1, $2, $3)",
    )
    .bind(bank_ref)
    .bind(action)
    .bind(payload)
    .execute(&mut **tx)
    .await
    .context("writing audit_log")?;
    Ok(())
}
