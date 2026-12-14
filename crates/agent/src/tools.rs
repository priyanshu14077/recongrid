//! The investigator's three tools: their JSON schemas, the backend trait, and a
//! Postgres implementation. Tools only read `ledger_entries` and `bank_lines`.

use std::collections::HashMap;
use std::future::Future;
use std::str::FromStr;

use anyhow::{anyhow, Result};
use chrono::{Duration, NaiveDate};
use rust_decimal::Decimal;
use serde::Serialize;
use serde_json::{json, Value};
use sqlx::PgPool;

/// Most rows one tool call returns; keeps tool results (and tokens) small.
pub const MAX_ROWS: i64 = 25;

pub fn definitions() -> Value {
    json!([
        {
            "name": "search_invoices",
            "description": "Search OPEN invoices in the bank line's currency. All filters are optional and combined with AND. name_hint matches customer names after removing spaces and punctuation, so 'ACME PVT' finds 'Acme Pvt. Ltd'. Use a short distinctive fragment (4-10 letters) of the payer name. Amounts are decimal strings. Dates are YYYY-MM-DD and filter on the invoice due date. Returns at most 25 invoices ordered by due date.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "name_hint": {"type": "string", "description": "Fragment of the customer name"},
                    "min_amount": {"type": "string", "description": "Lowest invoice amount, e.g. \"900.00\""},
                    "max_amount": {"type": "string", "description": "Highest invoice amount, e.g. \"950.00\""},
                    "date_from": {"type": "string", "description": "Earliest due date, YYYY-MM-DD"},
                    "date_to": {"type": "string", "description": "Latest due date, YYYY-MM-DD"}
                },
                "additionalProperties": false
            }
        },
        {
            "name": "get_customer_open_items",
            "description": "List every OPEN invoice of one customer (by customer_id from a previous result), in the bank line's currency, ordered by due date. Use it to look for invoices that add up to a bulk payment, or for the invoice a partial payment belongs to.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "customer_id": {"type": "string"}
                },
                "required": ["customer_id"],
                "additionalProperties": false
            }
        },
        {
            "name": "get_bank_line_context",
            "description": "Show other bank lines from the same payer within 45 days of the given line, with their status. Useful to spot instalments of a partial payment or a payer who regularly sends unrelated transfers.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "bank_ref": {"type": "string"}
                },
                "required": ["bank_ref"],
                "additionalProperties": false
            }
        }
    ])
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InvoiceQuery {
    pub name_hint: Option<String>,
    pub min_amount: Option<Decimal>,
    pub max_amount: Option<Decimal>,
    pub date_from: Option<NaiveDate>,
    pub date_to: Option<NaiveDate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct InvoiceView {
    pub doc_id: String,
    pub customer_id: String,
    pub customer_name: String,
    pub amount: Decimal,
    pub currency: String,
    pub posting_date: NaiveDate,
    pub due_date: NaiveDate,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct BankLineView {
    pub bank_ref: String,
    pub value_date: NaiveDate,
    pub narration: String,
    pub amount: Decimal,
    pub currency: String,
    pub status: String,
}

/// Data access for the tools. `currency` is the line's currency, fixed by the
/// caller, so the model can't widen a search into other currencies.
pub trait ToolBackend: Sync {
    fn search_invoices(
        &self,
        currency: &str,
        q: &InvoiceQuery,
    ) -> impl Future<Output = Result<Vec<InvoiceView>>> + Send;
    fn customer_open_items(
        &self,
        currency: &str,
        customer_id: &str,
    ) -> impl Future<Output = Result<Vec<InvoiceView>>> + Send;
    fn bank_line_context(
        &self,
        bank_ref: &str,
    ) -> impl Future<Output = Result<Vec<BankLineView>>> + Send;
}

/// Uppercase letters and digits only: how names are compared in SQL.
pub fn squash(s: &str) -> String {
    s.chars()
        .filter(char::is_ascii_alphanumeric)
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

fn opt_str<'a>(input: &'a Value, key: &str) -> Option<&'a str> {
    input
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn opt_decimal(input: &Value, key: &str) -> Result<Option<Decimal>> {
    let raw = match input.get(key) {
        None | Some(Value::Null) => return Ok(None),
        Some(Value::String(s)) if s.trim().is_empty() => return Ok(None),
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => n.to_string(),
        Some(other) => return Err(anyhow!("{key} must be a decimal string, got {other}")),
    };
    Decimal::from_str(&raw)
        .map(Some)
        .map_err(|_| anyhow!("{key} must be a decimal string, got {raw:?}"))
}

fn opt_date(input: &Value, key: &str) -> Result<Option<NaiveDate>> {
    opt_str(input, key)
        .map(|s| {
            NaiveDate::parse_from_str(s, "%Y-%m-%d")
                .map_err(|_| anyhow!("{key} must be YYYY-MM-DD, got {s:?}"))
        })
        .transpose()
}

pub fn parse_invoice_query(input: &Value) -> Result<InvoiceQuery> {
    let q = InvoiceQuery {
        name_hint: opt_str(input, "name_hint")
            .map(squash)
            .filter(|s| !s.is_empty()),
        min_amount: opt_decimal(input, "min_amount")?,
        max_amount: opt_decimal(input, "max_amount")?,
        date_from: opt_date(input, "date_from")?,
        date_to: opt_date(input, "date_to")?,
    };
    if q == InvoiceQuery::default() {
        return Err(anyhow!(
            "give at least one filter (name_hint, an amount range or a date range)"
        ));
    }
    Ok(q)
}

/// Result of running one tool call: the JSON sent back to the model, plus the
/// invoices it revealed (the only ids a proposal may cite).
#[derive(Debug, Clone, PartialEq)]
pub struct ToolOutput {
    pub content: Value,
    pub invoices: Vec<InvoiceView>,
}

pub async fn run_tool<B: ToolBackend>(
    backend: &B,
    currency: &str,
    name: &str,
    input: &Value,
    result_id: &str,
) -> Result<ToolOutput> {
    match name {
        "search_invoices" => {
            let q = parse_invoice_query(input)?;
            let rows = backend.search_invoices(currency, &q).await?;
            Ok(invoice_output(result_id, rows))
        }
        "get_customer_open_items" => {
            let id =
                opt_str(input, "customer_id").ok_or_else(|| anyhow!("customer_id is required"))?;
            let rows = backend.customer_open_items(currency, id).await?;
            Ok(invoice_output(result_id, rows))
        }
        "get_bank_line_context" => {
            let r = opt_str(input, "bank_ref").ok_or_else(|| anyhow!("bank_ref is required"))?;
            let rows = backend.bank_line_context(r).await?;
            Ok(ToolOutput {
                content: json!({"result_id": result_id, "count": rows.len(), "bank_lines": rows}),
                invoices: Vec::new(),
            })
        }
        other => Err(anyhow!("unknown tool {other:?}")),
    }
}

fn invoice_output(result_id: &str, rows: Vec<InvoiceView>) -> ToolOutput {
    ToolOutput {
        content: json!({
            "result_id": result_id,
            "count": rows.len(),
            "truncated": rows.len() as i64 >= MAX_ROWS,
            "invoices": rows,
        }),
        invoices: rows,
    }
}

/// Invoices seen so far in one investigation: doc_id -> amount.
pub fn remember(seen: &mut HashMap<String, Decimal>, out: &ToolOutput) {
    for inv in &out.invoices {
        seen.insert(inv.doc_id.clone(), inv.amount);
    }
}

// ------------------------------------------------------------------ Postgres

pub struct PgTools {
    pool: PgPool,
}

impl PgTools {
    pub fn new(pool: PgPool) -> Self {
        Self { pool }
    }
}

type InvoiceRow = (
    String,
    String,
    String,
    Decimal,
    String,
    NaiveDate,
    NaiveDate,
);

fn invoice_views(rows: Vec<InvoiceRow>) -> Vec<InvoiceView> {
    rows.into_iter()
        .map(
            |(doc_id, customer_id, customer_name, amount, currency, posting_date, due_date)| {
                InvoiceView {
                    doc_id,
                    customer_id,
                    customer_name,
                    amount,
                    currency,
                    posting_date,
                    due_date,
                }
            },
        )
        .collect()
}

impl ToolBackend for PgTools {
    async fn search_invoices(&self, currency: &str, q: &InvoiceQuery) -> Result<Vec<InvoiceView>> {
        let rows: Vec<InvoiceRow> = sqlx::query_as(
            "SELECT doc_id, customer_id, customer_name, amount, currency, posting_date, due_date
             FROM ledger_entries
             WHERE status = 'open' AND currency = $1
               AND ($2::text IS NULL
                    OR regexp_replace(upper(customer_name), '[^A-Z0-9]', '', 'g') LIKE '%' || $2 || '%')
               AND ($3::numeric IS NULL OR amount >= $3)
               AND ($4::numeric IS NULL OR amount <= $4)
               AND ($5::date IS NULL OR due_date >= $5)
               AND ($6::date IS NULL OR due_date <= $6)
             ORDER BY due_date, doc_id
             LIMIT $7",
        )
        .bind(currency)
        .bind(&q.name_hint)
        .bind(q.min_amount)
        .bind(q.max_amount)
        .bind(q.date_from)
        .bind(q.date_to)
        .bind(MAX_ROWS)
        .fetch_all(&self.pool)
        .await?;
        Ok(invoice_views(rows))
    }

    async fn customer_open_items(
        &self,
        currency: &str,
        customer_id: &str,
    ) -> Result<Vec<InvoiceView>> {
        let rows: Vec<InvoiceRow> = sqlx::query_as(
            "SELECT doc_id, customer_id, customer_name, amount, currency, posting_date, due_date
             FROM ledger_entries
             WHERE status = 'open' AND currency = $1 AND customer_id = $2
             ORDER BY due_date, doc_id
             LIMIT $3",
        )
        .bind(currency)
        .bind(customer_id)
        .bind(MAX_ROWS)
        .fetch_all(&self.pool)
        .await?;
        Ok(invoice_views(rows))
    }

    async fn bank_line_context(&self, bank_ref: &str) -> Result<Vec<BankLineView>> {
        let line: Option<(NaiveDate, String)> =
            sqlx::query_as("SELECT value_date, narration FROM bank_lines WHERE bank_ref = $1")
                .bind(bank_ref)
                .fetch_optional(&self.pool)
                .await?;
        let Some((value_date, narration)) = line else {
            return Err(anyhow!("no bank line {bank_ref}"));
        };
        let payer = matcher::names::canonical(&matcher::names::parse_narration(&narration).payer);
        let window = Duration::days(45);
        let rows: Vec<(String, NaiveDate, String, Decimal, String, String)> = sqlx::query_as(
            "SELECT bank_ref, value_date, narration, amount, currency, status
             FROM bank_lines
             WHERE bank_ref <> $1 AND value_date BETWEEN $2 AND $3
             ORDER BY value_date, bank_ref",
        )
        .bind(bank_ref)
        .bind(value_date - window)
        .bind(value_date + window)
        .fetch_all(&self.pool)
        .await?;
        Ok(rows
            .into_iter()
            .filter(|(_, _, n, ..)| {
                let other = matcher::names::canonical(&matcher::names::parse_narration(n).payer);
                same_payer(&payer, &other)
            })
            .take(MAX_ROWS as usize)
            .map(
                |(bank_ref, value_date, narration, amount, currency, status)| BankLineView {
                    bank_ref,
                    value_date,
                    narration,
                    amount,
                    currency,
                    status,
                },
            )
            .collect())
    }
}

/// Two truncated payer names belong to the same payer when one is a prefix of
/// the other and the shared part is long enough to mean something.
pub fn same_payer(a: &str, b: &str) -> bool {
    let shared = a.len().min(b.len());
    shared >= 4 && (a.starts_with(b) || b.starts_with(a))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_payer_needs_a_meaningful_shared_prefix() {
        assert!(same_payer("WALMARCORP", "WALMAR"));
        assert!(same_payer("ACMEPVT", "ACMEPVTLTD"));
        assert!(!same_payer("ACME", "ACRO"));
        assert!(!same_payer("ABC", "ABCDEF"));
        assert!(!same_payer("", "ANY"));
    }

    #[test]
    fn squash_matches_the_sql_normalisation() {
        assert_eq!(squash("Acme Pvt. Ltd"), "ACMEPVTLTD");
        assert_eq!(squash("wal-mar corp"), "WALMARCORP");
    }

    #[test]
    fn parses_filters_from_strings_and_numbers() {
        let q = parse_invoice_query(&json!({
            "name_hint": "wal-mar", "min_amount": "900.00", "max_amount": 950,
            "date_from": "2019-03-01"
        }))
        .unwrap();
        assert_eq!(q.name_hint.as_deref(), Some("WALMAR"));
        assert_eq!(q.min_amount, Some("900.00".parse().unwrap()));
        assert_eq!(q.max_amount, Some(Decimal::from(950)));
        assert_eq!(q.date_from, NaiveDate::from_ymd_opt(2019, 3, 1));
    }

    #[test]
    fn rejects_empty_or_malformed_filters() {
        assert!(parse_invoice_query(&json!({})).is_err());
        assert!(parse_invoice_query(&json!({"name_hint": " . "})).is_err());
        assert!(parse_invoice_query(&json!({"min_amount": "lots"})).is_err());
        assert!(parse_invoice_query(&json!({"date_to": "03/01/2019"})).is_err());
    }

    #[test]
    fn tool_definitions_are_well_formed() {
        let defs = definitions();
        let names: Vec<&str> = defs
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "search_invoices",
                "get_customer_open_items",
                "get_bank_line_context"
            ]
        );
        for t in defs.as_array().unwrap() {
            assert_eq!(t["input_schema"]["type"], "object");
        }
    }
}
