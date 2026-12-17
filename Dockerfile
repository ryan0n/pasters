# CI points this at a mirror, because Docker Hub refuses GitHub's shared runners.
ARG BASE_REGISTRY=docker.io/library

FROM ${BASE_REGISTRY}/rust:1.97-slim-trixie AS build
WORKDIR /build
COPY . .
# The target directory is a cache mount, so the binary has to be copied out of it.
RUN --mount=type=cache,id=pasters-target,target=/build/target \
    --mount=type=cache,target=/usr/local/cargo/registry \
    cargo build --release --locked \
    && strip -o /pasters target/release/pasters

FROM ${BASE_REGISTRY}/debian:trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 pasters \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin pasters \
    && install -d -o pasters -g pasters /data

WORKDIR /app
COPY --from=build /pasters /usr/local/bin/pasters
COPY static ./static
COPY templates ./templates

ENV PASTE_ADDRESS=0.0.0.0 \
    PASTE_PORT=8000 \
    PASTE_UPLOAD_DIR=/data \
    PASTE_CLI_COLORS=false

LABEL org.opencontainers.image.title="pasters" \
      org.opencontainers.image.description="A small, file-backed pastebin with a web editor and a curl-friendly API" \
      org.opencontainers.image.source="https://github.com/ryan0n/pasters" \
      org.opencontainers.image.licenses="AGPL-3.0-only"

USER pasters
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
    CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8000/"]
CMD ["pasters"]
