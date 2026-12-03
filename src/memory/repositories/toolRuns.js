import { getDb } from '../db.js';

export function recordToolRun({
  userId,
  conversationId = null,
  toolName,
  input = null,
  output = null,
  status,
  error = null,
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO tool_runs
         (user_id, conversation_id, tool_name, input_json, output_json, status, error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      userId,
      conversationId,
      toolName,
      input == null ? null : JSON.stringify(input),
      output == null ? null : JSON.stringify(output),
      status,
      error == null ? null : String(error).slice(0, 1000)
    );

  return Number(info.lastInsertRowid);
}
