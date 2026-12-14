-- Layer 3 (Claude investigator) support.

-- Tie each LLM call to the bank line it was for, even before a group exists
-- (calls are logged as they happen; group_id is filled in when the proposal
-- is stored). stop_reason shows refusals and truncations (CLAUDE.md rules 6, 9).
ALTER TABLE llm_calls ADD COLUMN bank_ref TEXT;
ALTER TABLE llm_calls ADD COLUMN stop_reason TEXT;
CREATE INDEX llm_calls_bank_ref_idx ON llm_calls (bank_ref);

-- A Layer 3 "no_match" answer is a group with only the bank link: it explains
-- the line instead of matching it. It never balances against invoices, so it
-- must carry no difference.
ALTER TABLE match_groups ADD CONSTRAINT match_groups_no_match_has_no_difference
    CHECK (case_type <> 'no_match' OR (difference = 0 AND difference_reason IS NULL));
