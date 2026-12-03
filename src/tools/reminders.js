import { config } from '../config/index.js';
import { createTask, listTasks } from '../memory/repositories/tasks.js';
import { formatDateTime } from '../utils/datetime.js';

export const createReminderTool = {
  name: 'create_reminder',
  description:
    'Create a reminder for the user. Use only when the user has given a clear title and date/time. This action requires the user to confirm before it is saved.',
  requiresConfirmation: true,
  parameters: {
    type: 'OBJECT',
    properties: {
      title: { type: 'STRING', description: 'Short title of the reminder' },
      due_at: {
        type: 'STRING',
        description:
          'When the reminder is due, as ISO 8601 with timezone offset, for example 2026-12-03T09:00:00+05:30',
      },
      details: { type: 'STRING', description: 'Optional extra details' },
    },
    required: ['title', 'due_at'],
  },
  validate(args) {
    const title = String(args?.title ?? '').trim();
    if (!title) return { ok: false, error: 'title is required' };
    if (title.length > 200) return { ok: false, error: 'title must be 200 characters or fewer' };

    const rawDue = String(args?.due_at ?? '').trim();
    const due = new Date(rawDue);
    if (!rawDue || Number.isNaN(due.getTime())) {
      return { ok: false, error: 'due_at must be a valid ISO 8601 date and time' };
    }
    if (due.getTime() < Date.now() - 60_000) {
      return { ok: false, error: 'due_at must be in the future' };
    }

    const details =
      args?.details == null ? null : String(args.details).trim().slice(0, 1000) || null;

    return { ok: true, value: { title, dueAt: due.toISOString(), details } };
  },
  summarize(value) {
    return `Set reminder "${value.title}" for ${formatDateTime(value.dueAt)} (${config.agent.timezone})`;
  },
  async execute(value, { userId }) {
    const task = createTask({
      userId,
      kind: 'reminder',
      title: value.title,
      details: value.details,
      dueAt: value.dueAt,
    });
    return { taskId: task.id, title: task.title, dueAt: task.due_at, status: task.status };
  },
};

export const listRemindersTool = {
  name: 'list_reminders',
  description: "List the user's pending reminders.",
  parameters: {
    type: 'OBJECT',
    properties: {
      limit: { type: 'INTEGER', description: 'Maximum number of reminders to return (default 10)' },
    },
  },
  validate(args) {
    const limit = args?.limit == null ? 10 : Number(args.limit);
    if (!Number.isFinite(limit) || limit < 1) {
      return { ok: false, error: 'limit must be a positive number' };
    }
    return { ok: true, value: { limit: Math.min(Math.floor(limit), 25) } };
  },
  async execute({ limit }, { userId }) {
    const tasks = listTasks({ userId, kind: 'reminder', limit });
    return {
      count: tasks.length,
      reminders: tasks.map((task) => ({
        id: task.id,
        title: task.title,
        dueAt: task.due_at,
        details: task.details,
        status: task.status,
      })),
    };
  },
};
