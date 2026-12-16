# vpbot

Your own self-hosted workspace for AI agents.

Run it on a VPS (or locally), connect any OpenAI-compatible model, and give your bots real tools: a browser you can take over at any time, SSH access to your servers, MCP integrations, encrypted credentials, and scheduled jobs.

## What's inside

- **Bots & group rooms** — start with the main **VPBot** assistant or spin up dedicated bots and multi-bot rooms where agents mention each other (`@name`) and collaborate.
- **Any OpenAI-compatible provider** — OpenRouter, DeepSeek, local vLLM, or your own proxy. Pick which models show up in the UI and configure reasoning levels per provider.
- **Built-in browser** — agents browse with Playwright and attach screenshots automatically. Need to solve a login or 2FA? Click **Take over**, do it yourself, and hand control back.
- **SSH & live terminal** — connect your servers with auto-generated `ed25519` keys (or reverse-connect a home PC behind NAT). Watch commands live in the terminal, and approve risky ones before they run.
- **Secrets Vault** — store passwords and API keys encrypted on your server. Agents see the secret names and domains, never the raw values.
- **MCP servers** — plug in remote HTTP/SSE MCPs (with automatic OAuth 2.1), local `stdio` tools, or paste a `mcpServers` JSON snippet.
- **Automations** — cron schedules, incoming webhooks (`/hooks/...`), and periodic check scripts that wake a bot when something happens.
- **Memory & voice** — persistent notes (`SOUL.md`, `RULES.md`, `MEMORY.md`) in PostgreSQL, `/compact` for long chats, web search, and optional Whisper voice input.
- **English & Russian UI** — English by default; switch languages in **Settings → General** or on the login screen.

## Quick start

```bash
git clone https://github.com/abushkanya/vpbot.git
cd vpbot
```

If you're deploying to a VPS, create a `.env` file to protect the web UI with a password:

```env
VPBOT_AUTH_USER=admin
VPBOT_AUTH_PASSWORD=your-strong-password
```

Start everything with Docker Compose:

```bash
docker compose up -d --build
```

Open `http://localhost:8000` (or `:5173`), go to **Settings → Providers**, add your API key, and you're ready to go.

## Local development

Needs PostgreSQL 16+, Python 3.11+ (`uv`), and Node.js 22+.

```bash
# 1. Database
docker compose up -d postgres

# 2. Backend (http://127.0.0.1:8000)
cd backend
uv sync
uv run playwright install chromium
uv run python run.py

# 3. Frontend (http://localhost:5173)
cd web
npm ci
npm run dev
```

## Configuration

Optional environment variables (put them in `.env` at the repo root):

- `VPBOT_AUTH_USER` / `VPBOT_AUTH_PASSWORD` — enables the login screen (leave password empty to skip auth locally).
- `DATABASE_URL` — PostgreSQL connection string (defaults to the local Docker Postgres).
- `DATA_DIR` — where bot workspaces, uploads, and the vault encryption key are stored (`backend/data` by default).
- `HOST` / `PORT` — backend bind address and port (`127.0.0.1:8000`).
- `CORS_ORIGINS` — comma-separated allowed frontend origins.

## Adding a language

Translations are plain JSON files in `web/src/locales/` (`en.json`, `ru.json`). To add another language, copy `en.json`, translate the strings, and register it in `web/src/lib/i18n.tsx`.
