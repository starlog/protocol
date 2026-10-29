// Converts the editor's schema nodes into JSON Schema and human-readable summaries.

export function parseExample(value) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Example value of a node; for strings, text like "64250.50" stays a string rather than becoming a number. */
function exampleFor(node) {
  const parsed = parseExample(node.example);
  if (node.type === 'string' && parsed !== undefined && typeof parsed !== 'string') return node.example;
  return parsed;
}

function withMeta(out, node) {
  if (node.description) out.description = node.description;
  const example = exampleFor(node);
  if (example !== undefined) out.examples = [example];
  return out;
}

export function toJsonSchema(node, refBase) {
  if (!node || !node.type || node.type === 'any') return withMeta({}, node || {});

  if (node.type === 'ref') {
    const target = { $ref: refBase + node.ref };
    if (node.nullable) return withMeta({ anyOf: [target, { type: 'null' }] }, node);
    return withMeta(target, node);
  }

  const out = { type: node.nullable ? [node.type, 'null'] : node.type };

  if (node.type === 'object') {
    const props = (node.properties || []).filter((p) => p.name);
    out.properties = {};
    for (const p of props) out.properties[p.name] = toJsonSchema(p.schema, refBase);
    const required = props.filter((p) => p.required).map((p) => p.name);
    if (required.length) out.required = required;
  } else if (node.type === 'array') {
    out.items = toJsonSchema(node.items, refBase);
  } else {
    if (node.format) out.format = node.format;
    if (Array.isArray(node.enum) && node.enum.length) {
      out.enum = node.type === 'string' ? node.enum : node.enum.map((v) => parseExample(v));
    }
  }
  return withMeta(out, node);
}

export function modelsToSchemas(models, refBase) {
  const schemas = {};
  for (const m of models || []) {
    if (!m.name) continue;
    const schema = toJsonSchema(m.schema, refBase);
    schemas[m.name] = m.description && !schema.description ? { description: m.description, ...schema } : schema;
  }
  return schemas;
}

/** Calls visit(node, path) for every node in the tree. */
export function walkSchema(node, visit, path = []) {
  if (!node) return;
  visit(node, path);
  if (node.type === 'object') {
    for (const p of node.properties || []) walkSchema(p.schema, visit, [...path, p.name || '?']);
  } else if (node.type === 'array') {
    walkSchema(node.items, visit, [...path, '[]']);
  }
}

/** Short type label such as `string(uuid)`, `Item[]` or `object`. */
export function typeLabel(node) {
  if (!node || !node.type) return 'any';
  let label;
  switch (node.type) {
    case 'ref':
      label = node.ref || '?';
      break;
    case 'array':
      label = `${typeLabel(node.items)}[]`;
      break;
    default:
      label = node.format ? `${node.type}(${node.format})` : node.type;
      if (node.enum?.length) label += ` enum: ${node.enum.join(' | ')}`;
  }
  return node.nullable ? `${label} | null` : label;
}

/** Flattens nested object fields into rows with dotted names, for docs tables. */
export function flattenFields(node, prefix = '') {
  const rows = [];
  let target = node;
  let base = prefix;
  if (target?.type === 'array' && target.items?.type === 'object') {
    target = target.items;
    base = prefix ? `${prefix}[]` : '[]';
  }
  if (target?.type !== 'object') return rows;
  for (const p of target.properties || []) {
    if (!p.name) continue;
    const name = base ? `${base}.${p.name}` : p.name;
    rows.push({ name, type: typeLabel(p.schema), required: !!p.required, description: p.schema?.description || '' });
    rows.push(...flattenFields(p.schema, name));
  }
  return rows;
}
