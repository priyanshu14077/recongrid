//! Layer 3: a Claude investigator for the bank lines Layers 1-2 left behind.
//!
//! It proposes; it never posts (CLAUDE.md rule 4). Callers store a validated
//! proposal as a `suggested` group for a human to accept or reject.

pub mod llm;
pub mod proposal;
pub mod tools;
