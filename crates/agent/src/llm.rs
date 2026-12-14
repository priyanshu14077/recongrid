//! Minimal Claude Messages API client over raw HTTP (there is no official Rust SDK).
//!
//! Credentials come only from the environment (CLAUDE.md rule 8) and are never
//! logged: `AnthropicClient` has a hand-written `Debug` that omits the key.

use std::future::Future;
use std::time::{Duration, Instant};

use anyhow::{bail, Context, Result};
use serde::Deserialize;
use serde_json::Value;

pub const API_VERSION: &str = "2026-10-21";
pub const DEFAULT_MODEL: &str = "claude-haiku-5-5";
const DEFAULT_BASE_URL: &str = "https://api.anthropic.com";
const MAX_ATTEMPTS: u32 = 4;

#[derive(Debug, Clone, Default, Deserialize, PartialEq, Eq)]
pub struct Usage {
    pub input_tokens: u32,
    pub output_tokens: u32,
    #[serde(default)]
    pub cache_read_input_tokens: Option<u32>,
    #[serde(default)]
    pub cache_creation_input_tokens: Option<u32>,
}

/// The parts of a Messages API response the loop needs. Content blocks stay
/// as raw JSON so they can be sent back unchanged (thinking blocks included).
#[derive(Debug, Clone, Deserialize)]
pub struct MessageResponse {
    pub model: String,
    pub content: Vec<Value>,
    pub stop_reason: Option<String>,
    pub usage: Usage,
}

/// One timed API call, for the `llm_calls` table (CLAUDE.md rule 9).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CallRecord {
    pub model: String,
    pub input_tokens: u32,
    pub output_tokens: u32,
    pub latency_ms: u32,
    pub stop_reason: Option<String>,
}

/// Something that can answer a Messages API request. The real client talks
/// HTTP; tests use a scripted fake.
pub trait Llm: Sync {
    fn model(&self) -> &str;
    fn send(&self, body: &Value) -> impl Future<Output = Result<MessageResponse>> + Send;
}

pub struct AnthropicClient {
    http: reqwest::Client,
    api_key: String,
    model: String,
    base_url: String,
}

impl std::fmt::Debug for AnthropicClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AnthropicClient")
            .field("model", &self.model)
            .field("base_url", &self.base_url)
            .finish_non_exhaustive()
    }
}

impl AnthropicClient {
    /// `Ok(None)` when `ANTHROPIC_API_KEY` is unset: Layer 3 is then disabled
    /// and lines wait in `needs_agent`.
    pub fn from_env() -> Result<Option<Self>> {
        let Ok(api_key) = std::env::var("ANTHROPIC_API_KEY") else {
            return Ok(None);
        };
        if api_key.trim().is_empty() {
            return Ok(None);
        }
        let model = std::env::var("ANTHROPIC_MODEL")
            .ok()
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_MODEL.to_owned());
        let base_url = std::env::var("ANTHROPIC_BASE_URL")
            .ok()
            .filter(|u| !u.trim().is_empty())
            .unwrap_or_else(|| DEFAULT_BASE_URL.to_owned());
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(120))
            .build()
            .context("building HTTP client")?;
        Ok(Some(Self {
            http,
            api_key,
            model,
            base_url,
        }))
    }
}

impl Llm for AnthropicClient {
    fn model(&self) -> &str {
        &self.model
    }

    async fn send(&self, body: &Value) -> Result<MessageResponse> {
        let url = format!("{}/v1/messages", self.base_url.trim_end_matches('/'));
        let mut attempt = 0;
        loop {
            attempt += 1;
            let resp = self
                .http
                .post(&url)
                .header("x-api-key", &self.api_key)
                .header("anthropic-version", API_VERSION)
                .json(body)
                .send()
                .await;
            let resp = match resp {
                Ok(r) => r,
                Err(e) if attempt < MAX_ATTEMPTS && (e.is_timeout() || e.is_connect()) => {
                    tokio::time::sleep(backoff(attempt, None)).await;
                    continue;
                }
                Err(e) => return Err(e).context("calling the Messages API"),
            };
            let status = resp.status();
            if status.is_success() {
                return resp.json().await.context("decoding Messages API response");
            }
            // 429 rate limit, 529 overloaded, 5xx: retry with backoff.
            let retryable =
                status.as_u16() == 429 || status.as_u16() == 529 || status.is_server_error();
            if retryable && attempt < MAX_ATTEMPTS {
                let after = resp
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok());
                tokio::time::sleep(backoff(attempt, after)).await;
                continue;
            }
            let text = resp.text().await.unwrap_or_default();
            bail!("Messages API returned {status}: {}", truncate(&text, 500));
        }
    }
}

fn backoff(attempt: u32, retry_after_secs: Option<u64>) -> Duration {
    retry_after_secs
        .map(Duration::from_secs)
        .unwrap_or_else(|| Duration::from_millis(500 * 2u64.pow(attempt)))
        .min(Duration::from_secs(30))
}

fn truncate(s: &str, n: usize) -> &str {
    match s.char_indices().nth(n) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

/// Send one request and time it.
pub async fn timed_send<L: Llm>(llm: &L, body: &Value) -> Result<(MessageResponse, CallRecord)> {
    let start = Instant::now();
    let resp = llm.send(body).await?;
    let record = CallRecord {
        model: resp.model.clone(),
        input_tokens: resp.usage.input_tokens
            + resp.usage.cache_read_input_tokens.unwrap_or(0)
            + resp.usage.cache_creation_input_tokens.unwrap_or(0),
        output_tokens: resp.usage.output_tokens,
        latency_ms: u32::try_from(start.elapsed().as_millis()).unwrap_or(u32::MAX),
        stop_reason: resp.stop_reason.clone(),
    };
    Ok((resp, record))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_tool_use_response() {
        let raw = r#"{"id":"msg_1","type":"message","role":"assistant","model":"claude-haiku-5-5",
            "content":[{"type":"thinking","thinking":"","signature":"s"},
                       {"type":"tool_use","id":"toolu_1","name":"search_invoices","input":{"name_hint":"ACME"}}],
            "stop_reason":"tool_use","usage":{"input_tokens":120,"output_tokens":30,"cache_read_input_tokens":900}}"#;
        let r: MessageResponse = serde_json::from_str(raw).unwrap();
        assert_eq!(r.stop_reason.as_deref(), Some("tool_use"));
        assert_eq!(r.content.len(), 2);
        assert_eq!(r.usage.cache_read_input_tokens, Some(900));
    }

    #[test]
    fn debug_output_never_contains_the_key() {
        let c = AnthropicClient {
            http: reqwest::Client::new(),
            api_key: "sk-secret-value".into(),
            model: DEFAULT_MODEL.into(),
            base_url: DEFAULT_BASE_URL.into(),
        };
        assert!(!format!("{c:?}").contains("sk-secret-value"));
    }

    #[test]
    fn backoff_honours_retry_after_and_caps() {
        assert_eq!(backoff(1, Some(3)), Duration::from_secs(3));
        assert_eq!(backoff(1, Some(999)), Duration::from_secs(30));
        assert_eq!(backoff(2, None), Duration::from_millis(2000));
    }
}
