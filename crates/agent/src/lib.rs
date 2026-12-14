//! Layer 3: a Claude investigator for the bank lines Layers 1-2 left behind.
//!
//! It proposes; it never posts (CLAUDE.md rule 4). Callers store a validated
//! proposal as a `suggested` group for a human to accept or reject.

pub mod investigate;
pub mod llm;
pub mod proposal;
pub mod tools;

/// The investigator prompt, word for word as written by the project owner.
pub const SYSTEM_PROMPT: &str = include_str!("../prompts/investigator.md");
/// Corrections for this dataset (currency, fee size, prefixes, output details).
pub const DATASET_NOTES: &str = include_str!("../prompts/dataset_notes.md");

pub use investigate::{investigate, CallLog, Config, Investigation, LineFacts, Verdict};
pub use llm::{AnthropicClient, CallRecord, Llm};
pub use tools::PgTools;
