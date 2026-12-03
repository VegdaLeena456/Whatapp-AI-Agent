import { config } from '../config/index.js';
import {
  createConnectionLink,
  listAvailableIntegrations,
} from '../integrations/service.js';

export const getConnectLinkTool = {
  name: 'get_connect_link',
  description:
    'Create a one-time secure link where this user can connect Google Calendar, Gmail, Notion, or GitHub. Use when the user asks to connect, reconnect, or manage an external app.',
  sensitiveOutput: true,
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
  async execute(_args, { userId }) {
    if (!config.integrations.enabled) {
      throw new Error('External app connections are disabled');
    }
    if (!config.integrations.connectTokenSecret) {
      throw new Error('Connection links are not configured yet');
    }
    const link = createConnectionLink({ userId });
    return {
      url: link.url,
      expiresAt: link.expiresAt,
      message:
        'Send this one-time link to the user. It expires soon and can only be opened once. Never ask for passwords or API keys in chat.',
    };
  },
};

export const listIntegrationsTool = {
  name: 'list_integrations',
  description: 'List external apps connected for this user and their status.',
  parameters: {
    type: 'OBJECT',
    properties: {},
  },
  async execute(_args, { userId, waId }) {
    if (!config.integrations.enabled) return { count: 0, integrations: [] };
    const integrations = listAvailableIntegrations({ userId, waId })
      .filter((integration) => !integration.hidden)
      .map((integration) => ({
        key: integration.key,
        name: integration.name,
        status: integration.status,
        connected: integration.connected,
        system: integration.system,
        accountLabel: integration.accountLabel,
      }));
    return { count: integrations.length, integrations };
  },
};
