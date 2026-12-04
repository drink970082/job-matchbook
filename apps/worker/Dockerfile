# syntax=docker/dockerfile:1.7
#
# The worker as a compose service (docker-compose.yml `worker`, SPEC section 6). The build
# context is `apps/`, not `apps/worker/`: the recipe schema the worker validates against is
# web-owned (apps/web/src/lib/recipe.schema.json, ats_worker/recipe_schema.py), and the
# image keeps the checkout's layout so that relative path resolves. Dockerfile.dockerignore
# beside this file narrows the context to what the image needs.
#
# Two targets: `worker` (api, ollama on the host, openrouter-native) and `worker-browser`,
# which adds Playwright and Chromium for browser-source boards. codex and claude-code are
# not in either: they authenticate from a CLI login on the host (native deploy only).

FROM python:3.11-slim@sha256:7032841967d07aa3353905945dc186901c89b6b319c61425f4439f677a4a8a34 AS worker

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright \
    # The shared directory mount (compose: ./db -> /data); run.py and doctor read DB_PATH.
    DB_PATH=/data/applications.db

WORKDIR /app/worker
COPY worker/requirements.txt ./
RUN pip install -r requirements.txt

COPY web/src/lib/recipe.schema.json /app/web/src/lib/recipe.schema.json
COPY worker/ats_worker ./ats_worker

# Match the host user that owns ./db, like the web image (compose passes HOST_UID/HOST_GID).
ARG UID=1000
ARG GID=1000
USER ${UID}:${GID}

ENTRYPOINT ["python", "-m", "ats_worker.run"]
# The daemon: an hourly tick runs a pass on the interval stored in the web. `--triage` runs
# the triage stage after the requirements stage on every pass, on the providers stored in
# the web (no `--triage` flag remains once triage runs on every pass, ROADMAP phase 3).
CMD ["--triage"]

FROM worker AS worker-browser
USER root
COPY worker/requirements-browser.txt ./
# libatomic1: the Playwright driver's bundled node needs it before `--with-deps` can run.
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 \
    && pip install -r requirements-browser.txt \
    && playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* \
    && chmod -R a+rX /opt/ms-playwright
ARG UID=1000
ARG GID=1000
USER ${UID}:${GID}
