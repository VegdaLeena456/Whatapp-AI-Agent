import { recordToolRun } from '../memory/repositories/toolRuns.js';
import { logger } from '../utils/logger.js';

const tools = new Map();

export function registerTool(tool) {
  if (!tool?.name || typeof tool.execute !== 'function') {
    throw new Error('A tool requires a name and an execute function');
  }
  tools.set(tool.name, tool);
  return tool;
}

export function getTool(name) {
  return tools.get(name) ?? null;
}

export function listFunctionDeclarations() {
  return [...tools.values()].map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

function logRun({ toolName, args, output, status, error, context, sensitive = false }) {
  if (!context?.userId) return;
  try {
    recordToolRun({
      userId: context.userId,
      conversationId: context.conversationId ?? null,
      toolName,
      input: sensitive ? '[REDACTED]' : args,
      output: sensitive ? '[REDACTED]' : output,
      status,
      error,
    });
  } catch (recordError) {
    logger.warn('Failed to record tool run', { tool: toolName, message: recordError.message });
  }
}

function validate(tool, args) {
  try {
    return tool.validate ? tool.validate(args) : { ok: true, value: args };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function execute({ tool, args, context }) {
  try {
    const result = await tool.execute(args, context ?? {});
    logRun({
      toolName: tool.name,
      args,
      output: result,
      status: 'success',
      context,
      sensitive: Boolean(tool.sensitiveOutput),
    });
    return { status: 'ok', result };
  } catch (error) {
    logRun({ toolName: tool.name, args, output: null, status: 'error', error: error.message, context });
    return { status: 'error', error: error.message };
  }
}

/**
 * Runs a tool by name. Tools flagged with requiresConfirmation are not executed;
 * the caller receives a needs_confirmation result and must ask the user.
 */
export async function runTool({ name, args = {}, context = {}, tool: providedTool = null }) {
  const tool = providedTool ?? tools.get(name);
  if (!tool) {
    logRun({ toolName: name, args, output: null, status: 'error', error: 'Unknown tool', context });
    return { status: 'error', error: `Unknown tool: ${name}` };
  }

  const validation = validate(tool, args);
  if (!validation.ok) {
    logRun({ toolName: name, args, output: null, status: 'error', error: validation.error, context });
    return { status: 'error', error: validation.error };
  }

  if (tool.requiresConfirmation) {
    return {
      status: 'needs_confirmation',
      tool: name,
      args: validation.value,
      summary: tool.summarize ? tool.summarize(validation.value) : null,
    };
  }

  return execute({ tool, args: validation.value, context });
}

/** Executes a tool after the user has explicitly approved it. */
export async function executeConfirmedTool({
  name,
  args = {},
  context = {},
  tool: providedTool = null,
}) {
  const tool = providedTool ?? tools.get(name);
  if (!tool) return { status: 'error', error: `Unknown tool: ${name}` };
  return execute({ tool, args, context });
}
