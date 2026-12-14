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
| `crates/agent/prompts/investigator.md` | System prompt for the Layer 3 Claude investigator |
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
make status                       # bank lines by status, match groups by rule
make score                        # precision/recall per case type vs ground truth
```

## Data source

The ledger comes from the **Payment Date Dataset** on Kaggle
([rajattomar132/payment-date-dataset](https://www.kaggle.com/datasets/rajattomar132/payment-date-dataset)):
one file, `dataset.csv` (~7 MB, 50,000 B2B invoices, HighRadius format). Its columns
include `business_code`, `cust_number`, `name_customer`, `clear_date`, `doc_id`,
`posting_date`, `due_in_date`, `invoice_currency` (USD/CAD) and `total_open_amount`.
About 4,800 rows have no `clear_date` (still open).

One-time setup:

1. Install the CLI: `pipx install kaggle` (or `python3 -m pip install --user kaggle`).
2. Create an API token at <https://www.kaggle.com/settings> → *API* → *Create New Token*.
   Save the downloaded `kaggle.json` to `~/.kaggle/kaggle.json` and run
   `chmod 600 ~/.kaggle/kaggle.json`.
3. Open the dataset page once while logged in (some datasets need you to accept terms).

Then `make raw` runs
`kaggle datasets download -d rajattomar132/payment-date-dataset -p data/raw --unzip`,
which leaves `data/raw/dataset.csv`. Without the CLI, use the page's **Download** button
and unzip the file into `data/raw/`.

`data/raw/` and all generated CSVs are gitignored. The dataset stays on your machine.

`make data` defaults match this dataset (`INPUT=data/raw/dataset.csv`,
`AMOUNT_COL=total_open_amount`). For another file, pass different column names, e.g.
`GEN_ARGS="--customer-name-col customer --due-date-col due"`. A wrong column name prints
the available ones. The generator won't overwrite existing outputs unless
you pass `FORCE=1`, and the same `--seed` always produces the same files.

Other targets: `make psql` (or `make psql Q='select …'`), `make logs`, `make tunnel`,
`make down` (keeps volumes), `make check` (fmt, clippy, tests).

All ports bind to `127.0.0.1`: Postgres 5432, NATS 4222, NATS monitoring 8222,
gateway 8080.
