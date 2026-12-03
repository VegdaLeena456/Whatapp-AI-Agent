import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config } from '../config/index.js';

const CLIENT_INFO = { name: 'whatsapp-ai-agent', version: '0.1.0' };

function timeoutOptions(timeoutMs) {
  return { timeout: timeoutMs ?? config.integrations.requestTimeoutMs };
}

function cleanText(value, max = 12000) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max)}\n…[truncated]` : text;
}

function extractContent(content) {
  if (!Array.isArray(content)) return { texts: [] };
  const texts = [];
  const other = [];
  for (const part of content) {
    if (part?.type === 'text') texts.push(String(part.text ?? ''));
    else if (part?.type) other.push(part.type);
  }
  return { texts, other };
}

function normalizeResult(result) {
  if (!result || typeof result !== 'object') return { ok: true };

  const { texts, other } = extractContent(result.content);
  const text = cleanText(texts.join('\n').trim());

  if (result.isError) {
    throw new Error(text || 'MCP tool returned an error');
  }

  if (result.structuredContent && typeof result.structuredContent === 'object') {
    let structured = result.structuredContent;
    try {
      const serialized = JSON.stringify(structured);
      if (serialized.length > 20000) {
        structured = { truncated: true, preview: cleanText(serialized, 12000) };
      }
    } catch {
      structured = { truncated: true, ...(text ? { _text: text } : {}) };
    }
    return { ...structured, ...(text ? { _text: text } : {}) };
  }

  if (text) {
    const trimmed = text.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        return JSON.parse(trimmed);
      } catch {
        // return the text below
      }
    }
    return other.length > 0 ? { text, otherContentTypes: other } : { text };
  }

  if (other.length > 0) return { contentType: other };
  return { ok: true };
}

async function withClient({ serverUrl, headers = {}, timeoutMs }, fn) {
  const transport = new StreamableHTTPClientTransport(new URL(serverUrl), {
    requestInit: {
      headers: {
        'user-agent': 'whatsapp-ai-agent/0.1.0',
        ...headers,
      },
    },
  });
  const client = new Client(CLIENT_INFO, { capabilities: {} });

  try {
    await client.connect(transport, timeoutOptions(timeoutMs));
    return await fn(client);
  } catch (error) {
    const status = Number(error?.code ?? error?.status);
    if (status === 401 || /unauthorized|invalid_token|401/i.test(String(error?.message ?? ''))) {
      error.code = 'unauthorized';
    }
    throw error;
  } finally {
    try {
      await client.close();
    } catch {
      // best-effort cleanup
    }
  }
}

export async function listMcpTools({ serverUrl, headers, timeoutMs }) {
  return withClient({ serverUrl, headers, timeoutMs }, async (client) => {
    const tools = [];
    let cursor;
    for (let page = 0; page < 20; page += 1) {
      const result = await client.listTools(
        cursor ? { cursor } : undefined,
        timeoutOptions(timeoutMs)
      );
      tools.push(...(result?.tools ?? []));
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  });
}

export async function callMcpTool({ serverUrl, headers, name, args = {}, timeoutMs }) {
  return withClient({ serverUrl, headers, timeoutMs }, async (client) => {
    const result = await client.callTool(
      { name, arguments: args ?? {} },
      undefined,
      timeoutOptions(timeoutMs)
    );
    return normalizeResult(result);
  });
}

export async function probeMcpServer({ serverUrl, headers, timeoutMs }) {
  return withClient({ serverUrl, headers, timeoutMs }, async (client) => {
    const result = await client.listTools(undefined, timeoutOptions(timeoutMs));
    return {
      toolCount: result?.tools?.length ?? 0,
      tools: (result?.tools ?? []).map((tool) => tool.name),
      serverVersion: client.getServerVersion?.() ?? null,
      capabilities: client.getServerCapabilities?.() ?? null,
    };
  });
}
