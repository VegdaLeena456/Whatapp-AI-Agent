import { createHash } from 'node:crypto';

const TYPE_MAP = {
  object: 'OBJECT',
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
  null: 'STRING',
};

function truncate(value, max) {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function resolveRef(ref, root) {
  if (!ref || typeof ref !== 'string' || !ref.startsWith('#/')) return null;
  const parts = ref
    .slice(2)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current = root;
  for (const part of parts) {
    if (!current || typeof current !== 'object' || !(part in current)) return null;
    current = current[part];
  }
  return current ?? null;
}

function inferType(schema) {
  if (schema?.type) {
    if (Array.isArray(schema.type)) {
      const nonNull = schema.type.find((type) => type !== 'null');
      return nonNull ?? 'string';
    }
    return schema.type;
  }
  if (schema?.properties) return 'object';
  if (schema?.items) return 'array';
  if (schema?.enum?.length) return 'string';
  if (schema?.anyOf || schema?.oneOf) return null;
  return 'string';
}

/**
 * Converts a JSON Schema into the subset Gemini function declarations accept.
 * Unknown keywords are intentionally dropped rather than forwarded.
 */
export function toGeminiSchema(schema, root = schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 12) {
    return { type: 'STRING' };
  }

  if (schema.$ref) {
    const resolved = resolveRef(schema.$ref, root);
    return resolved ? toGeminiSchema(resolved, root, depth + 1) : { type: 'STRING' };
  }

  if (Array.isArray(schema.allOf) && schema.allOf.length > 0) {
    const merged = { ...schema };
    delete merged.allOf;
    merged.properties = { ...(schema.properties ?? {}) };
    merged.required = [...(schema.required ?? [])];
    for (const part of schema.allOf) {
      const resolved = part?.$ref ? resolveRef(part.$ref, root) ?? part : part;
      if (resolved?.properties) Object.assign(merged.properties, resolved.properties);
      if (Array.isArray(resolved?.required)) merged.required.push(...resolved.required);
    }
    return toGeminiSchema(merged, root, depth + 1);
  }

  const union = schema.anyOf ?? schema.oneOf;
  if (Array.isArray(union) && union.length > 0) {
    const converted = union
      .map((entry) => (entry?.$ref ? resolveRef(entry.$ref, root) ?? entry : entry))
      .filter((entry) => entry?.type !== 'null')
      .map((entry) => toGeminiSchema(entry, root, depth + 1));
    const nullable = union.some((entry) => entry?.type === 'null') || schema.nullable === true;
    if (converted.length === 1) {
      return { ...converted[0], ...(nullable ? { nullable: true } : {}) };
    }
    if (converted.length > 1) {
      return {
        ...(schema.description ? { description: truncate(schema.description, 500) } : {}),
        ...(nullable ? { nullable: true } : {}),
        anyOf: converted,
      };
    }
  }

  const type = inferType(schema);
  const output = {};

  if (type && TYPE_MAP[type]) output.type = TYPE_MAP[type];
  if (schema.description) output.description = truncate(schema.description, 500);
  if (schema.format && typeof schema.format === 'string') output.format = schema.format;
  if (schema.nullable === true || (Array.isArray(schema.type) && schema.type.includes('null'))) {
    output.nullable = true;
  }

  const enumValues = Array.isArray(schema.enum)
    ? schema.enum.filter((value) => typeof value === 'string')
    : typeof schema.const === 'string'
      ? [schema.const]
      : null;
  if (enumValues?.length) output.enum = enumValues;

  for (const key of ['minimum', 'maximum', 'minItems', 'maxItems', 'minLength', 'maxLength']) {
    if (typeof schema[key] === 'number') output[key] = schema[key];
  }
  if (typeof schema.pattern === 'string') output.pattern = schema.pattern;

  if (output.type === 'OBJECT' || schema.properties) {
    const properties = {};
    for (const [name, property] of Object.entries(schema.properties ?? {})) {
      properties[name] = toGeminiSchema(property, root, depth + 1);
    }
    if (Object.keys(properties).length > 0) {
      output.type = output.type ?? 'OBJECT';
      output.properties = properties;
      output.propertyOrdering = Object.keys(properties);
    }
    if (Array.isArray(schema.required)) {
      const required = schema.required.filter((name) => Object.hasOwn(properties, name));
      if (required.length > 0) output.required = required;
    }
  }

  if (output.type === 'ARRAY' || schema.items) {
    output.type = output.type ?? 'ARRAY';
    output.items = toGeminiSchema(schema.items ?? {}, root, depth + 1);
  }

  if (!output.type && !output.anyOf) output.type = 'STRING';
  return output;
}

export function sanitizeToolName(value) {
  return String(value ?? '')
    .replace(/[^a-zA-Z0-9_]/g, '_')
    .replace(/^([0-9])/, '_$1')
    .slice(0, 64);
}

export function namespacedToolName(integrationKey, remoteName) {
  const base = sanitizeToolName(`${integrationKey}__${remoteName}`);
  if (base.length <= 64) return base;
  const hash = createHash('sha1')
    .update(`${integrationKey}:${remoteName}`)
    .digest('hex')
    .slice(0, 8);
  return `${base.slice(0, 55)}_${hash}`;
}

const WRITE_NAME =
  /(^|_)(create|update|delete|remove|send|reply|forward|archive|unarchive|trash|untrash|move|modify|merge|close|reopen|assign|add|set|write|upload|share|unshare|invite|accept|decline|respond|complete|run|trigger|cancel|schedule|draft|label|unlabel|filter|append|insert|patch|put|push|fork|submit|post|duplicate|restore|dismiss|request|mark|reorder|rename|transfer|publish|unpublish|replace|sync|clear)(_|$)/i;

const READ_ONLY_EXCEPTIONS = new Set(['check_whatsapp_number_health']);

export function toolLooksLikeWrite(tool) {
  if (READ_ONLY_EXCEPTIONS.has(String(tool?.name ?? ''))) return false;
  if (tool?.annotations?.readOnlyHint === true) return false;
  if (tool?.annotations?.destructiveHint === true) return true;
  if (tool?.annotations?.readOnlyHint === false) return true;
  return WRITE_NAME.test(String(tool?.name ?? ''));
}

export function convertMcpTool(integration, tool) {
  return {
    integrationKey: integration.key,
    remoteName: tool.name,
    namespacedName: namespacedToolName(integration.key, tool.name),
    description: truncate(tool.description || `${integration.name}: ${tool.name}`, 900),
    inputSchema: toGeminiSchema(tool.inputSchema ?? { type: 'object', properties: {} }),
    annotations: tool.annotations ?? null,
    isWrite: toolLooksLikeWrite(tool),
  };
}

export function filterMcpTools(
  integration,
  tools,
  { allowlist = null, denylist = null, allowWrite = true, limit = 40 } = {}
) {
  const allowed = allowlist?.length ? new Set(allowlist) : null;
  const denied = denylist?.length ? new Set(denylist) : null;
  return tools
    .filter((tool) => tool && typeof tool.name === 'string' && tool.name.length > 0)
    .filter((tool) => (allowed ? allowed.has(tool.name) : true))
    .filter((tool) => (denied ? !denied.has(tool.name) : true))
    .filter((tool) => (allowWrite ? true : !toolLooksLikeWrite(tool)))
    .slice(0, Math.max(1, limit));
}
