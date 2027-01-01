# Built from the root of the repository.
FROM oven/bun:1.3.14-slim AS build
WORKDIR /app
COPY . .
RUN bun install --frozen-lockfile --production --filter @sooth/backup
RUN bun build --target=bun --outfile=/backup.js apps/backup/src/index.ts

# With a pg_dump for the version that the database has. It refuses a newer one.
FROM postgres:18
COPY --from=build /usr/local/bin/bun /usr/local/bin/bun
COPY --from=build /backup.js /backup.js
USER postgres
ENTRYPOINT ["bun", "/backup.js"]
