import { modelsToSchemas, toJsonSchema } from './schema.js';

const REF = '#/components/schemas/';

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

const STATUS_TEXT = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  301: 'Moved Permanently',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  422: 'Unprocessable Entity',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export const SECURITY_SCHEMES = {
  bearer: (auth) => ({ key: 'bearerAuth', scheme: { type: 'http', scheme: 'bearer', ...(auth.bearerFormat && { bearerFormat: auth.bearerFormat }) } }),
  basic: () => ({ key: 'basicAuth', scheme: { type: 'http', scheme: 'basic' } }),
  apiKey: (auth) => ({ key: 'apiKeyAuth', scheme: { type: 'apiKey', in: auth.in || 'header', name: auth.name || 'X-API-Key' } }),
};

/** Accepts Express-style `:id` segments and returns OpenAPI-style `{id}`. */
export function normalizePath(path) {
  return String(path || '').trim().replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
}

export function pathTemplateParams(path) {
  return [...normalizePath(path).matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
}

function pascal(word) {
  return word.replace(/(^|[^A-Za-z0-9])([A-Za-z0-9])/g, (_, __, c) => c.toUpperCase());
}

export function defaultOperationId(method, path) {
  const parts = normalizePath(path)
    .split('/')
    .filter(Boolean)
    .map((seg) => {
      const param = seg.match(/^\{(.+)\}$/);
      return param ? `By${pascal(param[1])}` : pascal(seg);
    });
  return method.toLowerCase() + parts.join('');
}

export function toOpenApi(protocol) {
  const spec = protocol.spec || {};
  const doc = {
    openapi: '3.1.0',
    info: {
      title: protocol.name,
      version: protocol.version || '1.0.0',
      ...(protocol.description && { description: protocol.description }),
    },
  };

  const servers = (spec.servers || []).filter((s) => s.url);
  if (servers.length) doc.servers = servers.map((s) => ({ url: s.url, ...(s.description && { description: s.description }) }));

  const tags = [...new Set((spec.endpoints || []).flatMap((e) => e.tags || []).filter(Boolean))];
  if (tags.length) doc.tags = tags.map((name) => ({ name }));

  const security = spec.auth && SECURITY_SCHEMES[spec.auth.type]?.(spec.auth);
  if (security) doc.security = [{ [security.key]: [] }];

  doc.paths = {};
  const usedIds = new Set();
  for (const ep of spec.endpoints || []) {
    const method = (ep.method || 'GET').toLowerCase();
    const path = normalizePath(ep.path) || '/';

    let operationId = ep.operationId || defaultOperationId(method, path);
    for (let n = 2; usedIds.has(operationId); n++) operationId = `${ep.operationId || defaultOperationId(method, path)}${n}`;
    usedIds.add(operationId);

    const op = { operationId };
    if (ep.summary) op.summary = ep.summary;
    if (ep.description) op.description = ep.description;
    if (ep.tags?.length) op.tags = ep.tags.filter(Boolean);
    if (security && ep.auth === false) op.security = [];

    const params = (ep.parameters || []).filter((p) => p.name);
    if (params.length) {
      op.parameters = params.map((p) => ({
        name: p.name,
        in: p.in || 'query',
        required: p.in === 'path' ? true : !!p.required,
        ...(p.description && { description: p.description }),
        schema: toJsonSchema(p.schema || { type: 'string' }, REF),
      }));
    }

    if (ep.requestBody) {
      const rb = ep.requestBody;
      op.requestBody = {
        ...(rb.description && { description: rb.description }),
        required: !!rb.required,
        content: { [rb.contentType || 'application/json']: { schema: toJsonSchema(rb.schema, REF) } },
      };
    }

    op.responses = {};
    for (const r of ep.responses || []) {
      const status = String(r.status || 'default');
      op.responses[status] = { description: r.description || STATUS_TEXT[status] || 'Response' };
      if (r.schema) op.responses[status].content = { [r.contentType || 'application/json']: { schema: toJsonSchema(r.schema, REF) } };
    }
    if (!Object.keys(op.responses).length) op.responses['200'] = { description: 'OK' };

    doc.paths[path] ??= {};
    doc.paths[path][method] = op;
  }

  const schemas = modelsToSchemas(spec.models, REF);
  if (Object.keys(schemas).length || security) {
    doc.components = {};
    if (Object.keys(schemas).length) doc.components.schemas = schemas;
    if (security) doc.components.securitySchemes = { [security.key]: security.scheme };
  }
  return doc;
}
