# One Dockerfile for the hosted sandbox (decision X1: the Alpha VPS, deployed with Coolify).
# Each service is a target: api, indexer, keeper, hedger, risk, migrate, docs; and the
# marketing website, web (W14, deploy/compose.site.yml), built in its own stage.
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
ENV NEXT_TELEMETRY_DISABLED=1
# @certa/contracts is only a test dependency (of @certa/hedging) and its build needs Foundry,
# which this image does not have: turbo still schedules it, so it does nothing here.
RUN node -e "const f='contracts/package.json',p=require('./'+f);p.scripts.build='echo no Foundry in this image';require('fs').writeFileSync(f,JSON.stringify(p,null,2))" \
 && pnpm turbo run build \
      --filter=@certa/api... --filter=@certa/indexer... --filter=@certa/keeper... \
      --filter=@certa/hedger... --filter=@certa/risk...

# The docs site, built on its own after the services: its build arguments then never rebuild
# the services, and its Next build does not run beside their compiles (on the 8 GB VPS the two
# together ran out of a 2.5 GB build cap).
FROM build AS build-docs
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
    NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID=${NEXT_PUBLIC_UMAMI_DOCS_WEBSITE_ID}
# One Next build worker and a bounded heap, so the build fits a 2.5 GB cap.
RUN NEXT_BUILD_CPUS=1 NODE_OPTIONS=--max-old-space-size=1536 \
    pnpm turbo run build --filter=@certa/docs-site...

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
COPY --from=build-docs --chown=node /repo/sites/docs/.next/standalone ./
COPY --from=build-docs --chown=node /repo/sites/docs/.next/static ./sites/docs/.next/static
USER node
EXPOSE 3010
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3010/ >/dev/null || exit 1
CMD ["node", "sites/docs/server.js"]

# The marketing website (W14): built on its own so the sandbox images do not wait for it.
# NEXT_PUBLIC_* values are inlined into the pages at build time, so they are build arguments.
# CERTA_PRODUCT_NAME is read at build (prerendered pages) and at run time (/api/indicative).
FROM base AS build-web
RUN apk add --no-cache git
COPY . .
RUN pnpm install --frozen-lockfile
ARG CERTA_PRODUCT_NAME
ARG NEXT_PUBLIC_CERTA_WEB_URL
ARG NEXT_PUBLIC_CERTA_RUNWAY_URL
ARG NEXT_PUBLIC_CERTA_POOL_URL
ARG NEXT_PUBLIC_CERTA_PARTNERS_URL
ARG NEXT_PUBLIC_CERTA_DOCS_URL
ARG NEXT_PUBLIC_CERTA_BOOKING_URL
ARG NEXT_PUBLIC_UMAMI_SRC
ARG NEXT_PUBLIC_UMAMI_WEBSITE_ID
ENV CERTA_PRODUCT_NAME=${CERTA_PRODUCT_NAME} \
    NEXT_PUBLIC_CERTA_WEB_URL=${NEXT_PUBLIC_CERTA_WEB_URL} \
    NEXT_PUBLIC_CERTA_RUNWAY_URL=${NEXT_PUBLIC_CERTA_RUNWAY_URL} \
    NEXT_PUBLIC_CERTA_POOL_URL=${NEXT_PUBLIC_CERTA_POOL_URL} \
    NEXT_PUBLIC_CERTA_PARTNERS_URL=${NEXT_PUBLIC_CERTA_PARTNERS_URL} \
    NEXT_PUBLIC_CERTA_DOCS_URL=${NEXT_PUBLIC_CERTA_DOCS_URL} \
    NEXT_PUBLIC_CERTA_BOOKING_URL=${NEXT_PUBLIC_CERTA_BOOKING_URL} \
    NEXT_PUBLIC_UMAMI_SRC=${NEXT_PUBLIC_UMAMI_SRC} \
    NEXT_PUBLIC_UMAMI_WEBSITE_ID=${NEXT_PUBLIC_UMAMI_WEBSITE_ID} \
    NEXT_TELEMETRY_DISABLED=1
RUN pnpm turbo run build --filter=@certa/web...

# The website: Next's standalone server. The site key (CERTA_SITE_API_KEY) and the API URL
# (CERTA_API_URL) come from the environment at run time and never reach the browser.
FROM node:22-alpine AS web
WORKDIR /app
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000 NEXT_TELEMETRY_DISABLED=1
COPY --from=build-web --chown=node /repo/apps/web/.next/standalone ./
COPY --from=build-web --chown=node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build-web --chown=node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK CMD wget -qO- http://127.0.0.1:3000/ >/dev/null || exit 1
CMD ["node", "apps/web/server.js"]
