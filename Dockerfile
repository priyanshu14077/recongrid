# syntax=docker/dockerfile:1
# One image recipe for every Rust service. Pick the binary with --build-arg SERVICE=ingest|worker|gateway|scorer.

# Builder pinned to bookworm so its glibc matches the runtime image
# (plain rust:1-slim is trixie, whose binaries fail on bookworm).
FROM rust:1-slim-bookworm AS builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY crates crates
COPY services services
COPY migrations migrations
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target \
    cargo build --release --locked -p ingest -p worker -p gateway -p scorer \
 && mkdir -p /out \
 && cp target/release/ingest target/release/worker target/release/gateway target/release/scorer /out/

FROM debian:bookworm-slim AS runtime
ARG SERVICE
RUN test -n "$SERVICE" || (echo "build arg SERVICE is required (ingest|worker|gateway|scorer)" && exit 1)
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin app
COPY --from=builder /out/${SERVICE} /usr/local/bin/app
USER app
ENTRYPOINT ["/usr/local/bin/app"]
