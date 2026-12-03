import { config } from '../config/index.js';
import {
  createTask,
  getTaskForUser,
  listTasks,
  listTasksDueBetween,
  updateTaskStatusForUser,
} from '../memory/repositories/tasks.js';
import { formatDateTime, getCurrentDatetime, isValidTimeZone } from '../utils/datetime.js';

const KINDS = new Set(['todo', 'reminder', 'event']);

function normalizeTaskId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeDate(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    return { ok: false, error: 'date must use YYYY-MM-DD format' };
  }
  const parsed = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    return { ok: false, error: 'date is not a valid calendar date' };
  }
  return { ok: true, value: text };
}

function offsetForDate(dateText, timeZone) {
  const instant = new Date(`${dateText}T12:00:00Z`);
  const name =
    new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(instant)
      .find((part) => part.type === 'timeZoneName')?.value ?? 'GMT+00:00';
  return name.replace('GMT', '') || '+00:00';
}

function serializeTask(task, timeZone) {
  return {
    id: task.id,
    kind: task.kind,
    title: task.title,
    details: task.details,
    dueAt: task.due_at,
    dueAtLocal: task.due_at ? formatDateTime(task.due_at, timeZone) : null,
    status: task.status,
  };
}

export const createTodoTool = {
  name: 'create_todo',
  description:
    'Create a to-do item for the user. Use this for tasks, chores, and things to do later. An optional due date can be provided.',
  parameters: {
    type: 'OBJECT',
    properties: {
      title: { type: 'STRING', description: 'Short title of the to-do' },
      due_at: {
        type: 'STRING',
        description: 'Optional due time as ISO 8601 with timezone offset',
      },
      details: { type: 'STRING', description: 'Optional extra details' },
    },
    required: ['title'],
  },
  validate(args) {
    const title = String(args?.title ?? '').trim();
    if (!title) return { ok: false, error: 'title is required' };
    if (title.length > 200) return { ok: false, error: 'title must be 200 characters or fewer' };

    const rawDue = String(args?.due_at ?? '').trim();
    let dueAt = null;
    if (rawDue) {
      const parsed = new Date(rawDue);
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, error: 'due_at must be a valid ISO 8601 date and time' };
      }
      dueAt = parsed.toISOString();
    }

    const details =
      args?.details == null ? null : String(args.details).trim().slice(0, 1000) || null;

    return { ok: true, value: { title, dueAt, details } };
  },
  async execute({ title, dueAt, details }, { userId }) {
    const task = createTask({ userId, kind: 'todo', title, dueAt, details });
    return {
      taskId: task.id,
      kind: task.kind,
      title: task.title,
      dueAt: task.due_at,
      status: task.status,
    };
  },
};

export const listTasksTool = {
  name: 'list_tasks',
  description:
    "List the user's pending tasks (to-dos, reminders, and events). Use this to find task ids before completing or deleting a task.",
  parameters: {
    type: 'OBJECT',
    properties: {
      kind: { type: 'STRING', description: 'Optional filter: todo, reminder, or event' },
      limit: { type: 'INTEGER', description: 'Maximum tasks to return (default 10, max 50)' },
    },
  },
  validate(args) {
    const rawKind = String(args?.kind ?? '').trim().toLowerCase();
    const kind = rawKind || null;
    if (kind && !KINDS.has(kind)) {
      return { ok: false, error: 'kind must be todo, reminder, or event' };
    }

    const limit = args?.limit == null ? 10 : Number(args.limit);
    if (!Number.isFinite(limit) || limit < 1) {
      return { ok: false, error: 'limit must be a positive number' };
    }

    return { ok: true, value: { kind, limit: Math.min(Math.floor(limit), 50) } };
  },
  async execute({ kind, limit }, { userId }) {
    const tasks = listTasks({ userId, kind, status: 'pending', limit });
    return {
      count: tasks.length,
      tasks: tasks.map((task) => serializeTask(task, config.agent.timezone)),
    };
  },
};

