# Single container: FastAPI AppView + static frontend. Fits free tiers (Fly.io, Render, Railway).

# ---- Stage 1: build the frontend with Vite (frontend/dist) ---------------------------
FROM node:22-slim AS frontend-build
WORKDIR /srv
# Dependencies first (cached layer): exact versions from package-lock.json, and no
# package runs an install script.
COPY frontend/package.json frontend/package-lock.json frontend/
RUN cd frontend && npm ci --ignore-scripts
COPY frontend frontend
# The frontend bundles the shared record schemas (src/lexicon/registry.js) and the
# OAuth client metadata template (src/login/oauthClientAdapter.js reads its scope).
COPY lexicons lexicons
COPY shared shared
# Vite bakes the VITE_* settings into the bundle at build time. .env files never enter
# the build context (.dockerignore), so the documented public defaults are used.
RUN cd frontend && cp .env.example .env && npm run build

# ---- Stage 2: the server ----------------------------------------------------------------
FROM python:3.12-slim

# Unprivileged account the server runs as (the base image defaults to root).
ARG APP_USER=appuser
ARG APP_UID=10001

WORKDIR /srv

# Dependencies first (cached layer): exact, hash-pinned versions from uv.lock, wheels
# only, so no package runs a setup script while installing.
COPY backend/requirements.lock backend/requirements.lock
RUN pip install --no-cache-dir --only-binary :all: --require-hashes \
    -r backend/requirements.lock

COPY backend backend
# Only the built site: no source, node_modules or package files in the image.
COPY --from=frontend-build /srv/frontend/dist frontend
COPY lexicons lexicons
# GET /oauth-client-metadata.json (backend/api/oauth.py) fills in the template here.
COPY shared shared

# The backend runs from source in /srv/backend (its modules import each other by
# top-level name from the working directory), so it is not pip-installed. Only the
# database volume is writable.
RUN useradd --system --uid "${APP_UID}" --no-create-home --shell /usr/sbin/nologin "${APP_USER}" \
    && mkdir -p /data \
    && chown "${APP_USER}" /data

WORKDIR /srv/backend
# Set PRODUCTION_SITE_URL on the hosting platform to the site's public address, e.g.
# `docker run -e PRODUCTION_SITE_URL=https://events.example.edu`. "Log in with
# Bluesky" (OAuth) needs it: the OAuth client id is built from it, and without it
# GET /oauth-client-metadata.json answers 404 so OAuth logins fail. It is also the
# only other origin allowed to call the API (the bundled frontend is same-origin).
ENV IS_PROD=true \
    API_HOST=0.0.0.0 \
    API_PORT=8000 \
    LOG_LEVEL=INFO \
    DATABASE_PATH=/data/communitymap.db \
    FRONTEND_DIR=/srv/frontend \
    DEV_MODE=false \
    JETSTREAM_ENABLED=true
VOLUME /data
EXPOSE 8000
# Numeric UID so platforms that enforce "run as non-root" can verify it.
USER ${APP_UID}
CMD ["python", "main.py"]
