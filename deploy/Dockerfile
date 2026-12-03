# One Dockerfile for the hosted sandbox (decision X1: the Alpha VPS, deployed with Coolify).
# Each service is a target: api, indexer, keeper, hedger, risk, migrate, docs.
#
#   docker build -f deploy/Dockerfile --target api -t certa-api .
#
# No secret is baked in: every key comes from the environment at run time. The docs site's
# NEXT_PUBLIC_* values are public by design and are build arguments.

FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@12.18.0 --activate
WORKDIR /repo

FROM base AS build
RUN apk add --no-cache git
COPY . .
RUN pnpm install --frozen-lockfile
ARG NEXT_PUBLIC_CERTA_SANDBOX_API_URL
ARG CERTA_PRODUCT_NAME
# Umami analytics for the docs (W10, deploy/compose.analytics.yml). Empty: no script.
ARG NEXT_PUBLIC_UMAMI_SRC
ARG NEXT_PUBLIC_UMAMI_WEBSITE_ID
ARG NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID
ENV NEXT_PUBLIC_CERTA_SANDBOX_API_URL=${NEXT_PUBLIC_CERTA_SANDBOX_API_URL} \
    CERTA_PRODUCT_NAME=${CERTA_PRODUCT_NAME} \
    NEXT_PUBLIC_UMAMI_SRC=${NEXT_PUBLIC_UMAMI_SRC} \
    NEXT_PUBLIC_UMAMI_WEBSITE_ID=${NEXT_PUBLIC_UMAMI_WEBSITE_ID} \
    NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID=${NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID} \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm turbo run build \
      --filter=@certa/api... --filter=@certa/indexer... --filter=@certa/keeper... \
      --filter=@certa/hedger... --filter=@certa/risk... --filter=@certa/docs-site...

# The services run from the built workspace. A larger image, but one build serves them all.
FROM base AS runtime
ENV NODE_ENV=production HOST=0.0.0.0
COPY --from=build /repo /repo
USER node

FROM runtime AS api
WORKDIR /repo/services/api
EXPOSE 4000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "dist/index.js"]

FROM runtime AS indexer
WORKDIR /repo/services/indexer
HEALTHCHECK CMD wget -qO- http://127.0.0.1:4013/health || exit 1
CMD ["node", "dist/index.js"]

FROM runtime AS keeper
WORKDIR /repo/services/keeper
HEALTHCHECK CMD wget -qO- http://127.0.0.1:4012/health || exit 1
CMD ["node", "dist/index.js"]

FROM runtime AS hedger
WORKDIR /repo/services/hedger
HEALTHCHECK CMD wget -qO- http://127.0.0.1:4010/health || exit 1
CMD ["node", "dist/index.js"]

FROM runtime AS risk
WORKDIR /repo/services/risk
HEALTHCHECK CMD wget -qO- http://127.0.0.1:4011/health || exit 1
CMD ["node", "dist/index.js"]

# One-shot: apply migrations as the database owner (MIGRATE_DATABASE_URL), then exit.
FROM runtime AS migrate
WORKDIR /repo/packages/db
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# The docs site: Next's standalone server, static pages only.
FROM node:22-alpine AS docs
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3010 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node /repo/sites/docs/.next/standalone ./
COPY --from=build --chown=node /repo/sites/docs/.next/static ./sites/docs/.next/static
USER node
EXPOSE 3010
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3010/ >/dev/null || exit 1
CMD ["node", "sites/docs/server.js"]
