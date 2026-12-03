# Whatapp AI Agent

A WhatsApp assistant built with Node.js, Kapso, and Google Gemini. It supports chat, reminders, tasks, memory, media context, web search, and optional per-user connections to selected MCP applications.

## Features

- Receives Kapso WhatsApp webhooks and responds with Gemini.
- Supports reminders, tasks, conversation memory, and inbound media.
- Discovers and invokes tools from a curated MCP catalog:
  - Google Calendar and Gmail (Google OAuth)
  - Notion (Notion MCP OAuth)
  - GitHub (user-provided fine-grained personal access token)
  - Kapso MCP (project-wide, admin-only, read-only by default)
- Requires confirmation before MCP write tools run.
- Provides a private connection portal at `/integrations`.

The project currently supports the providers above; it does not let users enter arbitrary MCP server URLs.

## Requirements

- Node.js 22 or newer
- A Kapso project and API key
- A Google Gemini API key and a model available to that key
- For production: a public HTTPS URL and persistent storage for the SQLite database

## Run locally

1. Install dependencies and copy the example configuration:

   ```powershell
   npm ci
   Copy-Item .env.example .env
   ```

2. Fill in `.env`. At minimum, configure the Kapso and Gemini values. Use the correct Kapso project and phone-number IDs for your environment; do not rely on the sample phone-number ID in `.env.example`.

3. If external app integrations are enabled, generate two different secrets. Run this command twice and use one output for each variable:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

   Set `TOKEN_ENCRYPTION_KEY` and `CONNECT_TOKEN_SECRET`. Keep them private and stable. Losing or rotating `TOKEN_ENCRYPTION_KEY` can make stored provider credentials undecryptable.

4. Apply migrations and start the server:

   ```powershell
   npm run db:migrate
   npm start
   ```

5. Check `http://localhost:3000/health`. Configure the Kapso webhook to send events to `https://<your-public-domain>/webhooks/kapso` in production. The webhook secret must match `KAPSO_WEBHOOK_SECRET`.

Use `.env` for local development only. It is ignored by Git; never commit it or paste secrets into chat.

## Configuration

See [.env.example](./.env.example) for the complete variable list.

Important settings:

| Variable | Purpose |
|---|---|
| `KAPSO_API_KEY` | Kapso API authentication |
| `KAPSO_PROJECT_ID` | Kapso project identifier |
| `KAPSO_PHONE_NUMBER_ID` | WhatsApp phone-number identifier |
| `KAPSO_WEBHOOK_SECRET` | Verifies incoming Kapso webhook signatures |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Gemini access and model selection |
| `INTEGRATIONS_ENABLED` | Enables the external-app connection system |
| `TOKEN_ENCRYPTION_KEY` | Encrypts stored OAuth/API credentials |
| `CONNECT_TOKEN_SECRET` | Signs one-time app-connection links and portal sessions |
| `INTEGRATION_ADMIN_WA_IDS` | Comma-separated WhatsApp numbers allowed to use system-scoped Kapso tools; digits and `+` are normalized |
| `APP_BASE_URL` | Public base URL used for connection links and OAuth callbacks |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth client for Google Calendar and Gmail |
| `GOOGLE_REDIRECT_URI` | Google callback; must match the OAuth client configuration |
| `KAPSO_MCP_ALLOW_WRITE` | Keep `false` unless Kapso MCP writes are intentionally enabled |

### Connect external apps

Ask the WhatsApp assistant for a secure connection link, then open it and choose an app in the portal. The link is single-use and expires. Each user authorizes their own account.

- **Google Calendar/Gmail:** Configure a Google OAuth web client. Enable the APIs, set the consent screen and test users, then register `https://<your-domain>/oauth/google/callback` as an authorized redirect URI. Gmail scopes can require Google verification for public use.
- **Notion:** Connect through the portal's OAuth flow and authorize the intended workspace.
- **GitHub:** Create a fine-grained token limited to the required repositories and permissions, then enter it only in the portal—not in WhatsApp or source control.
- **Kapso MCP:** Uses the service's `KAPSO_API_KEY`, is restricted to `INTEGRATION_ADMIN_WA_IDS`, and uses a built-in tool allowlist. Writes are disabled by default.

Check `/health` for database, configuration, webhook, and integration status. A healthy endpoint does not mean a user has connected an external account; use the portal or ask the assistant to list integrations.

## Deploy to Railway

1. Push the reviewed project changes to the Git branch connected to the Railway service.
2. In the Railway service settings, configure the repository, deployment branch, and public HTTPS domain. Set `APP_BASE_URL` to that exact domain, without a trailing slash.
3. Store production credentials in **Railway Variables**, not in Git. Configure the required Kapso/Gemini values, `INTEGRATIONS_ENABLED=true`, stable `TOKEN_ENCRYPTION_KEY` and `CONNECT_TOKEN_SECRET`, and `INTEGRATION_ADMIN_WA_IDS`. Add Google OAuth values if Google connections are required.
4. For SQLite persistence, attach a Railway volume mounted at `/app/data` and set `SQLITE_PATH=/app/data/agent.sqlite`. Back up and preserve an existing database before changing its path or attaching a new empty volume.
5. Register the exact Google callback URL in Google Cloud and set the same value as `GOOGLE_REDIRECT_URI` in Railway.
6. Deploy and inspect the startup logs. The server applies pending migrations at startup. Confirm `/health` reports `database: ok` and `integrations: ok`, and resolve any configuration warnings.

Do not rotate the production encryption key after provider credentials have been stored. Keep Kapso MCP writes disabled unless you have an explicit need and have reviewed the permissions.

## Tests and useful commands

```powershell
npm run db:migrate
npm run mcp:test
npm run integrations:http:test
npm run security:test
npm run gemini:check
npm run status
```

`npm run db:merge-railway -- --help` describes the optional SQLite merge utility. Its default mode is a dry run; use `--apply` only after verifying the source, target, and backup.

## Project layout

| Path | Responsibility |
|---|---|
| [`src/agent`](./src/agent) | Gemini orchestration, prompt, and conversation context |
| [`src/mcp`](./src/mcp) | MCP client, schema conversion, and Gemini tool adapters |
| [`src/integrations`](./src/integrations) | Provider catalog, OAuth, encrypted credentials, persistence, and service logic |
| [`src/routes`](./src/routes) | Health, integrations portal, and webhook HTTP routes |
| [`src/tools`](./src/tools) | Built-in and integration tool registration |
| [`migrations`](./migrations) | SQLite schema migrations |
| [`scripts`](./scripts) | Development, testing, migration, and maintenance commands |
| [`SKILL.md`](./SKILL.md) | Project-specific guidance for coding assistants |
