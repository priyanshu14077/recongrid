//! The tool-use loop for one bank line.
//!
//! request -> (tool_use -> run tools -> tool_result)* -> final JSON -> validate.
//! An invalid answer is sent back once or twice with the checker's reason; if
//! it still fails, the line stays with a human. Every API call is handed to
//! `CallLog` as soon as it returns (CLAUDE.md rule 9), so a crash mid-loop
//! still leaves a record of what was spent.

use std::collections::HashMap;
use std::future::Future;

use anyhow::Result;
use chrono::NaiveDate;
use rust_decimal::Decimal;
use serde_json::{json, Value};

use crate::llm::{timed_send, CallRecord, Llm};
use crate::proposal::{self, Facts, Validated};
use crate::tools::{self, ToolBackend};

#[derive(Debug, Clone)]
pub struct Config {
    /// API round trips per line, including repairs.
    pub max_turns: usize,
    pub max_tokens: u32,
    /// Largest gap the agent may tag as `bank_fee`.
    pub max_bank_fee: Decimal,
    /// Times an invalid answer is sent back for a fix.
    pub max_repairs: usize,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            max_turns: 10,
            max_tokens: 16_000,
            max_bank_fee: Decimal::new(2500, 2),
            max_repairs: 2,
        }
    }
}

/// The bank line under investigation, plus what Layers 1-2 said about it.
#[derive(Debug, Clone)]
pub struct LineFacts {
    pub bank_ref: String,
    pub value_date: NaiveDate,
    pub narration: String,
    pub amount: Decimal,
    pub currency: String,
    pub prior: Value,
}

/// Records each API call as it happens; returns the stored row id.
pub trait CallLog: Sync {
    fn record(&self, bank_ref: &str, call: &CallRecord)
        -> impl Future<Output = Result<i64>> + Send;
}

#[derive(Debug, Clone)]
pub struct ToolCall {
    pub result_id: String,
    pub name: String,
    pub input: Value,
    pub error: Option<String>,
    pub rows: usize,
}

#[derive(Debug, Clone)]
pub enum Verdict {
    Proposal(Validated),
    /// The model never produced an admissible answer.
    Failed(String),
}

#[derive(Debug, Clone)]
pub struct Investigation {
    pub verdict: Verdict,
    pub calls: Vec<CallRecord>,
    pub call_ids: Vec<i64>,
    pub tool_calls: Vec<ToolCall>,
    /// The last answer text, kept for the audit trail.
    pub final_text: Option<String>,
}

impl Investigation {
    pub fn input_tokens(&self) -> u64 {
        self.calls.iter().map(|c| u64::from(c.input_tokens)).sum()
    }
    pub fn output_tokens(&self) -> u64 {
        self.calls.iter().map(|c| u64::from(c.output_tokens)).sum()
    }
}

pub fn system_blocks() -> Value {
    json!([
        {"type": "text", "text": crate::SYSTEM_PROMPT},
        // Cache breakpoint after the stable prefix (tools + both system blocks).
        {"type": "text", "text": crate::DATASET_NOTES, "cache_control": {"type": "ephemeral"}}
    ])
}

fn opening_message(line: &LineFacts) -> String {
    let facts = json!({
        "bank_ref": line.bank_ref,
        "value_date": line.value_date,
        "narration": line.narration,
        "amount": line.amount.to_string(),
        "currency": line.currency,
        "layers_1_2": line.prior,
    });
    format!(
        "Investigate this bank line. Use the tools, then answer with the JSON only.\n\n{}",
        serde_json::to_string_pretty(&facts).unwrap_or_default()
    )
}

