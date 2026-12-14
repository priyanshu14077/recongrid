//! Compare what the engine decided with the generator's ground truth.
//! Pure scoring logic; `main.rs` does the IO.

use std::collections::{BTreeMap, BTreeSet};

/// One row of the ground truth file.
#[derive(Debug, Clone, serde::Deserialize)]
pub struct Truth {
    pub bank_ref: String,
    /// `;`-separated invoice ids; empty for unrelated lines.
    pub doc_ids: String,
    pub case_type: String,
}

impl Truth {
    pub fn docs(&self) -> BTreeSet<String> {
        self.doc_ids
            .split(';')
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .collect()
    }
}

/// The engine's current answer for one bank line (from Postgres).
#[derive(Debug, Clone)]
pub struct Predicted {
    pub layer: i16,
    /// `auto`, `suggested`, `accepted`.
    pub state: String,
    pub docs: BTreeSet<String>,
    /// `difference_reason` of the group: `bank_fee`, `partial_payment` or none.
    pub tag: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Row {
    pub lines: usize,
    pub auto_ok: usize,
    pub auto_wrong: usize,
    pub suggested_ok: usize,
    pub suggested_wrong: usize,
    /// No proposal: left for Layer 3 / a human.
    pub open: usize,
    /// Layer 3 said "no match" (a group with no invoices) and the line really
    /// pays no invoice.
    pub no_match_ok: usize,
    /// Layer 3 said "no match" but the line does pay invoices.
    pub no_match_wrong: usize,
}

impl Row {
    pub fn add(&mut self, other: &Row) {
        self.lines += other.lines;
        self.auto_ok += other.auto_ok;
        self.auto_wrong += other.auto_wrong;
        self.suggested_ok += other.suggested_ok;
        self.suggested_wrong += other.suggested_wrong;
        self.open += other.open;
        self.no_match_ok += other.no_match_ok;
        self.no_match_wrong += other.no_match_wrong;
    }
    pub fn proposed(&self) -> usize {
        self.auto_ok + self.auto_wrong + self.suggested_ok + self.suggested_wrong
    }
    pub fn correct(&self) -> usize {
        self.auto_ok + self.suggested_ok
    }
}

/// Score per ground-truth case type. For `unrelated` lines (no invoices) the
/// right answer is no invoice: no proposal counts as `open`, an explicit Layer 3
/// "no match" as `no_match_ok`, and any proposal naming invoices is wrong.
pub fn score(truth: &[Truth], predicted: &BTreeMap<String, Predicted>) -> BTreeMap<String, Row> {
    let mut out: BTreeMap<String, Row> = BTreeMap::new();
    for t in truth {
        let row = out.entry(t.case_type.clone()).or_default();
        row.lines += 1;
        let Some(p) = predicted.get(&t.bank_ref) else {
            row.open += 1;
            continue;
        };
        if p.docs.is_empty() {
            if t.docs().is_empty() {
                row.no_match_ok += 1;
            } else {
                row.no_match_wrong += 1;
            }
            continue;
        }
        let ok = !t.docs().is_empty() && p.docs == t.docs();
        match (p.state.as_str(), ok) {
            ("auto", true) => row.auto_ok += 1,
            ("auto", false) => row.auto_wrong += 1,
            (_, true) => row.suggested_ok += 1,
            (_, false) => row.suggested_wrong += 1,
        }
    }
    out
}

/// The right invoices with the wrong label on the gap: a partial payment
/// tagged `bank_fee` or the reverse. Scored as correct (the link is right) but
/// reported, because an accountant would book it differently.
pub fn tag_mismatch(truth_case: &str, p: &Predicted) -> bool {
    let expected = match truth_case {
        "bank_fee" => Some("bank_fee"),
        "partial_payment" => Some("partial_payment"),
        _ => None,
    };
    match (expected, p.tag.as_deref()) {
        (Some(want), Some(got)) => want != got,
        (Some(_), None) => true,
        (None, Some(_)) => true,
        (None, None) => false,
    }
}

pub fn pct(n: usize, d: usize) -> String {
    if d == 0 {
        "-".into()
    } else {
        format!("{:.1}%", 100.0 * n as f64 / d as f64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(bank: &str, docs: &str, case: &str) -> Truth {
        Truth {
            bank_ref: bank.into(),
            doc_ids: docs.into(),
            case_type: case.into(),
        }
    }
    fn p(state: &str, docs: &[&str]) -> Predicted {
        Predicted {
            layer: 1,
            state: state.into(),
            docs: docs.iter().map(|s| s.to_string()).collect(),
            tag: None,
        }
    }

    #[test]
    fn counts_correct_wrong_and_open() {
        let truth = [
            t("B1", "D1", "exact"),
            t("B2", "D2", "exact"),
            t("B3", "D3;D4", "multi_invoice"),
            t("B4", "", "unrelated"),
            t("B5", "D5", "exact"),
        ];
        let pred = BTreeMap::from([
            ("B1".to_string(), p("auto", &["D1"])),
            ("B2".to_string(), p("auto", &["D9"])),
            ("B3".to_string(), p("suggested", &["D4", "D3"])),
        ]);
        let s = score(&truth, &pred);
        assert_eq!(
            s["exact"],
            Row {
                lines: 3,
                auto_ok: 1,
                auto_wrong: 1,
                open: 1,
                ..Row::default()
            }
        );
        assert_eq!(s["multi_invoice"].suggested_ok, 1);
        assert_eq!(s["unrelated"].open, 1);
    }

    #[test]
    fn a_proposal_on_an_unrelated_line_is_wrong() {
        let truth = [t("B4", "", "unrelated")];
        let pred = BTreeMap::from([("B4".to_string(), p("suggested", &["D1"]))]);
        assert_eq!(score(&truth, &pred)["unrelated"].suggested_wrong, 1);
    }

    #[test]
    fn explicit_no_match_is_right_only_for_unrelated_lines() {
        let truth = [t("B4", "", "unrelated"), t("B5", "D5", "partial_payment")];
        let pred = BTreeMap::from([
            ("B4".to_string(), p("suggested", &[])),
            ("B5".to_string(), p("suggested", &[])),
        ]);
        let s = score(&truth, &pred);
        assert_eq!(s["unrelated"].no_match_ok, 1);
        assert_eq!(s["unrelated"].proposed(), 0);
        assert_eq!(s["partial_payment"].no_match_wrong, 1);
        assert_eq!(s["partial_payment"].correct(), 0);
    }

    #[test]
    fn flags_gap_labels_that_disagree_with_the_truth() {
        let tagged = |tag: Option<&str>| Predicted {
            tag: tag.map(str::to_owned),
            ..p("suggested", &["D1"])
        };
        assert!(tag_mismatch("partial_payment", &tagged(Some("bank_fee"))));
        assert!(tag_mismatch("bank_fee", &tagged(None)));
        assert!(tag_mismatch("exact", &tagged(Some("bank_fee"))));
        assert!(!tag_mismatch("bank_fee", &tagged(Some("bank_fee"))));
        assert!(!tag_mismatch("multi_invoice", &tagged(None)));
    }

    #[test]
    fn partial_doc_set_is_wrong() {
        let truth = [t("B3", "D3;D4", "multi_invoice")];
        let pred = BTreeMap::from([("B3".to_string(), p("suggested", &["D3"]))]);
        assert_eq!(score(&truth, &pred)["multi_invoice"].suggested_wrong, 1);
    }
}
