FROM oven/bun:1.3.14-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/client/package.json packages/client/
COPY packages/crypto/package.json packages/crypto/
COPY packages/protocol/package.json packages/protocol/
COPY apps/android/package.json apps/android/
COPY apps/backup/package.json apps/backup/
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
ENV NODE_ENV=production
CMD ["bun", "/app/apps/server/src/index.ts"]
