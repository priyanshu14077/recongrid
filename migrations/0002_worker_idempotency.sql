-- Worker support: idempotent writes and an explicit status vocabulary.

-- The job's stable message id. A redelivered job hits this unique key and
-- writes nothing new (CLAUDE.md rule 7).
ALTER TABLE match_groups ADD COLUMN job_id TEXT UNIQUE;

-- bank_lines: unmatched -> matched (Layer 1 auto) | suggested (Layer 2)
--                       | needs_agent (no or ambiguous answer; Layer 3 next)
ALTER TABLE bank_lines ADD CONSTRAINT bank_lines_status_check
    CHECK (status IN ('unmatched', 'matched', 'suggested', 'needs_agent'));

-- ledger_entries: open -> matched (claimed by an auto/accepted group)
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_status_check
    CHECK (status IN ('open', 'matched'));

-- Candidate lookup: open invoices by currency and due date.
CREATE INDEX ledger_entries_open_due_idx
    ON ledger_entries (currency, due_date) WHERE status = 'open';
