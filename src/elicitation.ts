/** Validation and response serialization for ACP elicitation/create form requests. */

export interface ElicitationProperty {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
}

export interface ElicitationRequest {
  message?: string;
  requestedSchema?: {
    type?: string;
    properties?: Record<string, ElicitationProperty>;
    required?: string[];
  };
}

export type ElicitationAction = 'accept' | 'decline' | 'cancel';

export function elicitationFields(request: ElicitationRequest): Array<{
  key: string;
  type: 'enum' | 'boolean' | 'number' | 'string';
  title: string;
  description?: string;
  options?: string[];
  required: boolean;
  default?: unknown;
}> {
  const schema = request?.requestedSchema;
  if (!schema || typeof schema !== 'object' || !schema.properties || typeof schema.properties !== 'object') return [];
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(schema.properties).filter(([, prop]) => prop && typeof prop === 'object').map(([key, prop]) => {
    const type = Array.isArray(prop.enum)
      ? 'enum'
      : prop.type === 'boolean'
        ? 'boolean'
        : prop.type === 'number' || prop.type === 'integer'
          ? 'number'
          : 'string';
    return {
      key,
      type,
      title: prop.title || key,
      description: prop.description,
      options: Array.isArray(prop.enum) ? prop.enum.map(String) : undefined,
      required: required.has(key),
      default: prop.default,
    };
  });
}

export function validateElicitationContent(
  request: ElicitationRequest,
  content: Record<string, unknown>,
): { ok: boolean; errors: string[]; content: Record<string, unknown> } {
  const errors: string[] = [];
  const normalized: Record<string, unknown> = {};
  for (const field of elicitationFields(request)) {
    const raw = content[field.key];
    const missing = raw === undefined || raw === null || raw === '';
    if (missing) {
      if (field.required) errors.push(`${field.title} is required`);
      continue;
    }
    if (field.type === 'boolean') {
      if (typeof raw === 'boolean') normalized[field.key] = raw;
      else if (raw === 'true' || raw === 'false') normalized[field.key] = raw === 'true';
      else errors.push(`${field.title} must be true or false`);
    } else if (field.type === 'number') {
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (Number.isFinite(n)) normalized[field.key] = n;
      else errors.push(`${field.title} must be a number`);
    } else if (field.type === 'enum') {
      const value = String(raw);
      if (field.options?.includes(value)) normalized[field.key] = value;
      else errors.push(`${field.title} must be one of the listed options`);
    } else {
      normalized[field.key] = String(raw);
    }
  }
  return { ok: errors.length === 0, errors, content: normalized };
}

export function serializeElicitationResponse(
  action: ElicitationAction,
  request?: ElicitationRequest,
  content: Record<string, unknown> = {},
): { action: ElicitationAction; content?: Record<string, unknown> } {
  if (action !== 'accept') return { action };
  if (!request) return { action, content };
  const checked = validateElicitationContent(request, content);
  return { action, content: checked.content };
}
