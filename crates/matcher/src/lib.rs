//! Layer 1 (exact) and Layer 2 (fuzzy) matchers. Pure functions, no IO.
//!
//! `reconcile` looks at one bank line and the open invoices around its date and
//! returns a `Decision`. Rules run simplest-first; the first rule that finds
//! anything decides. If that rule finds more than one answer the line is
//! `Ambiguous` and goes to Layer 3 instead of being guessed.

pub mod names;

use chrono::NaiveDate;
use recon_core::{BankLine, LedgerEntry};
use rust_decimal::Decimal;

use names::{canonical, name_similarity, names_match, parse_narration};

/// Tunables. Windows are `value_date - due_date` in days.
#[derive(Debug, Clone)]
pub struct Config {
    pub l1_window: (i64, i64),
    pub l2_window: (i64, i64),
    /// Largest shortfall Layer 2 may explain as a bank fee.
    pub max_bank_fee: Decimal,
    /// Minimum Jaro-Winkler score for a fuzzy name match.
    pub min_name_similarity: f64,
    /// Largest number of invoices one payment may cover in subset-sum.
    pub max_subset_size: usize,
    /// Subset-sum only searches this many candidates (closest by date).
    pub max_subset_pool: usize,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            l1_window: (-15, 30),
            l2_window: (-45, 90),
            max_bank_fee: Decimal::new(2500, 2),
            min_name_similarity: 0.90,
            max_subset_size: 4,
            max_subset_pool: 60,
        }
    }
}

/// Earliest and latest due dates worth loading for a bank line (the L2 window).
pub fn candidate_due_range(value_date: NaiveDate, cfg: &Config) -> (NaiveDate, NaiveDate) {
    let (lo, hi) = cfg.l2_window;
    (
        value_date - chrono::Duration::days(hi),
        value_date - chrono::Duration::days(lo),
    )
}

/// Why the amounts differ, when they do (CLAUDE.md rule 5).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DifferenceReason {
    BankFee,
    PartialPayment,
}

impl DifferenceReason {
    pub fn as_str(self) -> &'static str {
        match self {
            DifferenceReason::BankFee => "bank_fee",
            DifferenceReason::PartialPayment => "partial_payment",
        }
    }
}

/// A proposed match group for one bank line.
#[derive(Debug, Clone, PartialEq)]
pub struct Proposal {
    pub layer: u8,
    pub rule: &'static str,
    pub case_type: &'static str,
    pub doc_ids: Vec<String>,
    /// Confidence in thousandths (0..=1000), stored as NUMERIC(4,3).
    pub confidence_milli: u16,
    /// sum(ledger) - bank amount. Zero, or explained by `difference_reason`.
    pub difference: Decimal,
    pub difference_reason: Option<DifferenceReason>,
    pub reasoning: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Decision {
    Match(Proposal),
    /// A rule found several equally good answers; a human or Layer 3 decides.
    Ambiguous {
        rule: &'static str,
        options: Vec<Vec<String>>,
    },
    NoMatch,
}

struct Cand<'a> {
    entry: &'a LedgerEntry,
    days: i64,
    exact_name: bool,
    similarity: f64,
}

fn in_window(days: i64, (lo, hi): (i64, i64)) -> bool {
    (lo..=hi).contains(&days)
}

/// "paid 3 days after the due date", "paid 1 day before …", "paid on the due date".
fn timing(days: i64) -> String {
    let unit = |n: i64| if n == 1 { "day" } else { "days" };
    match days {
        0 => "paid on the due date".to_owned(),
        d if d > 0 => format!("paid {d} {} after the due date", unit(d)),
        d => format!("paid {} {} before the due date", -d, unit(-d)),
    }
}

fn milli(score: f64) -> u16 {
    (score.clamp(0.0, 1.0) * 1000.0).round() as u16
}

