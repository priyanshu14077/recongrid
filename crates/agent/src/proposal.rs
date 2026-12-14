//! Parse and check the investigator's JSON answer.
//!
//! The model proposes; this module decides whether the proposal is even
//! admissible (CLAUDE.md rules 4 and 5):
//! - every invoice id must have come back from a tool call (no invented ids);
//! - the group must balance, or the gap must be tagged `bank_fee` (within the
//!   fee cap) or `partial_payment`;
//! - the claimed difference must equal the one computed here from DB amounts.

use std::collections::{BTreeSet, HashMap};
use std::str::FromStr;

use rust_decimal::Decimal;
use serde::Deserialize;
use serde_json::Value;

/// The case types the prompt uses, and the names stored in `match_groups`
/// (which follow the generator's vocabulary so the scorer can compare).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaseType {
    Clean,
    BankFee,
    Bulk,
    PartialPayment,
    NoMatch,
}

impl CaseType {
    fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "clean" | "exact" => Self::Clean,
            "bank_fee" => Self::BankFee,
            "bulk" | "multi_invoice" => Self::Bulk,
            "partial_payment" => Self::PartialPayment,
            "no_match" => Self::NoMatch,
            _ => return None,
        })
    }

    pub fn storage_name(self) -> &'static str {
        match self {
            Self::Clean => "exact",
            Self::BankFee => "bank_fee",
            Self::Bulk => "multi_invoice",
            Self::PartialPayment => "partial_payment",
            Self::NoMatch => "no_match",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DifferenceReason {
    BankFee,
    PartialPayment,
}

impl DifferenceReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BankFee => "bank_fee",
            Self::PartialPayment => "partial_payment",
        }
    }
}

