import { modelsToSchemas, toJsonSchema } from './schema.js';

const REF = '#/components/schemas/';

export function toOpenRpc(protocol) {
  const spec = protocol.spec || {};
  const doc = {
    openrpc: '1.3.2',
    info: {
      title: protocol.name,
      version: protocol.version || '1.0.0',
      ...(protocol.description && { description: protocol.description }),
    },
  };

  const servers = (spec.servers || []).filter((s) => s.url);
  if (servers.length) {
    doc.servers = servers.map((s, i) => ({ name: s.description || `server${i + 1}`, url: s.url }));
  }

  doc.methods = (spec.methods || []).map((m) => {
    const method = { name: m.name };
    if (m.summary) method.summary = m.summary;
    if (m.description) method.description = m.description;
    method.params = (m.params || [])
      .filter((p) => p.name)
      .map((p) => ({
        name: p.name,
        ...(p.description && { description: p.description }),
        required: !!p.required,
        schema: toJsonSchema(p.schema, REF),
      }));
    if (!m.notification && m.result) {
      method.result = {
        name: m.result.name || 'result',
        ...(m.result.description && { description: m.result.description }),
        schema: toJsonSchema(m.result.schema, REF),
      };
    }
    const errors = (m.errors || []).filter((e) => e.message);
    if (errors.length) {
      method.errors = errors.map((e) => ({
        code: Number(e.code),
        message: e.message,
        ...(e.description && { data: e.description }),
      }));
    }
    method.paramStructure = spec.paramStructure || 'by-name';
    if (m.notification) method['x-notification'] = true;
    return method;
  });

  const schemas = modelsToSchemas(spec.models, REF);
  if (Object.keys(schemas).length) doc.components = { schemas };
  return doc;
}
