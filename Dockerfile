# Targets:
#   full (default)  core runtime + admin server + built web UI
#   core            core runtime only, no admin and no web UI: docker build --target core .

ARG DENO_VERSION=2.9.8
ARG NODE_VERSION=26

# ── Web UI build (only used by the `full` target) ────────────────────────────────────────────
FROM node:${NODE_VERSION}-slim AS web-build
WORKDIR /web
# Same version as `devEngines.packageManager` in web/package.json.
RUN npm install -g pnpm@12.27.0
# Install dependencies as a layer (re-run only when the manifest or lockfile change).
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

# ── Core runtime ─────────────────────────────────────────────────────────────────────────────
FROM denoland/deno:${DENO_VERSION} AS core

# The port that the core listens to.
ARG PORT=4505
EXPOSE ${PORT}

WORKDIR /app

# Prefer not to run as root.
USER deno

COPY deno.json deno.lock types.ts ./
COPY api/ api/
RUN deno cache api/index.ts

CMD ["deno", "task", "start"]

# ── Core + admin server + web UI (default) ───────────────────────────────────────────────────
FROM core AS full

# The port that the admin server listens to (run it with `deno task start:admin`).
ARG ADMIN_PORT=4506
EXPOSE ${ADMIN_PORT}

COPY admin/ admin/
RUN deno cache admin/launch.ts admin/index.ts
COPY --from=web-build /web/dist web/dist
