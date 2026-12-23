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

# ---------- prisma-cli ----------
# The Prisma CLI at the lockfile's version, for the compose `schema` service: it runs
# `prisma db push` from the web image (docker-compose.yml), so a published install pulls no
# second image for it.
FROM base AS prisma-cli
WORKDIR /opt/prisma-cli
COPY package-lock.json ./
RUN npm install --no-save --no-audit --no-fund \
      "prisma@$(node -p "require('./package-lock.json').packages['node_modules/prisma'].version")" \
    && rm package-lock.json

# ---------- runner ----------
FROM base AS runner
RUN apk add --no-cache openssl
WORKDIR /app

ENV NODE_ENV=production

# The default user. Compose runs the container as the owner of ./db instead (`user:`,
# HOST_UID/HOST_GID), so a published image serves any host UID; the files below stay
# world-readable for that.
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

# The CLI the compose `schema` service runs (`prisma db push --skip-generate`, its entrypoint
# in docker-compose.yml). Root-owned and world-readable: compose may run the container as
# another UID (`user:`).
COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli
ENV PATH=/opt/prisma-cli/node_modules/.bin:$PATH \
    CHECKPOINT_DISABLE=1 \
    PRISMA_HIDE_UPDATE_MESSAGE=1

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
