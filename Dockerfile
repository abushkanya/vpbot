# Stage 1: Build React + TypeScript frontend
FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# Stage 2: Linux Python 3.12 runtime with real /bin/bash, uv, Playwright Chromium & built frontend
FROM python:3.12-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    UV_SYSTEM_PYTHON=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

RUN apt-get update && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    iputils-ping \
    libatomic1 \
    openssh-client \
    procps \
    && rm -rf /var/lib/apt/lists/*

# Install uv
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app/backend

# Install Python dependencies first for layer caching
COPY backend/pyproject.toml ./
RUN uv sync --no-dev

# Install Playwright Chromium + required Linux shared libraries
RUN uv run playwright install --with-deps chromium

# Copy backend source & built frontend static bundle
COPY backend/ ./
COPY --from=web-builder /web/dist /app/web_dist

RUN mkdir -p /app/data/bots /app/data/triggers /app/data/audit

EXPOSE 8000

CMD ["uv", "run", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
