/**
 * Static catalog of remote MCP servers this app can connect to.
 * Secrets and per-user credentials live in the database, never here.
 */
export const DEFAULT_KAPSO_TOOL_ALLOWLIST = [
  'status',
  'search',
  'search_logs',
  'list_whatsapp_numbers',
  'check_whatsapp_number_health',
  'list_whatsapp_templates',
  'get_whatsapp_template',
  'list_whatsapp_webhooks',
  'list_whatsapp_webhook_deliveries',
  'list_workflows',
  'get_workflow',
  'list_workflow_executions',
  'get_workflow_execution',
  'list_functions',
  'get_function',
  'list_function_invocations',
];

const GOOGLE_CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events.freebusy',
  'https://www.googleapis.com/auth/calendar.events.readonly',
  'https://www.googleapis.com/auth/calendar.events',
];

const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
];

export const INTEGRATION_CATALOG = [
  {
    key: 'google_calendar',
    name: 'Google Calendar',
    description: 'Read your calendars and manage events after you confirm each change.',
    serverUrl: 'https://calendarmcp.googleapis.com/mcp/v1self',
    transport: 'streamable-http',
    authType: 'oauth',
    scope: 'user',
    provider: 'google',
    oauthMode: 'confidential',
    scopes: GOOGLE_CALENDAR_SCOPES,
    adminOnly: false,
    sortOrder: 10,
    docsUrl: 'https://developers.google.com/workspace/calendar/api/guides/configure-mcp-server',
  },
  {
    key: 'gmail',
    name: 'Gmail',
    description: 'Search and read email, prepare drafts, and update labels after you confirm.',
    serverUrl: 'https://gmailmcp.googleapis.com/mcp/v1self',
    transport: 'streamable-http',
    authType: 'oauth',
    scope: 'user',
    provider: 'google',
    oauthMode: 'confidential',
    scopes: GMAIL_SCOPES,
    toolDenylist: ['create_filter', 'list_filters'],
    adminOnly: false,
    sortOrder: 20,
    docsUrl: 'https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server',
  },
  {
    key: 'notion',
    name: 'Notion',
    description: 'Search and update Notion pages and databases that you grant access to.',
    serverUrl: 'https://mcp.notion.com/mcp',
    transport: 'streamable-http',
    authType: 'oauth',
    scope: 'user',
    provider: 'notion',
    oauthMode: 'dcr',
    scopes: [],
    adminOnly: false,
    sortOrder: 30,
    docsUrl: 'https://developers.notion.com/docs/mcp',
  },
  {
    key: 'github',
    name: 'GitHub',
    description:
      'Read repositories, issues, pull requests, and actions. Changes require confirmation.',
    serverUrl: 'https://api.githubcopilot.com/mcp/',
    transport: 'streamable-http',
    authType: 'api_key',
    scope: 'user',
    provider: 'github',
    credentialLabel: 'GitHub fine-grained personal access token',
    credentialHelp:
      'Create a token at github.com/settings/tokens with read access to the repositories you want to use. Write actions require repo access and confirmation.',
    headers: {
      'X-MCP-Toolsets': 'repos,issues,pull_requests,actions',
    },
    adminOnly: false,
    sortOrder: 40,
    docsUrl: 'https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp',
  },
  {
    key: 'kapso',
    name: 'Kapso (admin only)',
    description:
      'Project diagnostics for WhatsApp numbers, templates, webhooks, workflows, and functions.',
    serverUrl: 'https://api.kapso.ai/mcp',
    transport: 'streamable-http',
    authType: 'system_api_key',
    scope: 'system',
    provider: 'kapso',
    adminOnly: true,
    toolAllowlist: DEFAULT_KAPSO_TOOL_ALLOWLIST,
    sortOrder: 50,
    docsUrl: 'https://docs.kapso.ai',
  },
];

export const INTEGRATIONS_BY_KEY = new Map(
  INTEGRATION_CATALOG.map((integration) => [integration.key, integration])
);

export function getCatalogEntry(key) {
  return INTEGRATIONS_BY_KEY.get(key) ?? null;
}