/// Reconcile one bank line against open invoices.
///
/// A narration that quotes an open invoice number outranks an amount
/// coincidence: if the rules pick a group that leaves the quoted invoice out,
/// the line is `Ambiguous` (typically a partial payment of the quoted invoice
/// that happens to equal some other invoice) and goes to Layer 3.
pub fn reconcile(line: &BankLine, open: &[LedgerEntry], cfg: &Config) -> Decision {
    let decision = decide(line, open, cfg);
    let Decision::Match(p) = &decision else {
        return decision;
    };
    let Some(quoted) = parse_narration(&line.narration).invoice_ref else {
        return decision;
    };
    let quoted_is_open = open
        .iter()
        .any(|e| e.doc_id == quoted && e.money.currency == line.money.currency);
    if quoted_is_open && !p.doc_ids.contains(&quoted) {
        return Decision::Ambiguous {
            rule: "conflicts_with_quoted_invoice",
            options: vec![p.doc_ids.clone(), vec![quoted]],
        };
    }
    decision
}

fn decide(line: &BankLine, open: &[LedgerEntry], cfg: &Config) -> Decision {
    let narration = parse_narration(&line.narration);
    let payer_key = canonical(&narration.payer);
    let bank_amount = line.money.amount;

    let cands: Vec<Cand> = open
        .iter()
        .filter(|e| e.money.currency == line.money.currency)
        .map(|e| {
            let key = canonical(&e.customer_name);
            Cand {
                entry: e,
                days: (line.value_date - e.due_date).num_days(),
                exact_name: names_match(&payer_key, &key),
                similarity: name_similarity(&payer_key, &key),
            }
        })
        .filter(|c| in_window(c.days, cfg.l2_window))
        .collect();

    // ---------------------------------------------------------------- Layer 1
    // Exact amount + date window + normalised name.
    let l1: Vec<&Cand> = cands
        .iter()
        .filter(|c| c.exact_name && c.entry.money.amount == bank_amount)
        .filter(|c| in_window(c.days, cfg.l1_window))
        .collect();
    match l1.as_slice() {
        [c] => {
            let quoted = narration.invoice_ref.as_deref() == Some(c.entry.doc_id.as_str());
            return Decision::Match(Proposal {
                layer: 1,
                rule: "l1_exact_amount_name_date",
                case_type: "exact",
                doc_ids: vec![c.entry.doc_id.clone()],
                confidence_milli: if quoted { 1000 } else { 980 },
                difference: Decimal::ZERO,
                difference_reason: None,
                reasoning: format!(
                    "Amount {} equals invoice {}; payer '{}' matches '{}'; {}{}.",
                    line.money,
                    c.entry.doc_id,
                    narration.payer,
                    c.entry.customer_name,
                    timing(c.days),
                    if quoted {
                        "; narration quotes the invoice number"
                    } else {
                        ""
                    }
                ),
            });
        }
        [] => {}
        many => {
            // The narration quoting one of them settles it.
            if let Some(c) = many
                .iter()
                .find(|c| narration.invoice_ref.as_deref() == Some(c.entry.doc_id.as_str()))
            {
                return Decision::Match(Proposal {
                    layer: 1,
                    rule: "l1_exact_amount_name_date_ref",
                    case_type: "exact",
                    doc_ids: vec![c.entry.doc_id.clone()],
                    confidence_milli: 1000,
                    difference: Decimal::ZERO,
                    difference_reason: None,
                    reasoning: format!(
                        "{} open invoices match amount {} and payer '{}'; the narration quotes {}.",
                        many.len(),
                        line.money,
                        narration.payer,
                        c.entry.doc_id
                    ),
                });
            }
            return Decision::Ambiguous {
                rule: "l1_exact_amount_name_date",
                options: many.iter().map(|c| vec![c.entry.doc_id.clone()]).collect(),
            };
        }
    }

    // ---------------------------------------------------------------- Layer 2
    let name_ok = |c: &Cand| c.exact_name || c.similarity >= cfg.min_name_similarity;

    // 2a. Exact amount, fuzzy name or a wider date window.
    let fuzzy: Vec<&Cand> = cands
        .iter()
        .filter(|c| c.entry.money.amount == bank_amount && name_ok(c))
        .collect();
    match fuzzy.as_slice() {
        [c] => {
            let name_score = if c.exact_name { 1.0 } else { c.similarity };
            return Decision::Match(Proposal {
                layer: 2,
                rule: "l2_exact_amount_fuzzy_name",
                case_type: "fuzzy_name",
                doc_ids: vec![c.entry.doc_id.clone()],
                confidence_milli: milli(0.9 * name_score),
                difference: Decimal::ZERO,
                difference_reason: None,
                reasoning: format!(
                    "Amount {} equals invoice {}; payer '{}' vs '{}' (similarity {:.2}); {}.",
                    line.money,
                    c.entry.doc_id,
                    narration.payer,
                    c.entry.customer_name,
                    name_score,
                    timing(c.days)
                ),
            });
        }
        [] => {}
        many => {
            return Decision::Ambiguous {
                rule: "l2_exact_amount_fuzzy_name",
                options: many.iter().map(|c| vec![c.entry.doc_id.clone()]).collect(),
            }
        }
    }

    // 2b. Invoice minus a small bank charge.
    let fee: Vec<&Cand> = cands
        .iter()
        .filter(|c| name_ok(c))
        .filter(|c| {
            let gap = c.entry.money.amount - bank_amount;
            gap > Decimal::ZERO && gap <= cfg.max_bank_fee
        })
        .collect();
    match fee.as_slice() {
        [c] => {
            let gap = c.entry.money.amount - bank_amount;
            let name_score = if c.exact_name { 1.0 } else { c.similarity };
            return Decision::Match(Proposal {
                layer: 2,
                rule: "l2_fee_tolerance",
                case_type: "bank_fee",
                doc_ids: vec![c.entry.doc_id.clone()],
                confidence_milli: milli(0.85 * name_score),
                difference: gap,
                difference_reason: Some(DifferenceReason::BankFee),
                reasoning: format!(
                    "Received {} against invoice {} for {}: short by {} (within the {} fee tolerance); payer '{}' vs '{}'.",
                    line.money, c.entry.doc_id, c.entry.money, gap, cfg.max_bank_fee,
                    narration.payer, c.entry.customer_name
                ),
            });
        }
        [] => {}
        many => {
            return Decision::Ambiguous {
                rule: "l2_fee_tolerance",
                options: many.iter().map(|c| vec![c.entry.doc_id.clone()]).collect(),
            }
        }
    }

    // 2c. One payment covering several invoices of the named payer.
    // The payer name identifies customer accounts; the pool is every open
    // invoice of those accounts, because one customer's invoices can carry
    // different name variants ("WAL-MAR corp", "WAL-MAR llc", ...).
    let payer_customers: std::collections::BTreeSet<&str> = cands
        .iter()
        .filter(|c| name_ok(c))
        .map(|c| c.entry.customer_id.as_str())
        .collect();
    let mut pool: Vec<&Cand> = cands
        .iter()
        .filter(|c| payer_customers.contains(c.entry.customer_id.as_str()))
        .filter(|c| c.entry.money.amount < bank_amount)
        .collect();
    pool.sort_by_key(|c| (c.days.abs(), c.entry.doc_id.clone()));
    pool.truncate(cfg.max_subset_pool);
    let amounts: Vec<Decimal> = pool.iter().map(|c| c.entry.money.amount).collect();
    let subsets = subset_sums(&amounts, bank_amount, cfg.max_subset_size, 2);
    match subsets.as_slice() {
        [idx] => {
            let docs: Vec<String> = idx.iter().map(|&i| pool[i].entry.doc_id.clone()).collect();
            Decision::Match(Proposal {
                layer: 2,
                rule: "l2_subset_sum",
                case_type: "multi_invoice",
                confidence_milli: 850,
                difference: Decimal::ZERO,
                difference_reason: None,
                reasoning: format!(
                    "Amount {} equals the sum of {} open invoices from '{}': {}.",
                    line.money,
                    docs.len(),
                    narration.payer,
                    idx.iter()
                        .map(|&i| format!(
                            "{} ({})",
                            pool[i].entry.doc_id, pool[i].entry.money.amount
                        ))
                        .collect::<Vec<_>>()
                        .join(" + ")
                ),
                doc_ids: docs,
            })
        }
        [] => Decision::NoMatch,
        many => Decision::Ambiguous {
            rule: "l2_subset_sum",
            options: many
                .iter()
                .map(|idx| idx.iter().map(|&i| pool[i].entry.doc_id.clone()).collect())
                .collect(),
        },
    }
}

