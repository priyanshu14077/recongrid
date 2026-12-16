SHELL   := /bin/bash
COMPOSE := docker compose

# Input for `make data`. Override on the command line, e.g.
#   make data INPUT=data/raw/dataset.csv AMOUNT_COL=total_open_amount GEN_ARGS="--n-invoices 5000"
KAGGLE_DATASET ?= rajattomar132/payment-date-dataset
INPUT      ?= data/raw/dataset.csv
AMOUNT_COL ?= total_open_amount
GEN_ARGS   ?=
FORCE      ?=

.PHONY: help doctor env-check up down data raw seed logs psql counts kaggle-check status score agent cost tunnel check web web-build

help:
	@echo "make doctor   check prerequisites"
	@echo "make up       start postgres, nats, worker x2, gateway"
	@echo "make kaggle-check  verify Kaggle CLI login by listing the dataset's files"
	@echo "make raw      download the Kaggle invoices into data/raw/ (KAGGLE_DATASET=$(KAGGLE_DATASET))"
	@echo "make data     generate data/{ledger,bank,ground_truth}.csv from INPUT (FORCE=1 to overwrite)"
	@echo "make seed     load ledger.csv + bank.csv into Postgres and publish jobs"
	@echo "make counts   DB row counts vs CSV row counts"
	@echo "make status   reconciliation progress (bank lines by status, groups by rule)"
	@echo "make score    precision/recall vs ground truth (scorer container)"
	@echo "make agent    queue Layer 3 jobs for every needs_agent line (needs an API key in .env)"
	@echo "make cost     Layer 3 API calls and tokens so far"
	@echo "make psql     open psql (or run one query: make psql Q='select 1')"
	@echo "make logs     follow service logs"
	@echo "make tunnel   expose the gateway through a Cloudflare quick tunnel"
	@echo "make down     stop everything (volumes are kept)"
	@echo "make check    cargo fmt --check, clippy -D warnings, tests"
	@echo "make web      run the frontend on http://127.0.0.1:5173 (proxies /api to the gateway)"
	@echo "make web-build  typecheck and build the frontend into web/dist"

doctor:
	@scripts/doctor.sh

# Compose needs POSTGRES_* to interpolate the file, from .env or the shell.
env-check:
	@if [ ! -f .env ] && [ -z "$${POSTGRES_PASSWORD:-}" ]; then \
	  echo "No .env found. Run: cp .env.example .env   then set POSTGRES_PASSWORD in it."; exit 1; fi

up: env-check
	$(COMPOSE) up -d --build --wait

down:
	$(COMPOSE) down

kaggle-check:
	@command -v kaggle >/dev/null || { echo "kaggle CLI missing: pipx install kaggle (see README > Data source)"; exit 1; }
	@kaggle --version
	@kaggle datasets files "$(KAGGLE_DATASET)" && echo "Kaggle auth OK: $(KAGGLE_DATASET) is reachable"

raw: kaggle-check
	@command -v kaggle >/dev/null || { echo "kaggle CLI missing: pipx install kaggle (see README > Data source)"; exit 1; }
	mkdir -p data/raw
	kaggle datasets download -d "$(KAGGLE_DATASET)" -p data/raw --unzip
	@ls -l data/raw

data: env-check
	@test -f "$(INPUT)" || { echo "Input $(INPUT) not found. Download it (make raw KAGGLE_DATASET=...) or pass INPUT=path/to.csv"; exit 1; }
	$(COMPOSE) --profile tools run --rm datagen --input "$(INPUT)" --amount-col "$(AMOUNT_COL)" $(if $(FORCE),--force) $(GEN_ARGS)

seed: env-check
	@test -f data/ledger.csv && test -f data/bank.csv || { echo "data/ledger.csv or data/bank.csv missing: run make data first"; exit 1; }
	$(COMPOSE) run --rm --build ingest

logs:
	$(COMPOSE) logs -f --tail=100

# Interactive psql, or a single query with Q=...
psql:
ifeq ($(strip $(Q)),)
	$(COMPOSE) exec postgres sh -c 'exec psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB"'
else
	@$(COMPOSE) exec -T postgres sh -c 'exec psql -U "$$POSTGRES_USER" -d "$$POSTGRES_DB" -c "$$1"' psql "$(Q)"
endif

counts:
	@$(MAKE) --no-print-directory psql Q="SELECT 'ledger_entries' AS table, count(*) AS db_rows FROM ledger_entries UNION ALL SELECT 'bank_lines', count(*) FROM bank_lines"
	@echo "CSV data rows:  ledger.csv=$$(($$(wc -l < data/ledger.csv) - 1))  bank.csv=$$(($$(wc -l < data/bank.csv) - 1))"

status:
	@$(MAKE) --no-print-directory psql Q="SELECT status, count(*) FROM bank_lines GROUP BY 1 ORDER BY 1"
	@$(MAKE) --no-print-directory psql Q="SELECT layer, rule, state, count(*) FROM match_groups GROUP BY 1,2,3 ORDER BY 1,2"

score: env-check
	@$(COMPOSE) run --rm --build scorer

agent: env-check
	@$(COMPOSE) run --rm --build worker enqueue-agent

cost:
	@$(MAKE) --no-print-directory psql Q="SELECT model, count(*) AS calls, sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens, round(avg(latency_ms)) AS avg_ms, count(DISTINCT bank_ref) AS lines FROM llm_calls GROUP BY 1"
	@$(MAKE) --no-print-directory psql Q="SELECT action, count(*) FROM audit_log WHERE action LIKE 'agent_%' GROUP BY 1 ORDER BY 1"

tunnel:
	cloudflared tunnel --url http://localhost:8080

check:
	cargo fmt --all -- --check
	cargo clippy --workspace --all-targets -- -D warnings
	cargo test --workspace

web:
	cd web && npm install && npm run dev

web-build:
	cd web && npm ci && npm run build