/// The JSON object the prompt asks for. Loose on purpose: numbers may arrive
/// as strings or JSON numbers, and `difference_reason` as `null` or `"null"`.
#[derive(Debug, Clone, Deserialize)]
pub struct RawProposal {
    pub bank_ref: String,
    pub case_type: String,
    #[serde(default)]
    pub ledger_doc_ids: Vec<String>,
    #[serde(default)]
    pub difference: Value,
    #[serde(default)]
    pub difference_reason: Value,
    pub confidence: Value,
    #[serde(default)]
    pub reasoning: String,
    #[serde(default)]
    pub evidence: Vec<Value>,
    #[serde(default)]
    pub alternatives: Vec<RawAlternative>,
    #[serde(default)]
    pub classification: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RawAlternative {
    #[serde(default)]
    pub ledger_doc_ids: Vec<String>,
    pub confidence: Value,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Alternative {
    pub doc_ids: Vec<String>,
    pub confidence: Decimal,
}

/// An admissible proposal, ready to store as a `suggested` Layer 3 group.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Validated {
    pub case_type: CaseType,
    pub doc_ids: Vec<String>,
    /// sum(invoices) - bank amount, computed here (never taken from the model).
    pub difference: Decimal,
    pub difference_reason: Option<DifferenceReason>,
    /// 0..=1 at 3 decimal places (NUMERIC(4,3)).
    pub confidence: Decimal,
    pub reasoning: String,
    pub classification: Option<String>,
    pub evidence: Vec<String>,
    pub alternatives: Vec<Alternative>,
    /// Alternatives dropped because they named invoices no tool returned.
    pub dropped_alternatives: usize,
}

/// What the checker knows independently of the model.
#[derive(Debug, Clone)]
pub struct Facts<'a> {
    pub bank_ref: &'a str,
    pub bank_amount: Decimal,
    /// Every open invoice a tool returned in this investigation: doc_id -> amount.
    pub seen_invoices: &'a HashMap<String, Decimal>,
    pub max_bank_fee: Decimal,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Rejection {
    #[error("no JSON object found in the answer")]
    NoJson,
    #[error("answer is not the expected JSON shape: {0}")]
    BadShape(String),
    #[error("bank_ref {got:?} does not match the line under investigation ({want})")]
    WrongBankRef { got: String, want: String },
    #[error("unknown case_type {0:?}")]
    UnknownCaseType(String),
    #[error("confidence must be a number between 0 and 1, got {0}")]
    BadConfidence(String),
    #[error("{0} must be a decimal amount, got {1}")]
    BadDecimal(&'static str, String),
    #[error("invoice {0} was not returned by any tool call; never invent invoice ids")]
    UnseenInvoice(String),
    #[error("invoice {0} is listed twice")]
    DuplicateInvoice(String),
    #[error("no_match must not list invoices")]
    NoMatchWithInvoices,
    #[error("case_type {0} needs at least {1} invoice(s)")]
    TooFewInvoices(&'static str, usize),
    #[error("claimed difference {claimed} but invoices sum to {ledger} against a bank amount of {bank} (difference {computed})")]
    DifferenceMismatch {
        claimed: Decimal,
        ledger: Decimal,
        bank: Decimal,
        computed: Decimal,
    },
    #[error("the bank paid {0} more than the invoices; only shortfalls can be tagged")]
    Overpayment(Decimal),
    #[error("a difference of {0} must be tagged bank_fee or partial_payment")]
    UntaggedDifference(Decimal),
    #[error("bank_fee difference {got} exceeds the {cap} cap; tag it partial_payment instead")]
    FeeTooLarge { got: Decimal, cap: Decimal },
    #[error("case_type {case} does not fit difference_reason {reason:?}")]
    CaseReasonMismatch { case: &'static str, reason: String },
}

/// Pull the first `{ ... }` object out of the model's text and parse it.
pub fn parse(text: &str) -> Result<RawProposal, Rejection> {
    let start = text.find('{').ok_or(Rejection::NoJson)?;
    let end = text.rfind('}').ok_or(Rejection::NoJson)?;
    if end < start {
        return Err(Rejection::NoJson);
    }
    serde_json::from_str(&text[start..=end]).map_err(|e| Rejection::BadShape(e.to_string()))
}

fn decimal(field: &'static str, v: &Value) -> Result<Option<Decimal>, Rejection> {
    let s = match v {
        Value::Null => return Ok(None),
        Value::String(s) if s.trim().is_empty() || s == "null" => return Ok(None),
        Value::String(s) => s.trim().to_owned(),
        // serde_json prints a number as its shortest round-trip form, so
        // "25.5" stays "25.5"; Decimal parses it exactly from that text.
        Value::Number(n) => n.to_string(),
        other => return Err(Rejection::BadDecimal(field, other.to_string())),
    };
    Decimal::from_str(&s)
        .map(Some)
        .map_err(|_| Rejection::BadDecimal(field, s))
}

fn confidence(v: &Value) -> Result<Decimal, Rejection> {
    let c = decimal("confidence", v)
        .map_err(|_| Rejection::BadConfidence(v.to_string()))?
        .ok_or_else(|| Rejection::BadConfidence(v.to_string()))?;
    if c < Decimal::ZERO || c > Decimal::ONE {
        return Err(Rejection::BadConfidence(c.to_string()));
    }
    Ok(c.round_dp(3))
}

fn reason(v: &Value) -> Option<String> {
    match v {
        Value::String(s) if !s.is_empty() && s != "null" => Some(s.clone()),
        _ => None,
    }
}

pub fn validate(raw: &RawProposal, facts: &Facts<'_>) -> Result<Validated, Rejection> {
    if raw.bank_ref != facts.bank_ref {
        return Err(Rejection::WrongBankRef {
            got: raw.bank_ref.clone(),
            want: facts.bank_ref.to_owned(),
        });
    }
    let case_type = CaseType::parse(&raw.case_type)
        .ok_or_else(|| Rejection::UnknownCaseType(raw.case_type.clone()))?;
    let confidence = confidence(&raw.confidence)?;
    let claimed = decimal("difference", &raw.difference)?.unwrap_or(Decimal::ZERO);
    let claimed_reason = reason(&raw.difference_reason);

    let mut seen = BTreeSet::new();
    for d in &raw.ledger_doc_ids {
        if !seen.insert(d.as_str()) {
            return Err(Rejection::DuplicateInvoice(d.clone()));
        }
        if !facts.seen_invoices.contains_key(d) {
            return Err(Rejection::UnseenInvoice(d.clone()));
        }
    }

    let (difference, difference_reason) = if case_type == CaseType::NoMatch {
        if !raw.ledger_doc_ids.is_empty() {
            return Err(Rejection::NoMatchWithInvoices);
        }
        (Decimal::ZERO, None)
    } else {
        let min = if case_type == CaseType::Bulk { 2 } else { 1 };
        if raw.ledger_doc_ids.len() < min {
            return Err(Rejection::TooFewInvoices(case_type.storage_name(), min));
        }
        let ledger: Decimal = raw
            .ledger_doc_ids
            .iter()
            .map(|d| facts.seen_invoices[d])
            .sum();
        let computed = ledger - facts.bank_amount;
        // The prompt doesn't fix the sign, so accept either sign for the claim.
        if claimed.abs() != computed.abs() {
            return Err(Rejection::DifferenceMismatch {
                claimed,
                ledger,
                bank: facts.bank_amount,
                computed,
            });
        }
        if computed < Decimal::ZERO {
            return Err(Rejection::Overpayment(-computed));
        }
        let tag = if computed.is_zero() {
            None
        } else {
            match claimed_reason.as_deref() {
                Some("bank_fee") => {
                    if computed > facts.max_bank_fee {
                        return Err(Rejection::FeeTooLarge {
                            got: computed,
                            cap: facts.max_bank_fee,
                        });
                    }
                    Some(DifferenceReason::BankFee)
                }
                Some("partial_payment") => Some(DifferenceReason::PartialPayment),
                _ => return Err(Rejection::UntaggedDifference(computed)),
            }
        };
        let fits = matches!(
            (case_type, tag),
            (CaseType::Clean | CaseType::Bulk, None)
                | (
                    CaseType::BankFee | CaseType::Bulk,
                    Some(DifferenceReason::BankFee)
                )
                | (
                    CaseType::PartialPayment,
                    Some(DifferenceReason::PartialPayment)
                )
        );
        if !fits {
            return Err(Rejection::CaseReasonMismatch {
                case: case_type.storage_name(),
                reason: tag.map_or("none", |t| t.as_str()).to_owned(),
            });
        }
        (computed, tag)
    };

    let mut alternatives = Vec::new();
    let mut dropped_alternatives = 0;
    for alt in &raw.alternatives {
        let known = alt
            .ledger_doc_ids
            .iter()
            .all(|d| facts.seen_invoices.contains_key(d));
        match (known, confidence_opt(&alt.confidence)) {
            (true, Some(c)) => alternatives.push(Alternative {
                doc_ids: alt.ledger_doc_ids.clone(),
                confidence: c,
            }),
            _ => dropped_alternatives += 1,
        }
    }

    Ok(Validated {
        case_type,
        doc_ids: raw.ledger_doc_ids.clone(),
        difference,
        difference_reason,
        confidence,
        reasoning: raw.reasoning.trim().to_owned(),
        classification: raw.classification.clone().filter(|c| !c.is_empty()),
        evidence: raw
            .evidence
            .iter()
            .map(|e| match e {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .collect(),
        alternatives,
        dropped_alternatives,
    })
}

fn confidence_opt(v: &Value) -> Option<Decimal> {
    confidence(v).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(s: &str) -> Decimal {
        s.parse().unwrap()
    }

    fn seen() -> HashMap<String, Decimal> {
        [
            ("1930523124", "943.12"),
            ("1930523125", "471.56"),
            ("1930523126", "100.00"),
        ]
        .into_iter()
        .map(|(k, v)| (k.to_owned(), d(v)))
        .collect()
    }

    fn facts<'a>(seen: &'a HashMap<String, Decimal>, bank: &str) -> Facts<'a> {
        Facts {
            bank_ref: "BNK-000001",
            bank_amount: d(bank),
            seen_invoices: seen,
            max_bank_fee: d("25.00"),
        }
    }

    fn raw(json: &str) -> RawProposal {
        parse(json).unwrap()
    }

    #[test]
    fn accepts_a_clean_match_and_maps_case_names() {
        let s = seen();
        let v = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"clean","ledger_doc_ids":["1930523124"],
                    "difference":"0.00","difference_reason":"null","confidence":0.93,
                    "reasoning":"r","evidence":["T1"],"alternatives":[]}"#,
            ),
            &facts(&s, "943.12"),
        )
        .unwrap();
        assert_eq!(v.case_type.storage_name(), "exact");
        assert_eq!(v.difference, Decimal::ZERO);
        assert_eq!(v.difference_reason, None);
        assert_eq!(v.confidence, d("0.930"));
    }

    #[test]
    fn extracts_json_wrapped_in_prose() {
        let p = parse("Here you go:\n```json\n{\"bank_ref\":\"B\",\"case_type\":\"no_match\",\"confidence\":0.4}\n```").unwrap();
        assert_eq!(p.case_type, "no_match");
        assert!(matches!(parse("no json here"), Err(Rejection::NoJson)));
    }

    #[test]
    fn accepts_tagged_partial_payment_with_computed_difference() {
        let s = seen();
        let v = validate(
            &raw(r#"{"bank_ref":"BNK-000001","case_type":"partial_payment","ledger_doc_ids":["1930523124"],
                    "difference":"471.56","difference_reason":"partial_payment","confidence":"0.8","reasoning":"half"}"#),
            &facts(&s, "471.56"),
        )
        .unwrap();
        assert_eq!(v.difference, d("471.56"));
        assert_eq!(v.difference_reason, Some(DifferenceReason::PartialPayment));
    }

    #[test]
    fn accepts_bulk_payment_across_invoices() {
        let s = seen();
        let v = validate(
            &raw(r#"{"bank_ref":"BNK-000001","case_type":"bulk","ledger_doc_ids":["1930523124","1930523126"],
                    "difference":"0","difference_reason":null,"confidence":0.9}"#),
            &facts(&s, "1043.12"),
        )
        .unwrap();
        assert_eq!(v.case_type.storage_name(), "multi_invoice");
    }

    #[test]
    fn rejects_invented_invoice_ids() {
        let s = seen();
        let err = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"clean","ledger_doc_ids":["999"],
                    "difference":"0.00","confidence":0.95}"#,
            ),
            &facts(&s, "943.12"),
        )
        .unwrap_err();
        assert_eq!(err, Rejection::UnseenInvoice("999".into()));
    }

    #[test]
    fn rejects_untagged_or_wrongly_sized_differences() {
        let s = seen();
        // Clean with a gap: the gap is silently ignored -> rejected (rule 5).
        let err = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"clean","ledger_doc_ids":["1930523124"],
                    "difference":"10.00","confidence":0.9}"#,
            ),
            &facts(&s, "933.12"),
        )
        .unwrap_err();
        assert_eq!(err, Rejection::UntaggedDifference(d("10.00")));
        // A claimed difference that isn't the real one.
        let err = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"bank_fee","ledger_doc_ids":["1930523124"],
                    "difference":"5.00","difference_reason":"bank_fee","confidence":0.9}"#,
            ),
            &facts(&s, "933.12"),
        )
        .unwrap_err();
        assert!(matches!(err, Rejection::DifferenceMismatch { .. }));
        // A "fee" bigger than the cap is a partial payment, not a fee.
        let err = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"bank_fee","ledger_doc_ids":["1930523124"],
                    "difference":"43.12","difference_reason":"bank_fee","confidence":0.9}"#,
            ),
            &facts(&s, "900.00"),
        )
        .unwrap_err();
        assert!(matches!(err, Rejection::FeeTooLarge { .. }));
    }

    #[test]
    fn rejects_overpayment_and_case_reason_mismatch() {
        let s = seen();
        let err = validate(
            &raw(r#"{"bank_ref":"BNK-000001","case_type":"partial_payment","ledger_doc_ids":["1930523126"],
                    "difference":"-5.00","difference_reason":"partial_payment","confidence":0.7}"#),
            &facts(&s, "105.00"),
        )
        .unwrap_err();
        assert_eq!(err, Rejection::Overpayment(d("5.00")));
        let err = validate(
            &raw(r#"{"bank_ref":"BNK-000001","case_type":"partial_payment","ledger_doc_ids":["1930523126"],
                    "difference":"5.00","difference_reason":"bank_fee","confidence":0.7}"#),
            &facts(&s, "95.00"),
        )
        .unwrap_err();
        assert!(matches!(err, Rejection::CaseReasonMismatch { .. }));
    }

    #[test]
    fn no_match_must_not_list_invoices_and_keeps_classification() {
        let s = seen();
        let v = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"no_match","ledger_doc_ids":[],
                    "difference":"0.00","difference_reason":null,"confidence":0.4,
                    "classification":"refund","reasoning":"Check with treasury."}"#,
            ),
            &facts(&s, "12.00"),
        )
        .unwrap();
        assert_eq!(v.classification.as_deref(), Some("refund"));
        let err = validate(
            &raw(r#"{"bank_ref":"BNK-000001","case_type":"no_match","ledger_doc_ids":["1930523126"],"confidence":0.4}"#),
            &facts(&s, "12.00"),
        )
        .unwrap_err();
        assert_eq!(err, Rejection::NoMatchWithInvoices);
    }

    #[test]
    fn rejects_wrong_bank_ref_and_bad_confidence() {
        let s = seen();
        assert!(matches!(
            validate(
                &raw(r#"{"bank_ref":"BNK-9","case_type":"no_match","confidence":0.4}"#),
                &facts(&s, "1")
            ),
            Err(Rejection::WrongBankRef { .. })
        ));
        assert!(matches!(
            validate(
                &raw(r#"{"bank_ref":"BNK-000001","case_type":"no_match","confidence":1.4}"#),
                &facts(&s, "1")
            ),
            Err(Rejection::BadConfidence(_))
        ));
    }

    #[test]
    fn drops_alternatives_that_name_unseen_invoices() {
        let s = seen();
        let v = validate(
            &raw(
                r#"{"bank_ref":"BNK-000001","case_type":"clean","ledger_doc_ids":["1930523125"],
                    "difference":"0.00","confidence":0.6,
                    "alternatives":[{"ledger_doc_ids":["1930523124"],"confidence":0.3},
                                    {"ledger_doc_ids":["777"],"confidence":0.3}]}"#,
            ),
            &facts(&s, "471.56"),
        )
        .unwrap();
        assert_eq!(v.alternatives.len(), 1);
        assert_eq!(v.dropped_alternatives, 1);
    }
}
