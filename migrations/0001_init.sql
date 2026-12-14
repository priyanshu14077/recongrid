-- recongrid initial schema.
-- Money: NUMERIC(18,2) + a currency column on every amount (CLAUDE.md rule 1).
-- Business keys (doc_id, bank_ref) are UNIQUE so ingest can upsert (rule 7).

CREATE TABLE ledger_entries (
    id            BIGSERIAL PRIMARY KEY,
    doc_id        TEXT          NOT NULL UNIQUE,
    customer_id   TEXT          NOT NULL,
    customer_name TEXT          NOT NULL,
    amount        NUMERIC(18,2) NOT NULL,
    currency      CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    posting_date  DATE          NOT NULL,
    due_date      DATE          NOT NULL,
    status        TEXT          NOT NULL DEFAULT 'open',
    created_at    TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE TABLE bank_lines (
    id         BIGSERIAL PRIMARY KEY,
    bank_ref   TEXT          NOT NULL UNIQUE,
    value_date DATE          NOT NULL,
    narration  TEXT          NOT NULL,
    amount     NUMERIC(18,2) NOT NULL,
    currency   CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    status     TEXT          NOT NULL DEFAULT 'unmatched',
    created_at TIMESTAMPTZ   NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ   NOT NULL DEFAULT now()
);

CREATE INDEX bank_lines_status_idx ON bank_lines (status);
CREATE INDEX ledger_entries_status_idx ON ledger_entries (status);