fn text_of(content: &[Value]) -> String {
    content
        .iter()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

pub async fn investigate<L: Llm, B: ToolBackend, C: CallLog>(
    llm: &L,
    backend: &B,
    log: &C,
    line: &LineFacts,
    cfg: &Config,
) -> Result<Investigation> {
    let mut messages = vec![json!({"role": "user", "content": opening_message(line)})];
    let mut seen: HashMap<String, Decimal> = HashMap::new();
    let mut out = Investigation {
        verdict: Verdict::Failed("no answer".into()),
        calls: Vec::new(),
        call_ids: Vec::new(),
        tool_calls: Vec::new(),
        final_text: None,
    };
    let mut repairs = 0;

    for turn in 0..cfg.max_turns {
        let last_turn = turn + 1 == cfg.max_turns;
        let mut body = json!({
            "model": llm.model(),
            "max_tokens": cfg.max_tokens,
            "system": system_blocks(),
            "tools": tools::definitions(),
            "messages": messages,
        });
        if last_turn {
            // Out of budget: no more tool calls, answer with what you have.
            body["tool_choice"] = json!({"type": "none"});
        }
        let (resp, call) = timed_send(llm, &body).await?;
        out.call_ids.push(log.record(&line.bank_ref, &call).await?);
        out.calls.push(call);

        match resp.stop_reason.as_deref() {
            Some("tool_use") => {
                let mut results = Vec::new();
                for block in resp.content.iter().filter(|b| b["type"] == "tool_use") {
                    let id = block["id"].as_str().unwrap_or_default().to_owned();
                    let name = block["name"].as_str().unwrap_or_default().to_owned();
                    let input = block["input"].clone();
                    let result_id = format!("T{}", out.tool_calls.len() + 1);
                    let run =
                        tools::run_tool(backend, &line.currency, &name, &input, &result_id).await;
                    let (content, is_error, error, rows) = match run {
                        Ok(o) => {
                            tools::remember(&mut seen, &o);
                            let rows = o.content["count"].as_u64().unwrap_or(0) as usize;
                            (o.content.to_string(), false, None, rows)
                        }
                        Err(e) => (format!("error: {e}"), true, Some(e.to_string()), 0),
                    };
                    out.tool_calls.push(ToolCall {
                        result_id,
                        name,
                        input,
                        error,
                        rows,
                    });
                    results.push(json!({
                        "type": "tool_result", "tool_use_id": id,
                        "content": content, "is_error": is_error,
                    }));
                }
                // Assistant content goes back unchanged (thinking blocks included);
                // all tool results go in one user message.
                messages.push(json!({"role": "assistant", "content": resp.content}));
                messages.push(json!({"role": "user", "content": results}));
            }
            Some("end_turn") | Some("stop_sequence") => {
                let text = text_of(&resp.content);
                out.final_text = Some(text.clone());
                let facts = Facts {
                    bank_ref: &line.bank_ref,
                    bank_amount: line.amount,
                    seen_invoices: &seen,
                    max_bank_fee: cfg.max_bank_fee,
                };
                let checked =
                    proposal::parse(&text).and_then(|raw| proposal::validate(&raw, &facts));
                match checked {
                    Ok(v) => {
                        out.verdict = Verdict::Proposal(v);
                        return Ok(out);
                    }
                    Err(why) if repairs < cfg.max_repairs && !last_turn => {
                        repairs += 1;
                        messages.push(json!({"role": "assistant", "content": resp.content}));
                        messages.push(json!({"role": "user", "content": format!(
                            "Your answer was rejected by the checker: {why}. \
                             Fix it (use the tools if you need more evidence) and reply with the JSON only."
                        )}));
                    }
                    Err(why) => {
                        out.verdict = Verdict::Failed(format!("invalid answer: {why}"));
                        return Ok(out);
                    }
                }
            }
            other => {
                // max_tokens, refusal, pause_turn, ...: stop and leave it to a human.
                out.verdict = Verdict::Failed(format!("stopped with stop_reason {other:?}"));
                return Ok(out);
            }
        }
    }
    out.verdict = Verdict::Failed(format!(
        "no admissible answer within {} turns",
        cfg.max_turns
    ));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::MessageResponse;
    use crate::tools::{BankLineView, InvoiceQuery, InvoiceView};
    use std::sync::Mutex;

    fn d(s: &str) -> Decimal {
        s.parse().unwrap()
    }

    /// Replays canned responses and keeps every request body it was sent.
    struct Scripted {
        replies: Mutex<Vec<Value>>,
        requests: Mutex<Vec<Value>>,
    }

    impl Scripted {
        fn new(replies: Vec<Value>) -> Self {
            Self {
                replies: Mutex::new(replies.into_iter().rev().collect()),
                requests: Mutex::new(Vec::new()),
            }
        }
    }

    impl Llm for Scripted {
        fn model(&self) -> &str {
            "test-model"
        }
        async fn send(&self, body: &Value) -> Result<MessageResponse> {
            self.requests.lock().unwrap().push(body.clone());
            let next = self.replies.lock().unwrap().pop().expect("script ran out");
            Ok(serde_json::from_value(next)?)
        }
    }

    fn reply(stop: &str, content: Value) -> Value {
        json!({"model": "test-model", "content": content, "stop_reason": stop,
               "usage": {"input_tokens": 100, "output_tokens": 20}})
    }

    struct FakeDb;

    fn invoice(doc: &str, amount: &str) -> InvoiceView {
        InvoiceView {
            doc_id: doc.into(),
            customer_id: "C1".into(),
            customer_name: "WAL-MAR corp".into(),
            amount: d(amount),
            currency: "USD".into(),
            posting_date: NaiveDate::from_ymd_opt(2019, 2, 1).unwrap(),
            due_date: NaiveDate::from_ymd_opt(2019, 3, 1).unwrap(),
        }
    }

    impl ToolBackend for FakeDb {
        async fn search_invoices(
            &self,
            currency: &str,
            q: &InvoiceQuery,
        ) -> Result<Vec<InvoiceView>> {
            assert_eq!(currency, "USD");
            Ok(if q.name_hint.as_deref() == Some("WALMAR") {
                vec![invoice("1930523124", "943.12")]
            } else {
                vec![]
            })
        }
        async fn customer_open_items(&self, _: &str, _: &str) -> Result<Vec<InvoiceView>> {
            Ok(vec![
                invoice("1930523124", "943.12"),
                invoice("1930523125", "100.00"),
            ])
        }
        async fn bank_line_context(&self, _: &str) -> Result<Vec<BankLineView>> {
            Ok(vec![])
        }
    }

    struct MemLog(Mutex<Vec<CallRecord>>);

    impl CallLog for MemLog {
        async fn record(&self, _: &str, call: &CallRecord) -> Result<i64> {
            let mut v = self.0.lock().unwrap();
            v.push(call.clone());
            Ok(v.len() as i64)
        }
    }

    fn line(amount: &str) -> LineFacts {
        LineFacts {
            bank_ref: "BNK-000833".into(),
            value_date: NaiveDate::from_ymd_opt(2019, 3, 3).unwrap(),
            narration: "NEFT/WAL-MAR CORP INV 1930523124".into(),
            amount: d(amount),
            currency: "USD".into(),
            prior: json!({"reason": "no_match"}),
        }
    }

    fn tool_use(id: &str, name: &str, input: Value) -> Value {
        json!([{"type": "thinking", "thinking": "", "signature": "sig"},
               {"type": "tool_use", "id": id, "name": name, "input": input}])
    }

    fn answer(json_text: &str) -> Value {
        json!([{"type": "text", "text": json_text}])
    }

    #[tokio::test]
    async fn runs_tools_then_accepts_a_valid_partial_payment() {
        let llm = Scripted::new(vec![
            reply(
                "tool_use",
                tool_use(
                    "toolu_1",
                    "search_invoices",
                    json!({"name_hint": "wal-mar"}),
                ),
            ),
            reply(
                "end_turn",
                answer(
                    r#"{"bank_ref":"BNK-000833","case_type":"partial_payment",
                "ledger_doc_ids":["1930523124"],"difference":"471.56","difference_reason":"partial_payment",
                "confidence":0.85,"reasoning":"Quoted invoice, half paid.","evidence":["T1"],"alternatives":[]}"#,
                ),
            ),
        ]);
        let log = MemLog(Mutex::new(vec![]));
        let inv = investigate(&llm, &FakeDb, &log, &line("471.56"), &Config::default())
            .await
            .unwrap();
        let Verdict::Proposal(p) = &inv.verdict else {
            panic!("{:?}", inv.verdict)
        };
        assert_eq!(p.doc_ids, ["1930523124"]);
        assert_eq!(p.difference, d("471.56"));
        assert_eq!(inv.calls.len(), 2);
        assert_eq!(log.0.lock().unwrap().len(), 2, "every call is logged");
        assert_eq!(inv.input_tokens(), 200);

        // The second request echoes the assistant turn unchanged (thinking block
        // included) and returns the tool result in one user message.
        let reqs = llm.requests.lock().unwrap();
        let msgs = reqs[1]["messages"].as_array().unwrap();
        assert_eq!(msgs[1]["content"][0]["type"], "thinking");
        assert_eq!(msgs[2]["content"][0]["type"], "tool_result");
        assert_eq!(msgs[2]["content"][0]["tool_use_id"], "toolu_1");
        assert!(msgs[2]["content"][0]["content"]
            .as_str()
            .unwrap()
            .contains("1930523124"));
    }

    #[tokio::test]
    async fn sends_an_invented_invoice_back_and_accepts_the_repair() {
        let llm = Scripted::new(vec![
            // Answers without looking anything up: the id was never seen.
            reply(
                "end_turn",
                answer(
                    r#"{"bank_ref":"BNK-000833","case_type":"clean",
                "ledger_doc_ids":["1930523124"],"difference":"0.00","confidence":0.95}"#,
                ),
            ),
            reply(
                "tool_use",
                tool_use(
                    "toolu_2",
                    "get_customer_open_items",
                    json!({"customer_id": "C1"}),
                ),
            ),
            reply(
                "end_turn",
                answer(
                    r#"{"bank_ref":"BNK-000833","case_type":"clean",
                "ledger_doc_ids":["1930523124"],"difference":"0.00","difference_reason":null,"confidence":0.92}"#,
                ),
            ),
        ]);
        let log = MemLog(Mutex::new(vec![]));
        let inv = investigate(&llm, &FakeDb, &log, &line("943.12"), &Config::default())
            .await
            .unwrap();
        assert!(
            matches!(inv.verdict, Verdict::Proposal(_)),
            "{:?}",
            inv.verdict
        );
        let reqs = llm.requests.lock().unwrap();
        let feedback = reqs[1]["messages"][2]["content"].as_str().unwrap();
        assert!(feedback.contains("never invent"), "{feedback}");
    }

    #[tokio::test]
    async fn gives_up_after_repairs_and_on_refusal() {
        let bad = r#"{"bank_ref":"BNK-000833","case_type":"clean","ledger_doc_ids":["42"],"difference":"0","confidence":0.9}"#;
        let llm = Scripted::new(vec![
            reply("end_turn", answer(bad)),
            reply("end_turn", answer(bad)),
            reply("end_turn", answer(bad)),
        ]);
        let log = MemLog(Mutex::new(vec![]));
        let inv = investigate(&llm, &FakeDb, &log, &line("943.12"), &Config::default())
            .await
            .unwrap();
        assert!(matches!(&inv.verdict, Verdict::Failed(m) if m.contains("invalid answer")));
        assert_eq!(inv.calls.len(), 3);

        let llm = Scripted::new(vec![reply("refusal", json!([]))]);
        let inv = investigate(&llm, &FakeDb, &log, &line("943.12"), &Config::default())
            .await
            .unwrap();
        assert!(matches!(&inv.verdict, Verdict::Failed(m) if m.contains("refusal")));
    }

    #[tokio::test]
    async fn last_turn_forbids_more_tool_calls() {
        let cfg = Config {
            max_turns: 2,
            ..Config::default()
        };
        let llm = Scripted::new(vec![
            reply(
                "tool_use",
                tool_use("toolu_1", "search_invoices", json!({"name_hint": "zzz"})),
            ),
            reply(
                "end_turn",
                answer(
                    r#"{"bank_ref":"BNK-000833","case_type":"no_match","ledger_doc_ids":[],
                "difference":"0.00","difference_reason":null,"confidence":0.3,"classification":"unknown"}"#,
                ),
            ),
        ]);
        let log = MemLog(Mutex::new(vec![]));
        let inv = investigate(&llm, &FakeDb, &log, &line("12.00"), &cfg)
            .await
            .unwrap();
        assert!(matches!(inv.verdict, Verdict::Proposal(_)));
        let reqs = llm.requests.lock().unwrap();
        assert!(reqs[0].get("tool_choice").is_none());
        assert_eq!(reqs[1]["tool_choice"]["type"], "none");
    }

    #[tokio::test]
    async fn tool_errors_go_back_to_the_model_as_is_error() {
        let llm = Scripted::new(vec![
            reply(
                "tool_use",
                tool_use("toolu_1", "search_invoices", json!({})),
            ),
            reply(
                "end_turn",
                answer(r#"{"bank_ref":"BNK-000833","case_type":"no_match","confidence":0.2}"#),
            ),
        ]);
        let log = MemLog(Mutex::new(vec![]));
        let inv = investigate(&llm, &FakeDb, &log, &line("12.00"), &Config::default())
            .await
            .unwrap();
        assert!(inv.tool_calls[0].error.is_some());
        let reqs = llm.requests.lock().unwrap();
        assert_eq!(reqs[1]["messages"][2]["content"][0]["is_error"], true);
    }
}