export const completeTaskTool = {
  name: 'complete_task',
  description:
    "Mark one of the user's tasks as done. Get the task id from list_tasks or get_agenda first. This does not require confirmation.",
  parameters: {
    type: 'OBJECT',
    properties: {
      task_id: { type: 'INTEGER', description: 'The numeric task id' },
    },
    required: ['task_id'],
  },
  validate(args) {
    const taskId = normalizeTaskId(args?.task_id);
    if (!taskId) return { ok: false, error: 'task_id must be a positive integer' };
    return { ok: true, value: { taskId } };
  },
  async execute({ taskId }, { userId }) {
    const task = getTaskForUser({ id: taskId, userId });
    if (!task) throw new Error('Task not found');

    if (task.status === 'done') {
      return { taskId: task.id, title: task.title, status: 'done', alreadyDone: true };
    }
    if (task.status !== 'pending') {
      throw new Error(`Task is already ${task.status}`);
    }

    updateTaskStatusForUser({ id: taskId, userId, status: 'done' });
    return { taskId: task.id, title: task.title, status: 'done' };
  },
};

export const deleteTaskTool = {
  name: 'delete_task',
  description:
    "Remove (cancel) one of the user's tasks. This requires confirmation. It does not hard-delete data. Get the task id from list_tasks or get_agenda first.",
  requiresConfirmation: true,
  parameters: {
    type: 'OBJECT',
    properties: {
      task_id: { type: 'INTEGER', description: 'The numeric task id' },
    },
    required: ['task_id'],
  },
  validate(args) {
    const taskId = normalizeTaskId(args?.task_id);
    if (!taskId) return { ok: false, error: 'task_id must be a positive integer' };
    return { ok: true, value: { taskId } };
  },
  summarize({ taskId }) {
    return `Delete task #${taskId}`;
  },
  async execute({ taskId }, { userId }) {
    const task = getTaskForUser({ id: taskId, userId });
    if (!task) throw new Error('Task not found');

    if (task.status === 'cancelled') {
      return { taskId: task.id, title: task.title, status: 'cancelled', alreadyCancelled: true };
    }
    if (task.status === 'done') {
      throw new Error('Task is already done');
    }

    updateTaskStatusForUser({ id: taskId, userId, status: 'cancelled' });
    return { taskId: task.id, title: task.title, status: 'cancelled' };
  },
};

export const getAgendaTool = {
  name: 'get_agenda',
  description:
    'Show tasks due on a specific day (default today) in the user\'s timezone. Use for questions like "what do I have today" or "my schedule".',
  parameters: {
    type: 'OBJECT',
    properties: {
      date: { type: 'STRING', description: 'Optional day as YYYY-MM-DD; defaults to today' },
      timezone: { type: 'STRING', description: 'Optional IANA timezone, e.g. Asia/Kolkata' },
    },
  },
  validate(args) {
    const timeZone = String(args?.timezone ?? '').trim() || config.agent.timezone;
    if (!isValidTimeZone(timeZone)) {
      return { ok: false, error: 'timezone is not a valid IANA timezone' };
    }

    let date = null;
    if (args?.date != null && String(args.date).trim()) {
      const normalized = normalizeDate(args.date);
      if (!normalized.ok) return normalized;
      date = normalized.value;
    }

    return { ok: true, value: { date, timeZone } };
  },
  async execute({ date, timeZone }, { userId }) {
    const day = date ?? getCurrentDatetime(timeZone).localIso.slice(0, 10);
    const offset = offsetForDate(day, timeZone);
    const startIso = new Date(`${day}T00:00:00${offset}`).toISOString();
    const endIso = new Date(`${day}T23:59:59.999${offset}`).toISOString();

    const tasks = listTasksDueBetween({ userId, startIso, endIso, limit: 50 });
    return {
      date: day,
      timezone: timeZone,
      count: tasks.length,
      tasks: tasks.map((task) => serializeTask(task, timeZone)),
    };
  },
};
