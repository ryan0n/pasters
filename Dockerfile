FROM docker.io/rust:1-slim-bookworm AS build

ARG target=rktpb

WORKDIR /build

COPY . .

RUN apt-get update && apt-get update && apt-get install -y nodejs npm
RUN npm install -g csso-cli
RUN for f in markdown normalize; do csso -o "static/$f.min.css" "static/$f.css"; done;

RUN --mount=type=cache,target=/build/target \
    --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/usr/local/cargo/git \
    set -eux; \
    cargo build --release; \
    objcopy --compress-debug-sections target/release/$target ./main

################################################################################

FROM docker.io/debian:trixie-slim

WORKDIR /app

COPY --from=build /build/main /build/Paste.tom[l] ./
COPY --from=build /build/stati[c] ./static
COPY --from=build /build/template[s] ./templates

RUN mkdir upload
ENV PASTE_UPLOAD_DIR=upload
ENV PASTE_ADDRESS=0.0.0.0
ENV PASTE_PORT=80   

RUN apt-get update && apt-get install -y nodejs npm file procps curl \
    && npm install -g csso-cli \
    && curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y;

ENV PATH="/root/.cargo/bin:${PATH}"

COPY ./pastectl.sh /pastectl.sh

CMD /pastectl.sh start
