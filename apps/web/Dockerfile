# syntax=docker/dockerfile:1.7

# node:24-alpine (active LTS)
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS base

# ---------- deps ----------
FROM base AS deps
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

# ---------- builder ----------
FROM base AS builder
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# The datasource is env("DATABASE_URL"); `prisma generate` validates that the
# var resolves, so provide a build-time value. The RUNTIME value is supplied by
# docker-compose (an absolute path on the shared volume) and takes precedence.
ENV DATABASE_URL="file:./applications.db"
RUN npx prisma generate
RUN npm run build

# ---------- schema ----------
# The compose `schema` service (docker-compose.yml, target `schema`): `prisma db push`
# against the shared DB before the worker starts. Only the CLI, at the lockfile's version,
# and the schema; the web image (`runner`, the last stage and the default target) carries
# neither the CLI nor its engines.
FROM base AS schema
RUN apk add --no-cache openssl
WORKDIR /opt/prisma-cli
COPY package-lock.json ./
RUN npm install --no-save --no-audit --no-fund \
      "prisma@$(node -p "require('./package-lock.json').packages['node_modules/prisma'].version")" \
    && rm package-lock.json
WORKDIR /app
COPY prisma/schema.prisma ./prisma/schema.prisma
ENV PATH=/opt/prisma-cli/node_modules/.bin:$PATH \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1
ARG UID=1000
ARG GID=1000
USER ${UID}:${GID}
ENTRYPOINT ["prisma", "db", "push", "--skip-generate"]

# ---------- runner ----------
FROM base AS runner
RUN apk add --no-cache openssl
WORKDIR /app

ENV NODE_ENV=production

# UID/GID match the host owner of the mounted db file so bind-mount writes
# work without chmod 777. Override at build time:
#   docker build --build-arg UID=$(id -u) --build-arg GID=$(id -g) ...
# match docker-compose default; host user is 1000
ARG UID=1000
ARG GID=1000

# Standalone Next.js output + static assets + public
COPY --from=builder --chown=${UID}:${GID} /app/.next/standalone ./
COPY --from=builder --chown=${UID}:${GID} /app/.next/static    ./.next/static
COPY --from=builder --chown=${UID}:${GID} /app/public          ./public
# MCP client templates, read at request time (lib/mcp/templates.ts).
COPY --from=builder --chown=${UID}:${GID} /app/templates       ./templates

# Prisma schema only — the .db file is bind-mounted at runtime (see compose / run cmd).
# .dockerignore already excludes prisma/*.db and db/*.db from the build context.
COPY --from=builder --chown=${UID}:${GID} /app/prisma/schema.prisma ./prisma/schema.prisma
# The demo's data and its script (docker-compose.demo.yml); a real install never runs it.
COPY --from=builder --chown=${UID}:${GID} /app/prisma/demo-seed.mjs /app/prisma/demo-data.json ./prisma/

# Run as numeric UID/GID directly — no need to create a named user.
# Docker accepts UID:GID even when the IDs don't exist in /etc/passwd.
USER ${UID}:${GID}

EXPOSE 3000 3001
ENV PORT=3000
ENV HOSTNAME=0.0.0.0
# The MCP listener (src/instrumentation.ts, SPEC §7.2): its own port, published by compose
# on the host's loopback only.
ENV MCP_PORT=3001
ENV MCP_HOST=0.0.0.0

# DATABASE_URL is injected at runtime by docker-compose, pointing at the
# directory-mounted shared volume (file:/data/applications.db) so WAL co-writing
# with the Python worker is safe. See docker-compose.yml.
CMD ["node", "server.js"]
