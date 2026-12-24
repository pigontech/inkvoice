# Pinned by digest (multi-arch index) so a re-pushed tag cannot change what
# ships. Bump the version and digest together, and the CI bun-version with them.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS builder

WORKDIR /app

# Install dependencies
COPY package.json bun.lock bunfig.toml ./
COPY packages/backend/package.json packages/backend/
COPY packages/frontend/package.json packages/frontend/
RUN bun install --frozen-lockfile

# Copy source
COPY packages/backend packages/backend
COPY packages/frontend packages/frontend

# Build frontend
RUN cd packages/frontend && bun run build

# Production image
FROM oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643

WORKDIR /app

# Copy package files and install production deps only
COPY --from=builder /app/package.json package.json
COPY --from=builder /app/bun.lock bun.lock
COPY --from=builder /app/bunfig.toml bunfig.toml
COPY --from=builder /app/packages/backend/package.json packages/backend/package.json
COPY --from=builder /app/packages/frontend/package.json packages/frontend/package.json
RUN bun install --production --frozen-lockfile

# Copy built files
COPY --from=builder /app/packages/backend/src packages/backend/src
COPY --from=builder /app/packages/frontend/dist packages/frontend/dist
COPY templates templates

# Create data directory, owned by the user the app runs as
RUN mkdir -p /app/data && chown bun:bun /app/data
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Environment defaults
ENV PORT=3000
ENV HOST=0.0.0.0
ENV DATABASE_PATH=/app/data/invoice.db
ENV NODE_ENV=production

# Health check using bun fetch (no curl in slim image). Before an update the app copies
# the database, so failures count only after 10 minutes. The first answer ends that time.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10m --retries=3 \
  CMD bun -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

EXPOSE 3000

# The entrypoint drops to the unprivileged `bun` user before the app starts.
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["bun", "run", "packages/backend/src/index.ts"]
