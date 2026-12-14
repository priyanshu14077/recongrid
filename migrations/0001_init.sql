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

CREATE TABLE match_groups (
    id                UUID          PRIMARY KEY DEFAULT gen_random_uuid(),
    layer             SMALLINT      NOT NULL CHECK (layer BETWEEN 1 AND 3),
    rule              TEXT          NOT NULL,
    case_type         TEXT          NOT NULL,
    confidence        NUMERIC(4,3)  NOT NULL CHECK (confidence BETWEEN 0 AND 1),
    state             TEXT          NOT NULL CHECK (state IN ('auto','suggested','accepted','rejected')),
    currency          CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    difference        NUMERIC(18,2) NOT NULL DEFAULT 0,
    difference_reason TEXT          CHECK (difference_reason IN ('bank_fee','partial_payment')),
    reasoning         TEXT,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    -- Rule 5: a group balances exactly, or the difference is tagged.
    CONSTRAINT match_groups_balanced_or_tagged
        CHECK (difference = 0 OR difference_reason IS NOT NULL),
    -- Rule 4: only Layer 1 may be auto-accepted.
    CONSTRAINT match_groups_only_layer1_auto
        CHECK (state <> 'auto' OR layer = 1)
);

-- ref_id holds the business key: bank_lines.bank_ref or ledger_entries.doc_id.
CREATE TABLE match_links (
    group_id UUID          NOT NULL REFERENCES match_groups(id) ON DELETE CASCADE,
    side     TEXT          NOT NULL CHECK (side IN ('bank','ledger')),
    ref_id   TEXT          NOT NULL,
    amount   NUMERIC(18,2) NOT NULL,
    currency CHAR(3)       NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    UNIQUE (group_id, side, ref_id)
);

CREATE INDEX match_links_ref_idx ON match_links (side, ref_id);

CREATE TABLE llm_calls (
    id            BIGSERIAL   PRIMARY KEY,
    group_id      UUID        NULL REFERENCES match_groups(id) ON DELETE SET NULL,
    model         TEXT        NOT NULL,
    input_tokens  INTEGER     NOT NULL CHECK (input_tokens >= 0),
    output_tokens INTEGER     NOT NULL CHECK (output_tokens >= 0),
    latency_ms    INTEGER     NOT NULL CHECK (latency_ms >= 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
    id         BIGSERIAL   PRIMARY KEY,
    entity     TEXT        NOT NULL,
    entity_id  TEXT        NOT NULL,
    action     TEXT        NOT NULL,
    payload    JSONB       NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);
