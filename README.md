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
    W1 & W2 -- needs_agent<br/>recon.agent --> N
    W1 & W2 -. L3 tool-use loop .-> C{{Claude API}}
    C -. proposal, checked, stored as suggested .-> PG

    PG --> GW[gateway :8080<br/>API + status page]
    GW --> CF[cloudflared tunnel]

    T --> S[scorer<br/>precision / recall]
    PG --> S
```

| Path | What it is |
|---|---|
| `crates/core` | Domain types (`Money`, `LedgerEntry`, `BankLine`, …) |
| `services/ingest` | CSV → Postgres upsert, then publishes jobs to NATS |
| `crates/matcher` | Layer 1 (exact) and Layer 2 (fuzzy name, bank fee, subset-sum) rules; pure functions |
| `crates/agent` | Layer 3: Claude tool-use loop, its three tools, and the proposal checker |
| `crates/agent/prompts/` | Investigator system prompt, plus dataset notes appended after it |
| `crates/scorer` | Precision/recall per case type; the only code that reads the ground truth |
| `services/worker` | Consumes `recon.jobs` (Layers 1-2) and `recon.agent` (Layer 3) |
| `services/gateway` | HTTP API: `/healthz`, `/api/stats`, `/api/suggestions?layer=3&limit=50` (review queue, lowest confidence first) |
| `web/` | Frontend: scroll hero, live console, review queue (React, Vite, Tailwind, framer-motion) |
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

### Layer 3 (Claude)

Lines that Layers 1-2 can't settle go to `needs_agent` and get a job on
`recon.agent`. Workers run the agent only when `ANTHROPIC_API_KEY` is set in
`.env` (model: `ANTHROPIC_MODEL`, default `claude-haiku-5-5`). Until then the
jobs wait in the stream.

```sh
# after adding the API key to .env:
make up                           # restart workers with the key
make agent                        # queue jobs for lines already in needs_agent
make cost                         # API calls, tokens, agent outcomes
make score                        # now includes Layer 3 and its cost
```

The agent never auto-posts. Each answer is checked before it is stored:
- every invoice id must have come back from one of its tool calls;
- the invoices must balance the bank amount, or the gap must be tagged
  `bank_fee` (at most 25.00) or `partial_payment`.

An answer that fails these checks goes back to the model with the reason, at
most twice. Valid answers become `suggested` Layer 3 groups. A `no_match`
answer is a group with only the bank line in it. Every API call is logged to
`llm_calls`; each outcome (`agent_suggested`, `agent_failed`, `agent_conflict`)
goes to `audit_log` with its tool calls and token counts.

## Data source

The ledger comes from the **Payment Date Dataset** on Kaggle
([rajattomar132/payment-date-dataset](https://www.kaggle.com/datasets/rajattomar132/payment-date-dataset)):
one file, `dataset.csv` (~7 MB, 50,000 B2B invoices, HighRadius format). Its columns
include `business_code`, `cust_number`, `name_customer`, `clear_date`, `doc_id`,
`posting_date`, `due_in_date`, `invoice_currency` (USD/CAD) and `total_open_amount`.
Exactly 10,000 rows have no `clear_date` (`isOpen=1`, still unpaid), and 1,161 rows
are exact duplicates that the generator skips.

One-time setup:

1. Install the CLI: `pipx install kaggle` (or `python3 -m pip install --user kaggle`).
   Logging in with an API token needs version 1.8 or later; `kaggle auth login` needs 2.1.1 or later.
2. Log in with `kaggle auth login` (browser flow). Alternatively, generate an API token at
   <https://www.kaggle.com/settings/api> and save it to `~/.kaggle/access_token`
   (`chmod 600`), or export it as `KAGGLE_API_TOKEN`. A legacy `~/.kaggle/kaggle.json`
   also works.
3. Open the dataset page once while logged in (some datasets need you to accept terms).
4. Check the login with `make kaggle-check`, which lists the dataset's files.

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

### Frontend

`web/` is a React + TypeScript page (Vite, Tailwind, framer-motion, shadcn layout) that
explains the pipeline and shows it live:

- an opening scroll film (`src/components/ui/stone-house-scroll-hero.tsx`, adapted from a
  21st.dev component; its video and sound stream from the 21st.dev CDN) carrying
  recongrid's copy, under a fixed navbar with the logo;
- a scroll story (`src/components/ui/recon-scroll-hero.tsx`): six illustrative bank
  lines arrive, form a statement and are linked to invoices by Layer 1, Layer 2 and the
  Claude agent until a person accepts the last suggestion;
- a console that polls `/api/stats`, and a review queue from `/api/suggestions`.

Accept and reject are disabled until the gateway has review endpoints. Under
`prefers-reduced-motion` the hero shows its finished frame without pinning.

```sh
make web                          # http://127.0.0.1:5173, proxies /api to 127.0.0.1:8080
make web-build                    # typecheck and build into web/dist
```

It runs on localhost only. Set `GATEWAY_URL` to point the proxy elsewhere. All colours,
fonts, spacing and motion values live in `web/src/styles/tokens.css`. UI components go in
`web/src/components/ui` (shadcn's default path, set in `web/components.json`), so
`npx shadcn add <component>` drops them where the app expects.

Other targets: `make psql` (or `make psql Q='select …'`), `make logs`, `make tunnel`,
`make down` (keeps volumes), `make check` (fmt, clippy, tests).

All ports bind to `127.0.0.1`: Postgres 5432, NATS 4222, NATS monitoring 8222,
gateway 8080.
