#!/usr/bin/env bash
# Check local prerequisites. Exits non-zero if a required tool is missing.
set -u

# Rust floor = highest rust-version among our deps (sqlx 0.9 needs 1.94).
# Keep in sync with workspace.package.rust-version in Cargo.toml.
RUST_MIN="1.94.0"

fail=0
ok()   { printf '  \033[32m✔\033[0m %-14s %s\n' "$1" "$2"; }
warn() { printf '  \033[33m!\033[0m %-14s %s\n' "$1" "$2"; }
bad()  { printf '  \033[31m✘\033[0m %-14s %s\n' "$1" "$2"; fail=1; }

# version_ge A B  -> true if A >= B (dotted numeric)
version_ge() { [ "$(printf '%s\n%s\n' "$2" "$1" | sort -t. -k1,1n -k2,2n -k3,3n | head -1)" = "$2" ]; }
first_version() { grep -oE '[0-9]+(\.[0-9]+)+' | head -1; }

echo "recongrid doctor"
echo "required:"

if command -v docker >/dev/null 2>&1; then
  v="$(docker --version | first_version)"
  if docker info >/dev/null 2>&1; then ok docker "$v"; else bad docker "$v installed but the daemon isn't reachable (is Docker Desktop running?)"; fi
else
  bad docker "missing: https://docs.docker.com/get-docker/"
fi

if docker compose version >/dev/null 2>&1; then
  v="$(docker compose version --short 2>/dev/null | first_version)"
  if version_ge "$v" "2.24.0"; then ok "docker compose" "$v"; else bad "docker compose" "$v is too old (need v2.24+ for optional env_file)"; fi
else
  bad "docker compose" "missing: the v2 plugin ('docker compose', not 'docker-compose')"
fi

for t in rustc cargo; do
  if command -v $t >/dev/null 2>&1; then
    v="$($t --version | first_version)"
    if version_ge "$v" "$RUST_MIN"; then ok $t "$v"; else bad $t "$v is older than $RUST_MIN: run 'rustup update stable'"; fi
  else
    bad $t "missing: https://rustup.rs"
  fi
done

if command -v jq >/dev/null 2>&1; then ok jq "$(jq --version | first_version)"; else bad jq "missing: brew install jq / apt install jq"; fi
if command -v python3 >/dev/null 2>&1; then ok python3 "$(python3 --version | first_version)"; else bad python3 "missing"; fi

if command -v kaggle >/dev/null 2>&1; then
  ok kaggle "$(kaggle --version 2>/dev/null | first_version)"
  # Existence check only; credential files are never read. Any of: the API
  # token (env var or ~/.kaggle/access_token, from `kaggle auth login` or the
  # settings page) or the legacy kaggle.json / KAGGLE_USERNAME+KAGGLE_KEY.
  if [ ! -f "$HOME/.kaggle/access_token" ] \
     && [ ! -f "${KAGGLE_CONFIG_DIR:-$HOME/.kaggle}/kaggle.json" ] && [ ! -f "$HOME/.config/kaggle/kaggle.json" ] \
     && [ -z "${KAGGLE_USERNAME:-}" ] && [ -z "${KAGGLE_API_TOKEN:-}" ]; then
    warn "" "no Kaggle credentials found: run 'kaggle auth login' (see README > Data source)"
  else
    echo "      verify them with: make kaggle-check"
  fi
else
  bad kaggle "missing: pipx install kaggle   (or: python3 -m pip install --user kaggle)"
fi

echo "optional:"
if command -v cloudflared >/dev/null 2>&1; then
  ok cloudflared "$(cloudflared --version | first_version)"
else
  warn cloudflared "missing (only needed for 'make tunnel'): brew install cloudflared"
fi

if command -v sqlx >/dev/null 2>&1; then
  ok sqlx-cli "$(sqlx --version | first_version)"
else
  warn sqlx-cli "missing (migrations also run automatically on startup). Install with:"
  echo "                   cargo install sqlx-cli --no-default-features --features rustls,postgres"
fi

echo "project:"
if [ -f .env ]; then ok ".env" "present"; else warn ".env" "missing: cp .env.example .env, then set POSTGRES_PASSWORD"; fi

echo
if [ $fail -ne 0 ]; then echo "doctor: required tools missing (see ✘ above)"; exit 1; fi
echo "doctor: all required tools present"
