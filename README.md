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

### How users connect their own apps

The app owner configures provider prerequisites once; each WhatsApp user then authorizes their own account.

#### One-time server setup

- Enable integrations and set stable `TOKEN_ENCRYPTION_KEY` and `CONNECT_TOKEN_SECRET` values in the deployment environment.
- For Google Calendar or Gmail, configure the Google OAuth web client in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Set `GOOGLE_REDIRECT_URI` to `https://<your-domain>/oauth/google/callback` and register that exact URI in Google Cloud. Enable the Calendar and Gmail APIs. If the OAuth app is in Testing mode, add each test user in the consent-screen settings. Calendar and Gmail are separate connections and request different scopes. Gmail scopes may require Google verification for public use.
- For Kapso MCP, set the service's `KAPSO_API_KEY` and list administrator WhatsApp numbers in `INTEGRATION_ADMIN_WA_IDS`. Kapso is not a per-user portal connection: it is project-wide, admin-only, restricted by a built-in allowlist, and read-only by default.

#### User connection steps

1. In the WhatsApp chat associated with the account to connect, ask: **“Give me a secure link to connect my apps.”**
2. Open the link promptly. It is single-use and expires; the portal session is private to the WhatsApp user who requested it.
3. Choose an app in the **Connected apps** portal and follow that provider's steps below.
4. Return to WhatsApp and ask: **“List my connected integrations.”** Confirm the app shows as connected, then try a read-only request first.
5. To disconnect an app, reopen the portal from WhatsApp and select **Disconnect** on that app.

| App | How the user connects |
|---|---|
| **Google Calendar** | Select **Connect Google Calendar**, sign in to the Google account, and grant the requested Calendar access. Connect it separately from Gmail. |
| **Gmail** | Select **Connect Gmail**, sign in to the Google account, and grant the requested Gmail access. In Google OAuth Testing mode, the account must be listed as a test user. |
| **Notion** | Select **Connect Notion**, sign in to Notion, and authorize the intended workspace. The app handles the Notion MCP OAuth registration flow. |
| **GitHub** | Create a fine-grained personal access token in GitHub, restrict it to the repositories and permissions needed, then paste it into the GitHub token field in the portal. Never send the token in WhatsApp or commit it. |
| **Kapso MCP** | No individual user connection. An administrator configures the service's Kapso API key and admin WhatsApp number; only those admins see Kapso tools. |

Write actions require confirmation in WhatsApp. Review the proposed action carefully and confirm only if the target and details are correct. Start with read-only requests; for write tests, use a test calendar, Notion page, or GitHub repository. Do not send a real email as a test.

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
