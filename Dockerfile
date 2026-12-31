FROM debian:trixie-slim AS litestream
ARG TARGETARCH
ARG LITESTREAM_VERSION=0.5.21
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl
RUN set -eu; \
  case "$TARGETARCH" in \
    amd64) arch=x86_64 sha=c6bf22d41d4d33a1b7bdcab72babba74f412d20b3404ac4079dd32902c914cb6 ;; \
    arm64) arch=arm64 sha=9633042e7586712b44412c8e4326175cb27ffd23f44696a2cea82100685be066 ;; \
    *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  curl -fsSL -o /tmp/litestream.tar.gz \
    "https://github.com/benbjohnson/litestream/releases/download/v${LITESTREAM_VERSION}/litestream-${LITESTREAM_VERSION}-linux-${arch}.tar.gz"; \
  echo "$sha  /tmp/litestream.tar.gz" | sha256sum -c -; \
  tar -xzf /tmp/litestream.tar.gz -C /usr/local/bin litestream

FROM oven/bun:1.3.14-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg && rm -rf /var/lib/apt/lists/*
COPY --from=litestream /usr/local/bin/litestream /usr/local/bin/litestream
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/client/package.json packages/client/
COPY packages/crypto/package.json packages/crypto/
COPY packages/protocol/package.json packages/protocol/
COPY apps/android/package.json apps/android/
COPY apps/cli/package.json apps/cli/
COPY apps/desktop/package.json apps/desktop/
COPY apps/gateway/package.json apps/gateway/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
RUN bun install --frozen-lockfile --production --filter '!@sooth/android' --filter '!@sooth/desktop'
COPY packages packages
COPY apps apps
# Railway sets it, and the page about who can see what shows it.
ARG RAILWAY_GIT_COMMIT_SHA
RUN COMMIT="$RAILWAY_GIT_COMMIT_SHA" bun run --cwd apps/web build
COPY litestream.yml /etc/litestream.yml
ENV NODE_ENV=production DATA_DIR=/data
CMD ["/app/apps/server/entrypoint.sh"]
