# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /app

# ----------------------------------------------------------------- deps ---
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/fixture/package.json apps/fixture/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/agent/package.json packages/agent/
COPY packages/ui/package.json packages/ui/
COPY tests/e2e/package.json tests/e2e/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile --ignore-scripts

# ---------------------------------------------------------------- build ---
FROM deps AS build
COPY tsconfig.base.json turbo.json ./
COPY apps/fixture/ apps/fixture/
RUN pnpm --filter @handbrake/fixture build

# --------------------------------------------------------------- runtime ---
# Next's standalone output traces exactly the files the server needs, which is
# what keeps this image small enough to be worth having.
FROM base AS runtime
ENV NODE_ENV=production
ENV FIXTURE_PORT=3001
ENV HOSTNAME=0.0.0.0

COPY --from=build /app/apps/fixture/.next/standalone ./
COPY --from=build /app/apps/fixture/.next/static ./apps/fixture/.next/static

USER node
EXPOSE 3001
CMD ["node", "apps/fixture/server.js"]
