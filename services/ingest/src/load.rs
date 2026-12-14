//! Pure CSV -> domain parsing. No IO beyond the `Read` handed in.

use std::collections::HashSet;
use std::io::Read;

use anyhow::{bail, Context, Result};
use chrono::NaiveDate;
use recon_core::{BankLine, LedgerEntry, Money};
use serde::Deserialize;

/// Columns of data/ledger.csv as written by tools/gen_bank.py.
#[derive(Debug, Deserialize)]
struct LedgerRow {
    doc_id: String,
    customer_id: String,
    customer_name: String,
    amount: String,
    currency: String,
    posting_date: String,
    due_date: String,
}

/// Columns of data/bank.csv as written by tools/gen_bank.py.
#[derive(Debug, Deserialize)]
struct BankRow {
    bank_ref: String,
    value_date: String,
    narration: String,
    amount: String,
    currency: String,
}

fn date(s: &str, field: &str) -> Result<NaiveDate> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .with_context(|| format!("{field}: {s:?} is not a YYYY-MM-DD date"))
}

fn non_empty(s: String, field: &str) -> Result<String> {
    let t = s.trim();
    if t.is_empty() {
        bail!("{field} is empty");
    }
    Ok(t.to_owned())
}

/// Parse data/ledger.csv. Fails on the first bad row, naming its CSV line.
pub fn parse_ledger<R: Read>(rdr: R) -> Result<Vec<LedgerEntry>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut csv = csv::Reader::from_reader(rdr);
    for (i, row) in csv.deserialize::<LedgerRow>().enumerate() {
        let line = i + 2; // 1-based, plus header
        let entry = (|| -> Result<LedgerEntry> {
            let r = row?;
            Ok(LedgerEntry {
                doc_id: non_empty(r.doc_id, "doc_id")?,
                customer_id: non_empty(r.customer_id, "customer_id")?,
                customer_name: non_empty(r.customer_name, "customer_name")?,
                money: Money::parse(&r.amount, &r.currency)?,
                posting_date: date(&r.posting_date, "posting_date")?,
                due_date: date(&r.due_date, "due_date")?,
            })
        })()
        .with_context(|| format!("ledger.csv line {line}"))?;
        if !seen.insert(entry.doc_id.clone()) {
            bail!(
                "ledger.csv line {line}: duplicate doc_id {:?}",
                entry.doc_id
            );
        }
        out.push(entry);
    }
    Ok(out)
}

/// Parse data/bank.csv. Fails on the first bad row, naming its CSV line.
pub fn parse_bank<R: Read>(rdr: R) -> Result<Vec<BankLine>> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut csv = csv::Reader::from_reader(rdr);
    for (i, row) in csv.deserialize::<BankRow>().enumerate() {
        let line = i + 2;
        let bank_line = (|| -> Result<BankLine> {
            let r = row?;
            Ok(BankLine {
                bank_ref: non_empty(r.bank_ref, "bank_ref")?,
                value_date: date(&r.value_date, "value_date")?,
                narration: r.narration.trim().to_owned(),
                money: Money::parse(&r.amount, &r.currency)?,
            })
        })()
        .with_context(|| format!("bank.csv line {line}"))?;
        if !seen.insert(bank_line.bank_ref.clone()) {
            bail!(
                "bank.csv line {line}: duplicate bank_ref {:?}",
                bank_line.bank_ref
            );
        }
        out.push(bank_line);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEDGER: &str = "doc_id,customer_id,customer_name,amount,currency,posting_date,due_date
D1,C1,Acme Pvt Ltd,1000.00,USD,2020-01-02,2020-02-01
D2,C2,Globex Corp,50.5,CAD,2020-01-03,2020-02-02
";

    #[test]
    fn parses_ledger_rows() {
        let rows = parse_ledger(LEDGER.as_bytes()).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[1].money.amount.to_string(), "50.50");
        assert_eq!(rows[1].money.currency.as_str(), "CAD");
    }

    #[test]
    fn rejects_duplicate_doc_id() {
        let csv = format!("{LEDGER}D1,C9,Dup,1.00,USD,2020-01-01,2020-01-01\n");
        let err = parse_ledger(csv.as_bytes()).unwrap_err().to_string();
        assert!(err.contains("line 4") && err.contains("duplicate"), "{err}");
    }

    #[test]
    fn rejects_sub_cent_amount_with_line_number() {
        let csv = "doc_id,customer_id,customer_name,amount,currency,posting_date,due_date
D1,C1,Acme,10.001,USD,2020-01-02,2020-02-01
";
        let err = format!("{:#}", parse_ledger(csv.as_bytes()).unwrap_err());
        assert!(
            err.contains("line 2") && err.contains("decimal places"),
            "{err}"
        );
    }

    #[test]
    fn parses_bank_rows_and_rejects_bad_date() {
        let ok = "bank_ref,value_date,narration,amount,currency
B1,2020-02-03,NEFT/ACME PVT LT,995.00,USD
";
        let rows = parse_bank(ok.as_bytes()).unwrap();
        assert_eq!(rows[0].narration, "NEFT/ACME PVT LT");

        let bad = "bank_ref,value_date,narration,amount,currency
B1,03/02/2020,X,1.00,USD
";
        assert!(parse_bank(bad.as_bytes()).is_err());
    }
}
