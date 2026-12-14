//! scorer: precision/recall per case type vs the ground truth file.
//! Run with `make score` (needs DATABASE_URL pointing at the local Postgres).

use std::collections::BTreeMap;

use anyhow::{Context, Result};
use scorer::{pct, score, tag_mismatch, Predicted, Row, Truth};

/// bank_ref, layer, state, ledger doc ids, difference_reason
type GroupRow = (String, i16, String, Vec<String>, Option<String>);

#[tokio::main]
async fn main() -> Result<()> {
    let path = std::env::var("GROUND_TRUTH").unwrap_or_else(|_| "data/ground_truth.csv".into());
    let truth: Vec<Truth> = csv::Reader::from_path(&path)
        .with_context(|| format!("opening {path}"))?
        .deserialize()
        .collect::<Result<_, _>>()
        .context("parsing ground truth")?;

    let url = std::env::var("DATABASE_URL").context("DATABASE_URL is not set")?;
    let pool = sqlx::PgPool::connect(&url)
        .await
        .context("connecting to Postgres")?;

    // Current answer per bank line: its newest non-rejected group.
    let rows: Vec<GroupRow> = sqlx::query_as(
        "SELECT DISTINCT ON (b.ref_id) b.ref_id, g.layer, g.state,
                ARRAY(SELECT l.ref_id FROM match_links l
                      WHERE l.group_id = g.id AND l.side = 'ledger' ORDER BY l.ref_id),
                g.difference_reason
         FROM match_links b
         JOIN match_groups g ON g.id = b.group_id
         WHERE b.side = 'bank' AND g.state <> 'rejected'
         ORDER BY b.ref_id, g.created_at DESC",
    )
    .fetch_all(&pool)
    .await?;
    let predicted: BTreeMap<String, Predicted> = rows
        .into_iter()
        .map(|(bank, layer, state, docs, tag)| {
            (
                bank,
                Predicted {
                    layer,
                    state,
                    docs: docs.into_iter().collect(),
                    tag,
                },
            )
        })
        .collect();

    let (pending,): (i64,) =
        sqlx::query_as("SELECT count(*) FROM bank_lines WHERE status = 'unmatched'")
            .fetch_one(&pool)
            .await?;
    if pending > 0 {
        println!("warning: {pending} bank lines not processed yet; scores are partial\n");
    }

    let by_case = score(&truth, &predicted);
    println!(
        "{:<16} {:>6} {:>8} {:>8} {:>8} {:>8} {:>7} {:>9} {:>10} {:>8}",
        "case_type",
        "lines",
        "auto ok",
        "auto ✗",
        "sugg ok",
        "sugg ✗",
        "open",
        "no-match",
        "precision",
        "recall"
    );
    let mut total = Row::default();
    for (case, r) in &by_case {
        total.add(r);
        let expected = if case == "unrelated" { 0 } else { r.lines };
        println!(
            "{:<16} {:>6} {:>8} {:>8} {:>8} {:>8} {:>7} {:>9} {:>10} {:>8}",
            case,
            r.lines,
            r.auto_ok,
            r.auto_wrong,
            r.suggested_ok,
            r.suggested_wrong,
            r.open,
            format!("{}/{}", r.no_match_ok, r.no_match_wrong),
            pct(r.correct(), r.proposed()),
            pct(r.correct(), expected)
        );
    }
    let linkable = total.lines - by_case.get("unrelated").map_or(0, |r| r.lines);
    println!(
        "{:<16} {:>6} {:>8} {:>8} {:>8} {:>8} {:>7} {:>9} {:>10} {:>8}",
        "TOTAL",
        total.lines,
        total.auto_ok,
        total.auto_wrong,
        total.suggested_ok,
        total.suggested_wrong,
        total.open,
        format!("{}/{}", total.no_match_ok, total.no_match_wrong),
        pct(total.correct(), total.proposed()),
        pct(total.correct(), linkable)
    );
    println!(
        "\nauto-accepted (Layer 1) precision: {}   suggestions (Layer 2) precision: {}",
        pct(total.auto_ok, total.auto_ok + total.auto_wrong),
        pct(
            total.suggested_ok,
            total.suggested_ok + total.suggested_wrong
        )
    );
    println!("precision = correct / proposed; recall = correct / lines that pay invoices.");
    println!("no-match = Layer 3 said the line pays no invoice: right/wrong.");

    // Per-layer view and what Layer 3 cost.
    let mut layers: BTreeMap<i16, (usize, usize)> = BTreeMap::new();
    for t in &truth {
        if let Some(p) = predicted.get(&t.bank_ref) {
            let e = layers.entry(p.layer).or_default();
            e.0 += 1;
            if p.docs == t.docs() {
                e.1 += 1;
            }
        }
    }
    println!(
        "
by layer (answers / right):"
    );
    for (layer, (n, ok)) in &layers {
        println!("  layer {layer}: {n} / {ok} ({})", pct(*ok, *n));
    }
    let (calls, input, output, latency): (i64, i64, i64, i64) = sqlx::query_as(
        "SELECT count(*), COALESCE(sum(input_tokens), 0)::bigint,
                COALESCE(sum(output_tokens), 0)::bigint, COALESCE(sum(latency_ms), 0)::bigint
         FROM llm_calls",
    )
    .fetch_one(&pool)
    .await?;
    if calls > 0 {
        println!(
            "layer 3 cost: {calls} API calls, {input} input + {output} output tokens, {:.0}s total latency",
            latency as f64 / 1000.0 // money-check: ok (seconds, not money)
        );
    }

    // Every wrong proposal, so mistakes can be investigated without anyone
    // else opening the ground truth file.
    let wrong: Vec<_> = truth
        .iter()
        .filter_map(|t| {
            let p = predicted.get(&t.bank_ref)?;
            (p.docs != t.docs()).then_some((t, p))
        })
        .collect();
    if !wrong.is_empty() {
        println!("\nwrong proposals ({}):", wrong.len());
        for (t, p) in wrong {
            println!(
                "  {} [{}] layer {} {}: proposed {:?}, truth {:?}",
                t.bank_ref,
                t.case_type,
                p.layer,
                p.state,
                p.docs,
                t.docs()
            );
        }
    }

    // Right invoices, wrong label on the gap (e.g. a small partial payment
    // tagged as a bank fee).
    let mislabelled: Vec<_> = truth
        .iter()
        .filter_map(|t| {
            let p = predicted.get(&t.bank_ref)?;
            (!t.docs().is_empty() && p.docs == t.docs() && tag_mismatch(&t.case_type, p))
                .then_some((t, p))
        })
        .collect();
    if !mislabelled.is_empty() {
        println!(
            "\nright invoices, wrong difference label ({}):",
            mislabelled.len()
        );
        for (t, p) in mislabelled {
            println!(
                "  {} [{}] layer {}: tagged {:?}",
                t.bank_ref, t.case_type, p.layer, p.tag
            );
        }
    }
    Ok(())
}