/// All index sets of size `min_k..=max_k` whose amounts sum exactly to `target`.
/// Stops early after finding 2 (that's already ambiguous).
fn subset_sums(
    amounts: &[Decimal],
    target: Decimal,
    max_k: usize,
    min_k: usize,
) -> Vec<Vec<usize>> {
    fn go(
        amounts: &[Decimal],
        start: usize,
        remaining: Decimal,
        max_k: usize,
        min_k: usize,
        picked: &mut Vec<usize>,
        out: &mut Vec<Vec<usize>>,
    ) {
        if out.len() >= 2 {
            return;
        }
        if remaining == Decimal::ZERO && picked.len() >= min_k {
            out.push(picked.clone());
            return;
        }
        if picked.len() == max_k || remaining <= Decimal::ZERO {
            return;
        }
        for i in start..amounts.len() {
            if amounts[i] <= remaining {
                picked.push(i);
                go(
                    amounts,
                    i + 1,
                    remaining - amounts[i],
                    max_k,
                    min_k,
                    picked,
                    out,
                );
                picked.pop();
            }
        }
    }
    let mut out = Vec::new();
    go(amounts, 0, target, max_k, min_k, &mut Vec::new(), &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timing_reads_naturally_before_on_and_after_the_due_date() {
        assert_eq!(timing(0), "paid on the due date");
        assert_eq!(timing(1), "paid 1 day after the due date");
        assert_eq!(timing(5), "paid 5 days after the due date");
        assert_eq!(timing(-42), "paid 42 days before the due date");
        assert_ne!(timing(-1), "paid -1 days after the due date");
    }
    use recon_core::Money;

    fn d(s: &str) -> NaiveDate {
        NaiveDate::parse_from_str(s, "%Y-%m-%d").unwrap()
    }

    fn inv(doc: &str, name: &str, amount: &str, due: &str) -> LedgerEntry {
        LedgerEntry {
            doc_id: doc.into(),
            customer_id: format!("C-{name}"),
            customer_name: name.into(),
            money: Money::parse(amount, "USD").unwrap(),
            posting_date: d(due) - chrono::Duration::days(30),
            due_date: d(due),
        }
    }

    fn bank(narr: &str, amount: &str, date: &str) -> BankLine {
        BankLine {
            bank_ref: "BNK-1".into(),
            value_date: d(date),
            narration: narr.into(),
            money: Money::parse(amount, "USD").unwrap(),
        }
    }

    fn matched(dec: Decision) -> Proposal {
        match dec {
            Decision::Match(p) => p,
            other => panic!("expected a match, got {other:?}"),
        }
    }

    #[test]
    fn l1_exact_amount_name_and_date() {
        let open = [
            inv("D1", "WAL-MAR corp", "5433.68", "2019-01-14"),
            inv("D2", "BEN E llc", "5433.68", "2019-01-14"),
        ];
        let p = matched(reconcile(
            &bank("RTGS/WAL MAR CO REF1", "5433.68", "2019-01-16"),
            &open,
            &Config::default(),
        ));
        assert_eq!(
            (p.layer, p.rule, p.doc_ids.as_slice()),
            (1, "l1_exact_amount_name_date", &["D1".to_string()][..])
        );
        assert_eq!(p.difference, Decimal::ZERO);
    }

    #[test]
    fn l1_rejects_wrong_currency() {
        let mut e = inv("D1", "WAL-MAR corp", "100.00", "2019-01-14");
        e.money = Money::parse("100.00", "CAD").unwrap();
        let dec = reconcile(
            &bank("NEFT/WAL MAR CORP", "100.00", "2019-01-14"),
            &[e],
            &Config::default(),
        );
        assert_eq!(dec, Decision::NoMatch);
    }

    #[test]
    fn l1_outside_window_falls_to_layer_2() {
        let open = [inv("D1", "WAL-MAR corp", "100.00", "2019-01-01")];
        // 60 days late: outside L1 (+30), inside L2 (+90).
        let p = matched(reconcile(
            &bank("NEFT/WAL MAR CORP", "100.00", "2019-03-02"),
            &open,
            &Config::default(),
        ));
        assert_eq!(p.layer, 2);
    }

    #[test]
    fn l1_two_identical_invoices_is_ambiguous_not_a_guess() {
        let open = [
            inv("D1", "WAL-MAR corp", "100.00", "2019-01-10"),
            inv("D2", "WAL-MAR corp", "100.00", "2019-01-12"),
        ];
        let dec = reconcile(
            &bank("NEFT/WAL MAR CORP", "100.00", "2019-01-12"),
            &open,
            &Config::default(),
        );
        assert!(
            matches!(
                dec,
                Decision::Ambiguous {
                    rule: "l1_exact_amount_name_date",
                    ..
                }
            ),
            "{dec:?}"
        );
    }

    #[test]
    fn l1_invoice_ref_breaks_a_tie() {
        let open = [
            inv("111", "WAL-MAR corp", "100.00", "2019-01-10"),
            inv("222", "WAL-MAR corp", "100.00", "2019-01-12"),
        ];
        let p = matched(reconcile(
            &bank("NEFT/WAL MAR CORP INV 222", "100.00", "2019-01-12"),
            &open,
            &Config::default(),
        ));
        assert_eq!(p.doc_ids, vec!["222".to_string()]);
        assert_eq!(p.confidence_milli, 1000);
    }

    #[test]
    fn l2_fuzzy_name_with_typo() {
        let open = [inv("D1", "WAYNE enterprises", "59706.45", "2019-01-18")];
        let p = matched(reconcile(
            &bank("RTGS/WANYE ENTERPRISES", "59706.45", "2019-01-21"),
            &open,
            &Config::default(),
        ));
        assert_eq!((p.layer, p.rule), (2, "l2_exact_amount_fuzzy_name"));
        assert!(p.confidence_milli < 1000);
    }

    #[test]
    fn l2_fuzzy_rejects_unrelated_name() {
        let open = [inv("D1", "KRAFT F foundation", "500.00", "2019-01-18")];
        let dec = reconcile(
            &bank("UPI/WALMARCROP", "500.00", "2019-01-21"),
            &open,
            &Config::default(),
        );
        assert_eq!(dec, Decision::NoMatch);
    }

    #[test]
    fn l2_fee_is_tagged_and_balances() {
        let open = [inv("D1", "WAL-MAR corp", "1000.00", "2019-01-10")];
        let p = matched(reconcile(
            &bank("NEFT/WAL MAR CORP", "985.00", "2019-01-12"),
            &open,
            &Config::default(),
        ));
        assert_eq!(p.rule, "l2_fee_tolerance");
        assert_eq!(p.difference, Decimal::new(1500, 2));
        assert_eq!(p.difference_reason, Some(DifferenceReason::BankFee));
    }

    #[test]
    fn l2_fee_above_tolerance_is_not_a_fee() {
        let open = [inv("D1", "WAL-MAR corp", "1000.00", "2019-01-10")];
        let dec = reconcile(
            &bank("NEFT/WAL MAR CORP", "900.00", "2019-01-12"),
            &open,
            &Config::default(),
        );
        assert_eq!(
            dec,
            Decision::NoMatch,
            "a 100.00 gap is a partial payment for Layer 3"
        );
    }

    #[test]
    fn l2_subset_sum_finds_bulk_payment() {
        let open = [
            inv("D1", "WAL-MAR corp", "100.10", "2019-01-10"),
            inv("D2", "WAL-MAR corp", "250.25", "2019-01-11"),
            inv("D3", "WAL-MAR corp", "999.99", "2019-01-12"),
            inv("D4", "BEN E llc", "49.65", "2019-01-12"),
        ];
        let p = matched(reconcile(
            &bank("WIRE IN WAL MAR CORP PMT 2 INV", "350.35", "2019-01-14"),
            &open,
            &Config::default(),
        ));
        assert_eq!(p.rule, "l2_subset_sum");
        let mut docs = p.doc_ids.clone();
        docs.sort();
        assert_eq!(docs, vec!["D1".to_string(), "D2".to_string()]);
    }

    #[test]
    fn l2_subset_sum_ignores_other_payers() {
        let open = [
            inv("D1", "WAL-MAR corp", "100.10", "2019-01-10"),
            inv("D4", "BEN E llc", "250.25", "2019-01-12"),
        ];
        let dec = reconcile(
            &bank("WIRE IN WAL MAR CORP", "350.35", "2019-01-14"),
            &open,
            &Config::default(),
        );
        assert_eq!(dec, Decision::NoMatch);
    }

    /// Regression (BNK-000833 on the real data): a 50% partial payment of the
    /// quoted invoice equalled another open invoice of the same customer.
    #[test]
    fn quoted_invoice_overrides_amount_coincidence() {
        let open = [
            inv("1929666037", "WAL-MAR associates", "943.12", "2019-08-10"),
            inv("1929695013", "WAL-MAR associates", "471.56", "2019-08-16"),
        ];
        let dec = reconcile(
            &bank(
                "NEFT/WAL MAR ASSOCI INV 1929666037 REF449031",
                "471.56",
                "2019-08-12",
            ),
            &open,
            &Config::default(),
        );
        assert!(
            matches!(
                dec,
                Decision::Ambiguous {
                    rule: "conflicts_with_quoted_invoice",
                    ..
                }
            ),
            "{dec:?}"
        );
    }

    #[test]
    fn quoted_invoice_that_is_not_open_does_not_block_a_match() {
        let open = [inv(
            "1929695013",
            "WAL-MAR associates",
            "471.56",
            "2019-08-16",
        )];
        let p = matched(reconcile(
            &bank("NEFT/WAL MAR ASSOCI INV 1111111111", "471.56", "2019-08-12"),
            &open,
            &Config::default(),
        ));
        assert_eq!(p.doc_ids, vec!["1929695013".to_string()]);
    }

    #[test]
    fn subset_sum_spans_name_variants_of_one_customer() {
        let mut a = inv("D1", "WAL-MAR systems", "100.10", "2019-01-10");
        let mut b = inv("D2", "WAL-MAR llc", "250.25", "2019-01-11");
        a.customer_id = "200769623".into();
        b.customer_id = "200769623".into();
        let p = matched(reconcile(
            &bank("WIRE IN WAL MAR SYSTEMS PMT 2 INV", "350.35", "2019-01-14"),
            &[a, b],
            &Config::default(),
        ));
        assert_eq!(p.rule, "l2_subset_sum");
        assert_eq!(p.doc_ids.len(), 2);
    }

    #[test]
    fn unrelated_line_matches_nothing() {
        let open = [inv("D1", "WAL-MAR corp", "1893.63", "2019-01-10")];
        let dec = reconcile(
            &bank("INTERNAL TRF FROM SAVINGS", "1893.63", "2019-01-12"),
            &open,
            &Config::default(),
        );
        assert_eq!(dec, Decision::NoMatch);
    }

    #[test]
    fn subset_sum_stops_at_two_solutions() {
        let a: Vec<Decimal> = ["1.00", "2.00", "3.00", "1.00", "2.00"]
            .iter()
            .map(|s| s.parse().unwrap())
            .collect();
        let found = subset_sums(&a, Decimal::new(300, 2), 4, 2);
        assert_eq!(found.len(), 2);
    }
}
