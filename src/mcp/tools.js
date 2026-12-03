import { config } from '../config/index.js';
import { executeMcpTool, findMcpToolForUser, getMcpToolsForUser } from '../integrations/service.js';
import { toolLooksLikeWrite } from './schema.js';

function buildTool(row, { userId, waId }) {
  const isWrite = toolLooksLikeWrite({
    name: row.remote_name,
    annotations: row.annotations,
  });
  const baseDescription = row.description || `${row.integrationName}: ${row.remote_name}`;
  const description = `${row.integrationName}: ${baseDescription}${
    isWrite ? ' Requires user confirmation before it runs.' : ''
  }`.slice(0, 900);

  return {
    name: row.namespaced_name,
    description,
    parameters: row.inputSchema,
    requiresConfirmation: isWrite,
    isMcp: true,
    integrationKey: row.integration_key,
    remoteName: row.remote_name,
    summarize: () => `${row.integrationName}: ${row.remote_name}`,
    async execute(args) {
      return executeMcpTool({
        userId,
        waId,
        namespacedName: row.namespaced_name,
        args,
      });
    },
  };
}

export async function getMcpToolSurface({ userId, waId }) {
  const rows = await getMcpToolsForUser({ userId, waId });
  return rows
    .slice(0, config.integrations.maxToolsTotal)
    .map((row) => buildTool(row, { userId, waId }));
}

export async function getMcpToolForUser({ userId, waId, name }) {
  const found = await findMcpToolForUser({ userId, waId, namespacedName: name });
  if (!found) return null;
  return buildTool(
    { ...found.row, integrationName: found.entry.name },
    { userId, waId }
  );
}
