import { config } from '../config/index.js';
import { calculatorTool } from './calculator.js';
import { currentDatetimeTool } from './datetime.js';
import { getConnectLinkTool, listIntegrationsTool } from './integrations.js';
import { forgetFactTool, listMemoryTool, rememberFactTool } from './memory.js';
import { registerTool } from './registry.js';
import { createReminderTool, listRemindersTool } from './reminders.js';
import {
  completeTaskTool,
  createTodoTool,
  deleteTaskTool,
  getAgendaTool,
  listTasksTool,
} from './tasks.js';
import { webSearchTool } from './webSearch.js';

let initialized = false;

/** Registers all built-in tools once. Web search is only advertised when enabled. */
export function initializeTools() {
  if (initialized) return;
  initialized = true;

  registerTool(currentDatetimeTool);
  registerTool(calculatorTool);
  registerTool(createReminderTool);
  registerTool(listRemindersTool);
  registerTool(createTodoTool);
  registerTool(listTasksTool);
  registerTool(completeTaskTool);
  registerTool(deleteTaskTool);
  registerTool(getAgendaTool);
  registerTool(rememberFactTool);
  registerTool(listMemoryTool);
  registerTool(forgetFactTool);

  if (config.features.webSearch) {
    registerTool(webSearchTool);
  }

  if (config.integrations.enabled) {
    registerTool(getConnectLinkTool);
    registerTool(listIntegrationsTool);
  }
}
