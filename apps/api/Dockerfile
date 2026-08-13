# syntax=docker/dockerfile:1

# The API and the worker ship as one image with two entrypoints. They share
# every line of setup except which file they run, and the worker needs
# Playwright's Chromium, so building them separately would mean maintaining two
# copies of the same 700MB base for no benefit.
FROM mcr.microsoft.com/playwright:v1.49.1-noble AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable
WORKDIR /app

# ----------------------------------------------------------------- deps ---
# Only the manifests, so a source change does not invalidate the install layer.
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
COPY policies/ policies/
COPY packages/ packages/
COPY apps/api/ apps/api/
RUN pnpm turbo run build --filter=@handbrake/api

# --------------------------------------------------------------- runtime ---
FROM base AS runtime
ENV NODE_ENV=production

COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/packages /app/packages
COPY --from=build /app/apps/api /app/apps/api
# The policy is read at boot, not compiled in: changing what is guarded must
# not require a rebuild.
COPY --from=build /app/policies /app/policies

# Playwright's image ships a non-root user with the browser already installed.
USER pwuser

# `docker-compose.yml` overrides this for the worker.
CMD ["node", "apps/api/dist/server.js"]
