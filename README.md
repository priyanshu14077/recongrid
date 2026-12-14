# recongrid

Bank-to-ledger reconciliation engine in Rust, with Claude handling the hard leftovers.

## What is this

A company keeps two records of the same money:

- **The ledger**: invoices it expects customers to pay (built from Kaggle's payment-date dataset).
- **The bank statement**: what actually arrived. It's messy. Narrations look like
  `NEFT/ACME PVT LT`, amounts arrive minus bank fees, one payment covers three invoices,
  customers pay part of an invoice, and some lines have nothing to do with any invoice.

recongrid links every bank line to the right invoice(s) and explains anything it can't link.
Deterministic matchers run first: exact rules, then fuzzy name, fee and subset-sum rules.
A Claude agent only sees what they leave behind, and it can only *suggest* matches for a
human to review. It never posts them.

Test data comes from `tools/gen_bank.py`, which turns the invoices into a realistic bank
statement and writes `data/ground_truth.csv` so the engine can be scored. Only the `scorer`
crate reads that file.

Everything runs locally in Docker. Demos go out through a Cloudflare quick tunnel; there's
no cloud hosting.

## Architecture

```mermaid
flowchart LR
    K[(Kaggle invoices CSV)] --> G[datagen<br/>tools/gen_bank.py]
    G --> L[data/ledger.csv]
    G --> B[data/bank.csv]
    G --> T[data/ground_truth.csv]

    L --> I[ingest]
    B --> I
    I -- upsert --> PG[(Postgres 16)]
    I -- one job per unmatched bank line<br/>recon.jobs, stable msg id --> N[[NATS JetStream]]

    N --> W1[worker]
    N --> W2[worker]
    W1 & W2 -- L1 exact / L2 fuzzy --> PG
    W1 & W2 -. L3 leftovers .-> C{{Claude API}}
    C -. MatchProposal: suggested .-> W1 & W2

    PG --> GW[gateway :8080<br/>API + status page]
    GW --> CF[cloudflared tunnel]

    T --> S[scorer<br/>precision / recall]
    PG --> S
```

| Path | What it is |
|---|---|
| `crates/core` | Domain types (`Money`, `LedgerEntry`, `BankLine`, …) |
| `services/ingest` | CSV → Postgres upsert, then publishes jobs to NATS |
| `services/worker` | Job consumer (matching arrives in a later step) |
| `services/gateway` | HTTP API: `/healthz`, `/api/stats` |
| `tools/gen_bank.py` | Test-data generator |
| `migrations/` | sqlx migrations, applied automatically on startup |

## Quick start

```sh
make doctor                       # check prerequisites
cp .env.example .env              # then set POSTGRES_PASSWORD (and later ANTHROPIC_API_KEY)
make up                           # postgres, nats, 2 workers, gateway

make raw                          # download the invoice dataset into data/raw/ (see below)
make data                         # generate ledger/bank/ground_truth CSVs
make seed                         # load CSVs into Postgres, publish jobs
make counts                       # DB row counts next to CSV row counts
```
