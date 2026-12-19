# syntax=docker/dockerfile:1

ARG NODE_VERSION=26
ARG PNPM_VERSION=12.14.0

FROM node:${NODE_VERSION}-bookworm-slim AS build

ARG PNPM_VERSION
RUN npm install --global pnpm@${PNPM_VERSION}
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .
# SvelteKit's route analysis evaluates server modules. Supply synthetic values for this
# command only; real configuration is validated again when the runtime starts.
RUN ANALYTICS_FINGERPRINT_KEY=build-only-analytics-key-not-a-secret \
	APPROVED_OIDC_SUB=build-only \
	BETTER_AUTH_SECRET=build-only-authentication-key-not-a-secret \
	BETTER_AUTH_URL=http://localhost:3000 \
	DATABASE_PATH=/build-only.sqlite \
	OIDC_CLIENT_ID=build-only \
	OIDC_CLIENT_SECRET=build-only \
	OIDC_ISSUER=https://build-only.invalid \
	OPENCODE_API_KEY=build-only \
	TYPESAFE_API_KEY=build-only \
	pnpm build

# Explicit maintenance target only. No listener, worker or access from previews.
FROM build AS cutover
RUN install -d -o node -g node -m 0700 /data
USER node
CMD ["sh", "-c", "node scripts/cutover.ts && exec sleep infinity"]

# The server bundle only imports the runtime dependencies, so keep the image free of tooling.
FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps

ARG PNPM_VERSION
RUN npm install --global pnpm@${PNPM_VERSION}
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod --ignore-scripts

FROM node:${NODE_VERSION}-bookworm-slim AS server

# A new named volume inherits the mount point's ownership.
RUN install -d -o node -g node -m 0700 /data
WORKDIR /app
ENV NODE_ENV=production \
	HOST=0.0.0.0 \
	PORT=3000

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/build ./build
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/scripts/backup.ts ./scripts/backup.ts
COPY --from=build /app/src/lib/server/db/migrate.ts ./src/lib/server/db/migrate.ts
COPY --from=build /app/drizzle ./drizzle

USER node
EXPOSE 3000

# Use Node's HTTP client: the slim image has neither curl nor wget.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/').then(r => { if (!r.ok) process.exit(1); }).catch(() => process.exit(1))"

CMD ["node", "build"]

# Opt-in CPU runtime only. Model files are provisioned separately on the private volume.
FROM server AS embeddings
USER root
ENV PATH=/opt/embeddings/bin:$PATH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3-venv libgomp1 \
	&& rm -rf /var/lib/apt/lists/* \
	&& python3 -m venv /opt/embeddings \
	&& python3 -m pip install --no-cache-dir --only-binary=:all: onnxruntime==1.32.0 tokenizers==0.22.2

# The Node worker runs directly, outside the SvelteKit bundle.
COPY scripts/embedding-worker.ts scripts/local-embeddings.ts scripts/embed.py scripts/provision-embeddings.ts scripts/production-embeddings.ts ./scripts/
COPY src/lib/markdown.ts ./src/lib/
COPY src/lib/server/embeddings.ts src/lib/server/exploration-candidates.ts ./src/lib/server/
COPY src/lib/server/db/read-cards.ts src/lib/server/db/schema.ts ./src/lib/server/db/
USER node
RUN python3 -I -B -c 'import numpy, onnxruntime, tokenizers'

# Keep the ordinary build and PR previews lightweight.
FROM server AS runtime
