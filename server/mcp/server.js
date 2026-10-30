import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { HTTP_METHODS, normalizePath } from '../generators/openapi.js';
import { HttpError, PROTOCOL_TYPES, newId } from '../model.js';
import { ENVELOPES, closePacket, handshake, messagePacket, toHex, wireSettings } from '../../shared/wire.js';
import { bumpVersion } from '../versioning.js';
import { countRefs, inferJsonSchema, preserveIds, renameRefs, specForClient, specFromClient, toNode } from './convert.js';

const INSTRUCTIONS = `Protocol Designer stores API protocol designs (REST, JSON-RPC 2.0, WebSocket) and exports them as OpenAPI 3.1, OpenRPC 1.3 or AsyncAPI 3.0, with GitHub commit/pull.

Workflow: list_protocols or create_protocol → add models (upsert_model) and items (upsert_endpoint / upsert_method / upsert_channel + upsert_message) → validate_protocol → export_protocol to review → release_version (immutable semver snapshot, optionally committed + git-tagged) or github_commit.

WebSocket wire level: set_wire_format chooses the JSON envelope; describe_ws_packets shows the RFC 6455 frame of each message (bit-level header fields, hex bytes, byte offsets of payload fields) and the connection sequence.

Versions: list_versions, get_version, diff_versions (between two versions or a version and "current"; reports breaking changes and the suggested semver bump), tag_version, delete_version.

- Refer to a protocol by its id or exact name.
- Every "schema"/"payload" argument is plain JSON Schema. Reference a model with {"$ref": "#/components/schemas/Name"} or just the string "Name". Use type ["string","null"] or anyOf [..., {"type":"null"}] for nullable.
- upsert_* tools create the item when no match exists, otherwise update it; omitted fields are kept.
- Each change returns the protocol's validation issues; errors block github_commit.
- Changes are saved immediately. Someone editing the same protocol in the web UI will be asked to reload.`;

const protocolRef = z.string().describe('Protocol id or exact name');
const readmeLanguage = z.enum(['ko', 'en']).optional().describe('Language of the repository README.md; defaults to the language last used in the web UI');
const schemaArg = z
  .union([z.record(z.string(), z.any()), z.string()])
  .describe('JSON Schema, or a model name to reference');

const text = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] });

function summary(doc) {
  return { id: doc._id, name: doc.name, type: doc.type, version: doc.version, revision: doc.revision };
}

function protocolView(doc) {
  return {
    ...summary(doc),
    description: doc.description,
    updatedAt: doc.updatedAt,
    github: doc.github || null,
    spec: specForClient(doc.type, doc.spec),
  };
}

function requireType(doc, type) {
  if (doc.type !== type) throw new HttpError(400, `"${doc.name}" is a ${doc.type} protocol; this tool only works on ${type} protocols`);
}

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

const toParam = (p, rest) => ({
  id: newId(),
  name: p.name,
  ...(rest && { in: p.in || 'query' }),
  required: rest && p.in === 'path' ? true : !!p.required,
  description: p.description || '',
  schema: toNode(p.schema || { type: 'string' }),
});

export function createMcpServer(service, { version = '0.1.0' } = {}) {
  const server = new McpServer({ name: 'protocol-designer', version }, { instructions: INSTRUCTIONS });

  const tool = (name, config, handler) =>
    server.registerTool(name, config, async (args) => {
      try {
        return text(await handler(args));
      } catch (err) {
        const details = err.details ? `\n${JSON.stringify(err.details, null, 2)}` : '';
        return { ...text(`Error: ${err.message}${details}`), isError: true };
      }
    });

  /** Applies a spec change and returns the saved protocol with its validation issues. */
  async function change(ref, mutate) {
    const target = await service.resolveProtocol(ref);
    let output;
    const doc = await service.mutateProtocol(target._id, async (current) => {
      const result = await mutate(current);
      output = result.output;
      return result.next.spec ? { ...result.next, spec: preserveIds(current.spec, result.next.spec) } : result.next;
    });
    return { protocol: summary(doc), ...(output !== undefined && { result: output }), issues: service.validate(doc) };
  }

  const read = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
  const destructive = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };

  // ── Protocols ────────────────────────────────────────────────────────────────

  tool('list_protocols', { title: 'List protocols', description: 'List all protocol designs with type, version, item count and GitHub sync state.', annotations: read }, async () =>
    (await service.listProtocols()).map((p) => ({
      id: p._id,
      name: p.name,
      type: p.type,
      version: p.version,
      description: p.description,
      items: p.itemCount,
      revision: p.revision,
      updatedAt: p.updatedAt,
      github: p.github?.committedRevision == null ? 'never committed' : p.revision > p.github.committedRevision ? `changed since last commit (${p.github.path})` : `in sync (${p.github.path})`,
    })),
  );

  tool(
    'get_protocol',
    { title: 'Get protocol', description: 'Full design of one protocol. Schemas are returned as JSON Schema.', inputSchema: { protocol: protocolRef }, annotations: read },
    async ({ protocol }) => {
      const doc = await service.resolveProtocol(protocol);
      return { ...protocolView(doc), issues: service.validate(doc) };
    },
  );

  tool(
    'create_protocol',
    {
      title: 'Create protocol',
      description: 'Create a new protocol design. With template=true it starts from an example design; otherwise it is empty.',
      inputSchema: {
        name: z.string().min(1),
        type: z.enum(PROTOCOL_TYPES).describe('rest = REST/OpenAPI, jsonrpc = JSON-RPC 2.0/OpenRPC, websocket = WebSocket/AsyncAPI'),
        version: z.string().optional().describe('Defaults to 1.0.0'),
        description: z.string().optional(),
        template: z.boolean().optional().describe('Start from an example design (default false)'),
      },
      annotations: write,
    },
    async ({ template = false, ...args }) => protocolView(await service.createProtocol({ ...args, template })),
  );

  tool(
    'update_protocol_info',
    {
      title: 'Update protocol info',
      description: 'Change the name, version or description of a protocol.',
      inputSchema: { protocol: protocolRef, name: z.string().min(1).optional(), version: z.string().optional(), description: z.string().optional() },
      annotations: write,
    },
    async ({ protocol, ...fields }) => change(protocol, () => ({ next: pick(fields, ['name', 'version', 'description']) })),
  );

  tool(
    'replace_protocol_spec',
    {
      title: 'Replace whole spec',
      description:
        'Replace the entire spec of a protocol in one call, in the same shape get_protocol returns (servers, models, and endpoints / methods / channels). Prefer the item tools for small edits.',
      inputSchema: { protocol: protocolRef, spec: z.record(z.string(), z.any()) },
      annotations: destructive,
    },
    async ({ protocol, spec }) => change(protocol, (doc) => ({ next: { spec: specFromClient(doc.type, spec) } })),
  );

  tool('delete_protocol', { title: 'Delete protocol', description: 'Delete a protocol design. Files already committed to GitHub are not touched.', inputSchema: { protocol: protocolRef }, annotations: destructive }, async ({ protocol }) => {
    const doc = await service.resolveProtocol(protocol);
    await service.deleteProtocol(doc._id);
    return { deleted: summary(doc) };
  });

  tool(
    'duplicate_protocol',
    { title: 'Duplicate protocol', description: 'Copy a protocol into a new one.', inputSchema: { protocol: protocolRef, name: z.string().optional().describe('Defaults to "<name> copy"') }, annotations: write },
    async ({ protocol, name }) => summary(await service.duplicateProtocol((await service.resolveProtocol(protocol))._id, name)),
  );

  tool(
    'import_design',
    {
      title: 'Import design.json',
      description: 'Create a protocol from the contents of a design.json file (format "protocol-designer/v1").',
      inputSchema: { design: z.record(z.string(), z.any()).describe('Parsed design.json object') },
      annotations: write,
    },
    async ({ design }) => summary(await service.importDesign(design)),
  );

  tool(
    'validate_protocol',
    { title: 'Validate protocol', description: 'List validation errors and warnings. Errors block github_commit.', inputSchema: { protocol: protocolRef }, annotations: read },
    async ({ protocol }) => {
      const issues = service.validate(await service.resolveProtocol(protocol));
      return { valid: !issues.some((i) => i.level === 'error'), issues };
    },
  );

  tool(
    'export_protocol',
    {
      title: 'Export generated files',
      description: 'Generate the files that github_commit would write: the spec (openapi.yaml / openrpc.json / asyncapi.yaml), README.md and design.json.',
      inputSchema: { protocol: protocolRef, file: z.string().optional().describe('Only return this file, e.g. "openapi.yaml"') },
      annotations: read,
    },
    async ({ protocol, file }) => {
      const { files } = service.exportDraft(await service.resolveProtocol(protocol));
      if (!file) return files.map((f) => ({ name: f.name, content: f.content }));
      const match = files.find((f) => f.name === file);
      if (!match) throw new HttpError(404, `No file "${file}". Available: ${files.map((f) => f.name).join(', ')}`);
      return match.content;
    },
  );

  // ── Servers & settings ──────────────────────────────────────────────────────

  tool(
    'set_servers',
    {
      title: 'Set servers',
      description: 'Replace the server list. REST/JSON-RPC use http(s):// URLs, WebSocket uses ws:// or wss://.',
      inputSchema: { protocol: protocolRef, servers: z.array(z.object({ url: z.string(), description: z.string().optional() })) },
      annotations: write,
    },
    async ({ protocol, servers }) =>
      change(protocol, (doc) => ({ next: { spec: { ...doc.spec, servers: servers.map((s) => ({ id: newId(), url: s.url, description: s.description || '' })) } } })),
  );

  tool(
    'set_rest_auth',
    {
      title: 'Set REST authentication',
      description: 'Set the global authentication scheme of a REST protocol. Endpoints with auth=false are public.',
      inputSchema: {
        protocol: protocolRef,
        type: z.enum(['none', 'bearer', 'basic', 'apiKey']),
        name: z.string().optional().describe('apiKey only: header/query/cookie name, e.g. X-API-Key'),
        in: z.enum(['header', 'query', 'cookie']).optional().describe('apiKey only'),
        bearerFormat: z.string().optional().describe('bearer only, e.g. JWT'),
      },
      annotations: write,
    },
    async ({ protocol, ...auth }) =>
      change(protocol, (doc) => {
        requireType(doc, 'rest');
        return { next: { spec: { ...doc.spec, auth: pick(auth, ['type', 'name', 'in', 'bearerFormat']) } } };
      }),
  );

  tool(
    'set_jsonrpc_param_structure',
    {
      title: 'Set JSON-RPC param structure',
      description: 'How clients pass params: by-name (object), by-position (array) or either.',
      inputSchema: { protocol: protocolRef, paramStructure: z.enum(['by-name', 'by-position', 'either']) },
      annotations: write,
    },
    async ({ protocol, paramStructure }) =>
      change(protocol, (doc) => {
        requireType(doc, 'jsonrpc');
        return { next: { spec: { ...doc.spec, paramStructure } } };
      }),
  );

  // ── Models ──────────────────────────────────────────────────────────────────

  tool(
    'upsert_model',
    {
      title: 'Create or update model',
      description: 'Create or update a reusable schema (model). Other schemas reference it with {"$ref": "#/components/schemas/<name>"}.',
      inputSchema: { protocol: protocolRef, name: z.string().min(1), description: z.string().optional(), schema: schemaArg.optional() },
      annotations: write,
    },
    async ({ protocol, name, description, schema }) =>
      change(protocol, (doc) => {
        const models = doc.spec.models;
        const existing = models.find((m) => m.name === name);
        const patch = { ...(description !== undefined && { description }), ...(schema !== undefined && { schema: toNode(schema) }) };
        const nextModels = existing
          ? models.map((m) => (m === existing ? { ...m, ...patch } : m))
          : [...models, { id: newId(), name, description: '', schema: { type: 'object', properties: [] }, ...patch }];
        return { next: { spec: { ...doc.spec, models: nextModels } }, output: existing ? 'updated' : 'created' };
      }),
  );

  tool(
    'rename_model',
    { title: 'Rename model', description: 'Rename a model and update every reference to it.', inputSchema: { protocol: protocolRef, from: z.string(), to: z.string().min(1) }, annotations: write },
    async ({ protocol, from, to }) =>
      change(protocol, (doc) => {
        if (!doc.spec.models.some((m) => m.name === from)) throw new HttpError(404, `No model named "${from}"`);
        if (doc.spec.models.some((m) => m.name === to)) throw new HttpError(409, `A model named "${to}" already exists`);
        const spec = renameRefs({ ...doc.spec, models: doc.spec.models.map((m) => (m.name === from ? { ...m, name: to } : m)) }, from, to);
        return { next: { spec }, output: `renamed ${from} → ${to}` };
      }),
  );

  tool(
    'delete_model',
    {
      title: 'Delete model',
      description: 'Delete a model. Refuses while other schemas reference it unless force=true.',
      inputSchema: { protocol: protocolRef, name: z.string(), force: z.boolean().optional() },
      annotations: destructive,
    },
    async ({ protocol, name, force }) =>
      change(protocol, (doc) => {
        if (!doc.spec.models.some((m) => m.name === name)) throw new HttpError(404, `No model named "${name}"`);
        const models = doc.spec.models.filter((m) => m.name !== name);
        const refs = countRefs({ ...doc.spec, models }, name);
        if (refs && !force) throw new HttpError(409, `Model "${name}" is referenced ${refs} time(s); pass force=true to delete anyway`);
        return { next: { spec: { ...doc.spec, models } }, output: `deleted ${name}` };
      }),
  );

  // ── REST endpoints ──────────────────────────────────────────────────────────

  const restParam = z.object({
    name: z.string(),
    in: z.enum(['query', 'path', 'header', 'cookie']).optional().describe('Default query; path params are always required'),
    required: z.boolean().optional(),
    description: z.string().optional(),
    schema: schemaArg.optional().describe('JSON Schema, default {"type":"string"}'),
  });

  tool(
    'upsert_endpoint',
    {
      title: 'Create or update REST endpoint',
      description:
        'Create or update an endpoint identified by method + path (Express-style :id becomes {id}). To change the method or path of an existing endpoint, pass match_method / match_path. Lists you pass (parameters, responses) replace the existing ones.',
      inputSchema: {
        protocol: protocolRef,
        method: z.enum(HTTP_METHODS),
        path: z.string().describe('e.g. /orders/{orderId}'),
        match_method: z.enum(HTTP_METHODS).optional(),
        match_path: z.string().optional(),
        summary: z.string().optional(),
        description: z.string().optional(),
        tags: z.array(z.string()).optional(),
        operationId: z.string().optional(),
        auth: z.boolean().optional().describe('false makes the endpoint public when the protocol has an auth scheme'),
        parameters: z.array(restParam).optional(),
        requestBody: z
          .object({ contentType: z.string().optional(), required: z.boolean().optional(), description: z.string().optional(), schema: schemaArg })
          .nullable()
          .optional()
          .describe('null removes the body'),
        responses: z
          .array(z.object({ status: z.string().describe('e.g. 200, 404, 4XX, default'), description: z.string().optional(), contentType: z.string().optional(), schema: schemaArg.nullable().optional() }))
          .optional(),
      },
      annotations: write,
    },
    async ({ protocol, method, path, match_method, match_path, ...fields }) =>
      change(protocol, (doc) => {
        requireType(doc, 'rest');
        const key = (m, p) => `${m} ${normalizePath(p)}`;
        const target = key(match_method || method, match_path || path);
        const existing = doc.spec.endpoints.find((e) => key(e.method, e.path) === target);
        if ((match_method || match_path) && !existing) throw new HttpError(404, `No endpoint ${target}`);

        const patch = { method, path: normalizePath(path), ...pick(fields, ['summary', 'description', 'tags', 'operationId', 'auth']) };
        if (fields.parameters) patch.parameters = fields.parameters.map((p) => toParam(p, true));
        if (fields.requestBody !== undefined) {
          patch.requestBody = fields.requestBody && {
            contentType: fields.requestBody.contentType || 'application/json',
            required: fields.requestBody.required ?? true,
            description: fields.requestBody.description || '',
            schema: toNode(fields.requestBody.schema),
          };
        }
        if (fields.responses) {
          patch.responses = fields.responses.map((r) => ({
            id: newId(),
            status: String(r.status),
            description: r.description || '',
            contentType: r.contentType || 'application/json',
            schema: r.schema ? toNode(r.schema) : null,
          }));
        }
        const base = { id: newId(), summary: '', description: '', tags: [], auth: true, parameters: [], requestBody: null, responses: [{ id: newId(), status: '200', description: 'OK', contentType: 'application/json', schema: null }] };
        const endpoints = existing ? doc.spec.endpoints.map((e) => (e === existing ? { ...e, ...patch } : e)) : [...doc.spec.endpoints, { ...base, ...patch }];
        return { next: { spec: { ...doc.spec, endpoints } }, output: `${existing ? 'updated' : 'created'} ${method} ${patch.path}` };
      }),
  );

  tool(
    'delete_endpoint',
    { title: 'Delete REST endpoint', description: 'Delete the endpoint with this method and path.', inputSchema: { protocol: protocolRef, method: z.enum(HTTP_METHODS), path: z.string() }, annotations: destructive },
    async ({ protocol, method, path }) =>
      change(protocol, (doc) => {
        requireType(doc, 'rest');
        const endpoints = doc.spec.endpoints.filter((e) => !(e.method === method && normalizePath(e.path) === normalizePath(path)));
        if (endpoints.length === doc.spec.endpoints.length) throw new HttpError(404, `No endpoint ${method} ${path}`);
        return { next: { spec: { ...doc.spec, endpoints } }, output: `deleted ${method} ${path}` };
      }),
  );

  // ── JSON-RPC methods ────────────────────────────────────────────────────────

  tool(
    'upsert_method',
    {
      title: 'Create or update JSON-RPC method',
      description: 'Create or update a method by name (pass new_name to rename). Lists you pass (params, errors) replace the existing ones.',
      inputSchema: {
        protocol: protocolRef,
        name: z.string().describe('e.g. order.create'),
        new_name: z.string().optional(),
        summary: z.string().optional(),
        description: z.string().optional(),
        notification: z.boolean().optional().describe('Notifications have no id and no result'),
        params: z.array(z.object({ name: z.string(), required: z.boolean().optional(), description: z.string().optional(), schema: schemaArg.optional() })).optional(),
        result: z.object({ name: z.string().optional(), description: z.string().optional(), schema: schemaArg }).nullable().optional().describe('null = no result'),
        errors: z.array(z.object({ code: z.number().int(), message: z.string(), description: z.string().optional() })).optional(),
      },
      annotations: write,
    },
    async ({ protocol, name, new_name, ...fields }) =>
      change(protocol, (doc) => {
        requireType(doc, 'jsonrpc');
        const existing = doc.spec.methods.find((m) => m.name === name);
        if (new_name && !existing) throw new HttpError(404, `No method "${name}"`);
        const patch = { name: new_name || name, ...pick(fields, ['summary', 'description', 'notification']) };
        if (fields.params) patch.params = fields.params.map((p) => toParam(p, false));
        if (fields.result !== undefined) patch.result = fields.result && { name: fields.result.name || 'result', description: fields.result.description || '', schema: toNode(fields.result.schema) };
        if (fields.errors) patch.errors = fields.errors.map((e) => ({ id: newId(), code: e.code, message: e.message, description: e.description || '' }));
        const base = { id: newId(), summary: '', description: '', notification: false, params: [], result: null, errors: [] };
        const methods = existing ? doc.spec.methods.map((m) => (m === existing ? { ...m, ...patch } : m)) : [...doc.spec.methods, { ...base, ...patch }];
        return { next: { spec: { ...doc.spec, methods } }, output: `${existing ? 'updated' : 'created'} ${patch.name}` };
      }),
  );

  tool(
    'delete_method',
    { title: 'Delete JSON-RPC method', description: 'Delete a method by name.', inputSchema: { protocol: protocolRef, name: z.string() }, annotations: destructive },
    async ({ protocol, name }) =>
      change(protocol, (doc) => {
        requireType(doc, 'jsonrpc');
        const methods = doc.spec.methods.filter((m) => m.name !== name);
        if (methods.length === doc.spec.methods.length) throw new HttpError(404, `No method "${name}"`);
        return { next: { spec: { ...doc.spec, methods } }, output: `deleted ${name}` };
      }),
  );

  // ── WebSocket channels & messages ───────────────────────────────────────────

  const messageFields = {
    direction: z.enum(['client', 'server']).optional().describe('client = client → server, server = server → client'),
    summary: z.string().optional(),
    description: z.string().optional(),
    reply: z.string().optional().describe('Client messages only: name of the server message sent in reply ("" for none)'),
    contentType: z.string().optional(),
    payload: schemaArg.optional(),
  };
  const toMessage = (m) => ({
    id: newId(),
    name: m.name,
    direction: m.direction || 'client',
    summary: m.summary || '',
    description: m.description || '',
    reply: m.reply || '',
    ...(m.contentType && { contentType: m.contentType }),
    payload: toNode(m.payload || { type: 'object' }),
  });

  function findChannel(doc, address) {
    const ch = doc.spec.channels.find((c) => c.address === address);
    if (!ch) throw new HttpError(404, `No channel "${address}". Channels: ${doc.spec.channels.map((c) => c.address).join(', ') || 'none'}`);
    return ch;
  }

  tool(
    'upsert_channel',
    {
      title: 'Create or update WebSocket channel',
      description: 'Create or update a channel by address (pass new_address to change it). Passing messages replaces all messages of the channel; use upsert_message for single messages.',
      inputSchema: {
        protocol: protocolRef,
        address: z.string().describe('e.g. /rooms/{roomId}'),
        new_address: z.string().optional(),
        description: z.string().optional(),
        messages: z.array(z.object({ name: z.string(), ...messageFields })).optional(),
      },
      annotations: write,
    },
    async ({ protocol, address, new_address, description, messages }) =>
      change(protocol, (doc) => {
        requireType(doc, 'websocket');
        const existing = doc.spec.channels.find((c) => c.address === address);
        if (new_address && !existing) throw new HttpError(404, `No channel "${address}"`);
        const patch = { address: new_address || address, ...(description !== undefined && { description }), ...(messages && { messages: messages.map(toMessage) }) };
        const channels = existing
          ? doc.spec.channels.map((c) => (c === existing ? { ...c, ...patch } : c))
          : [...doc.spec.channels, { id: newId(), description: '', messages: [], ...patch }];
        return { next: { spec: { ...doc.spec, channels } }, output: `${existing ? 'updated' : 'created'} ${patch.address}` };
      }),
  );

  tool(
    'delete_channel',
    { title: 'Delete WebSocket channel', description: 'Delete a channel and all its messages.', inputSchema: { protocol: protocolRef, address: z.string() }, annotations: destructive },
    async ({ protocol, address }) =>
      change(protocol, (doc) => {
        requireType(doc, 'websocket');
        findChannel(doc, address);
        return { next: { spec: { ...doc.spec, channels: doc.spec.channels.filter((c) => c.address !== address) } }, output: `deleted ${address}` };
      }),
  );

  tool(
    'upsert_message',
    {
      title: 'Create or update WebSocket message',
      description: 'Create or update a message in a channel by name (pass new_name to rename; replies pointing at it follow). Message names must be unique across the protocol.',
      inputSchema: { protocol: protocolRef, channel: z.string().describe('Channel address'), name: z.string(), new_name: z.string().optional(), ...messageFields },
      annotations: write,
    },
    async ({ protocol, channel, name, new_name, ...fields }) =>
      change(protocol, (doc) => {
        requireType(doc, 'websocket');
        const ch = findChannel(doc, channel);
        const existing = ch.messages.find((m) => m.name === name);
        if (new_name && !existing) throw new HttpError(404, `No message "${name}" in ${channel}`);
        const finalName = new_name || name;
        let messages;
        if (existing) {
          const patch = { name: finalName, ...pick(fields, ['direction', 'summary', 'description', 'reply', 'contentType']) };
          if (fields.payload !== undefined) patch.payload = toNode(fields.payload);
          if (patch.direction === 'server') patch.reply = '';
          messages = ch.messages.map((m) => (m === existing ? { ...m, ...patch } : new_name && m.reply === name ? { ...m, reply: new_name } : m));
        } else {
          messages = [...ch.messages, toMessage({ name: finalName, ...fields })];
        }
        const channels = doc.spec.channels.map((c) => (c === ch ? { ...c, messages } : c));
        return { next: { spec: { ...doc.spec, channels } }, output: `${existing ? 'updated' : 'created'} ${finalName} in ${channel}` };
      }),
  );

  tool(
    'delete_message',
    { title: 'Delete WebSocket message', description: 'Delete a message from a channel.', inputSchema: { protocol: protocolRef, channel: z.string(), name: z.string() }, annotations: destructive },
    async ({ protocol, channel, name }) =>
      change(protocol, (doc) => {
        requireType(doc, 'websocket');
        const ch = findChannel(doc, channel);
        if (!ch.messages.some((m) => m.name === name)) throw new HttpError(404, `No message "${name}" in ${channel}`);
        const messages = ch.messages.filter((m) => m.name !== name).map((m) => (m.reply === name ? { ...m, reply: '' } : m));
        return { next: { spec: { ...doc.spec, channels: doc.spec.channels.map((c) => (c === ch ? { ...c, messages } : c)) } }, output: `deleted ${name}` };
      }),
  );

  // ── Versions ────────────────────────────────────────────────────────────────

  const versionView = (v) => ({ version: v.version, createdAt: v.createdAt, notes: v.notes, sourceRevision: v.sourceRevision, git: v.git || null });

  tool(
    'list_versions',
    { title: 'List versions', description: 'Released versions of a protocol, newest first, with their git tags.', inputSchema: { protocol: protocolRef }, annotations: read },
    async ({ protocol }) => {
      const doc = await service.resolveProtocol(protocol);
      return { protocol: summary(doc), versions: (await service.listVersions(doc._id)).map(versionView) };
    },
  );

  tool(
    'get_version',
    {
      title: 'Get version',
      description: 'The frozen design of one released version (schemas as JSON Schema), or one of its generated files.',
      inputSchema: { protocol: protocolRef, version: z.string(), file: z.string().optional().describe('e.g. asyncapi.yaml, README.md, design.json') },
      annotations: read,
    },
    async ({ protocol, version, file }) => {
      const doc = await service.resolveProtocol(protocol);
      const v = await service.getVersion(doc._id, version);
      if (file) {
        const f = v.files.find((x) => x.name === file);
        if (!f) throw new HttpError(404, `No file "${file}". Available: ${v.files.map((x) => x.name).join(', ')}`);
        return f.content;
      }
      return { ...versionView(v), name: v.name, type: v.type, description: v.description, spec: specForClient(v.type, v.spec) };
    },
  );

  tool(
    'release_version',
    {
      title: 'Release version',
      description:
        'Freeze the current saved design as an immutable semantic version. Pass version, or bump (patch / minor / major) relative to the latest release; with neither, the bump suggested by diff_versions is used. push_to_github commits the files, updates the repository README.md ("What\'s new") and creates an annotated git tag (format from github settings, default "<protocol-folder>/v<version>"). Validation errors block the release.',
      inputSchema: {
        protocol: protocolRef,
        version: z.string().optional().describe('e.g. 1.4.0 or 2.0.0-beta.1; must be greater than the latest release'),
        bump: z.enum(['patch', 'minor', 'major']).optional(),
        notes: z.string().optional().describe('Release notes; also used as the git tag message'),
        push_to_github: z.boolean().optional(),
        branch: z.string().optional(),
        language: readmeLanguage,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ protocol, version, bump, notes, push_to_github = false, branch, language }) => {
      const doc = await service.resolveProtocol(protocol);
      let target = version;
      if (!target) {
        const s = await service.suggestVersion(doc._id);
        target = bump && s.latest ? bumpVersion(s.latest, bump) : s.version;
        if (s.latest && !bump && !s.changes) throw new HttpError(400, `Nothing changed since ${s.latest}; pass an explicit version to release anyway`);
      }
      const result = await service.releaseVersion(doc._id, { version: target, notes, push: push_to_github, branch, lang: language });
      return { released: versionView(result.version), ...(result.gitError && { gitError: `${result.gitError} — the version was saved; retry with tag_version` }) };
    },
  );

  tool(
    'tag_version',
    {
      title: 'Tag version on GitHub',
      description: 'Commit an already released (untagged) version and create its git tag. The commit is built on top of the branch without moving the branch.',
      inputSchema: { protocol: protocolRef, version: z.string(), branch: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ protocol, version, branch }) => service.github.pushVersion((await service.resolveProtocol(protocol))._id, version, { branch }),
  );

  tool(
    'diff_versions',
    {
      title: 'Diff versions',
      description:
        'What changed between two versions of a protocol ("current" = the saved working copy). Returns semantic changes (added / removed / changed, with a breaking flag) and the suggested semver bump; include_files adds unified diffs of the generated files.',
      inputSchema: {
        protocol: protocolRef,
        from: z.string().describe('Older version, e.g. 1.0.0'),
        to: z.string().optional().describe('Newer version or "current" (default)'),
        include_files: z.boolean().optional(),
      },
      annotations: read,
    },
    async ({ protocol, from, to = 'current', include_files = false }) => {
      const doc = await service.resolveProtocol(protocol);
      const d = await service.diff(doc._id, from, to, { unified: include_files });
      return {
        from: d.from.ref,
        to: d.to.ref,
        summary: d.summary,
        changes: d.changes,
        files: d.files.map((f) => ({ name: f.name, changed: f.changed, additions: f.additions, deletions: f.deletions, ...(include_files && f.changed && { patch: f.patch }) })),
      };
    },
  );

  tool(
    'delete_version',
    { title: 'Delete version', description: 'Delete a released version that has not been tagged on GitHub.', inputSchema: { protocol: protocolRef, version: z.string() }, annotations: destructive },
    async ({ protocol, version }) => {
      const doc = await service.resolveProtocol(protocol);
      await service.deleteVersion(doc._id, version);
      return { deleted: version };
    },
  );

  // ── WebSocket wire format ───────────────────────────────────────────────────

  tool(
    'set_wire_format',
    {
      title: 'Set WebSocket wire format',
      description: `How messages are put into WebSocket text frames. ${Object.entries(ENVELOPES)
        .map(([k, v]) => `${k}: ${v}`)
        .join('; ')}.`,
      inputSchema: {
        protocol: protocolRef,
        envelope: z.enum(Object.keys(ENVELOPES)),
        typeField: z.string().optional().describe('Key holding the message name, default "type"'),
        dataField: z.string().optional().describe('typed only: key holding the payload, default "data"'),
      },
      annotations: write,
    },
    async ({ protocol, envelope, typeField, dataField }) =>
      change(protocol, (doc) => {
        requireType(doc, 'websocket');
        const wire = { ...wireSettings(doc.spec), envelope, ...(typeField && { typeField }), ...(dataField && { dataField }) };
        return { next: { spec: { ...doc.spec, wire } }, output: wire };
      }),
  );

  const describeFrame = (packet, includeHex) => ({
    totalBytes: packet.frame.bytes.length,
    headerBytes: packet.frame.headerLength,
    payloadBytes: packet.frame.payloadLength,
    opcode: packet.frame.opcode,
    masked: packet.frame.masked,
    ...(packet.frame.masked && { maskingKey: toHex(packet.frame.maskKey) }),
    headerFields: packet.frame.fields.map((f) => ({ field: f.name, bits: `${f.startBit}-${f.startBit + f.bits - 1}`, value: f.display, meaning: f.desc })),
    ...(includeHex && { hex: toHex(packet.frame.bytes) }),
  });

  tool(
    'describe_ws_packets',
    {
      title: 'Describe WebSocket packets',
      description:
        'Byte/bit-level view of a WebSocket protocol, using deterministic sample payloads built from the schemas. Without message: the connection sequence of a channel (handshake, every message frame with its size, close). With message: the full RFC 6455 frame — header bit fields, masking key, payload JSON, byte offsets of every payload field and (include_hex) the hex bytes.',
      inputSchema: {
        protocol: protocolRef,
        channel: z.string().optional().describe('Channel address; default the first channel'),
        message: z.string().optional().describe('Message name for the detailed frame view'),
        include_hex: z.boolean().optional(),
      },
      annotations: read,
    },
    async ({ protocol, channel, message, include_hex = false }) => {
      const doc = await service.resolveProtocol(protocol);
      requireType(doc, 'websocket');
      const spec = doc.spec;
      const wire = wireSettings(spec);
      const ch = channel ? spec.channels.find((c) => c.address === channel) : spec.channels[0];
      if (!ch) throw new HttpError(404, `No channel "${channel}". Channels: ${spec.channels.map((c) => c.address).join(', ') || 'none'}`);
      const opts = { models: spec.models, wire, channelAddress: ch.address };

      if (message) {
        const m = ch.messages.find((x) => x.name === message);
        if (!m) throw new HttpError(404, `No message "${message}" in ${ch.address}`);
        const packet = messagePacket(m, opts);
        return {
          channel: ch.address,
          message: m.name,
          direction: m.direction === 'client' ? 'client → server' : 'server → client',
          json: packet.text,
          frame: describeFrame(packet, include_hex),
          payloadFields: packet.spans.map((sp) => ({
            field: sp.path,
            frameOffset: packet.frame.payloadOffset + sp.start,
            bytes: sp.end - sp.start,
            valueOffset: packet.frame.payloadOffset + sp.valueStart,
            valueBytes: sp.end - sp.valueStart,
            kind: sp.kind,
          })),
        };
      }

      const hs = handshake(spec.servers?.[0]?.url, ch.address);
      const close = closePacket({ seed: ch.address });
      return {
        channel: ch.address,
        wireFormat: wire,
        sequence: [
          { step: 'HTTP Upgrade request', direction: 'client → server', bytes: hs.requestBytes, text: hs.request },
          { step: '101 Switching Protocols', direction: 'server → client', bytes: hs.responseBytes, text: hs.response },
          ...ch.messages.map((m) => {
            const packet = messagePacket(m, opts);
            return {
              step: m.name,
              direction: m.direction === 'client' ? 'client → server' : 'server → client',
              ...(m.reply && { reply: m.reply }),
              frameBytes: packet.frame.bytes.length,
              headerBytes: packet.frame.headerLength,
              payloadBytes: packet.frame.payloadLength,
              json: packet.text,
            };
          }),
          { step: 'Close 1000', direction: 'client → server', frameBytes: close.frame.bytes.length, ...(include_hex && { hex: toHex(close.frame.bytes) }) },
        ],
      };
    },
  );

  // ── Utilities ───────────────────────────────────────────────────────────────

  tool(
    'infer_schema',
    { title: 'Infer JSON Schema from example', description: 'Build a JSON Schema from a sample JSON value (detects uuid, email, uri, date, date-time).', inputSchema: { example: z.any().describe('Sample JSON value') }, annotations: read },
    async ({ example }) => inferJsonSchema(typeof example === 'string' ? safeParse(example) : example),
  );

  // ── GitHub ──────────────────────────────────────────────────────────────────

  const gh = service.github;
  const remote = { readOnlyHint: true, openWorldHint: true };

  tool(
    'github_get_settings',
    {
      title: 'Get GitHub settings',
      description:
        'Repository settings used for commits and how GitHub is connected: tokenSource "oauth" (signed in with GitHub in the web UI; oauth.login is the account), "settings" (pasted token) or "env" (GITHUB_TOKEN). Tokens and the OAuth client secret are never returned.',
      annotations: read,
    },
    () => gh.getSettings(),
  );

  tool(
    'github_update_settings',
    {
      title: 'Update GitHub settings',
      description:
        'Configure the repository. Omitted fields are kept; an empty token keeps the stored one. The recommended way to connect is "Sign in with GitHub" (OAuth) in the web UI, which needs the OAuth app client ID and secret (or GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET in the server environment). Prefer the server environment over sending a token or secret through this tool. clearToken signs out (and revokes an OAuth sign-in).',
      inputSchema: {
        owner: z.string().optional(),
        repo: z.string().optional(),
        branch: z.string().optional(),
        basePath: z.string().optional().describe('Folder for protocol directories, e.g. protocols'),
        token: z.string().optional(),
        clearToken: z.boolean().optional().describe('Sign out: forget the token and revoke an OAuth sign-in'),
        oauthClientId: z.string().optional().describe('Client ID of the GitHub OAuth app used by "Sign in with GitHub"'),
        oauthClientSecret: z.string().optional().describe('Client secret of that OAuth app; empty keeps the stored one'),
        clearOAuthClient: z.boolean().optional(),
        authorName: z.string().optional(),
        authorEmail: z.string().optional(),
        apiUrl: z.string().optional().describe('GitHub Enterprise: https://host/api/v3'),
        tagFormat: z.string().optional().describe('Git tag name for releases; {name} = protocol folder, {version}. Default {name}/v{version}'),
      },
      annotations: write,
    },
    (args) => gh.saveSettings(args),
  );

  tool('github_test_connection', { title: 'Test GitHub connection', description: 'Check that the repository is reachable and the token can push.', annotations: remote }, () => gh.test());

  tool('github_list_repos', { title: 'List repositories', description: 'Repositories the connected GitHub account can push to (to pick owner/repo).', annotations: remote }, () => gh.repos());

  tool('github_list_branches', { title: 'List branches', description: 'Branches of the configured repository.', annotations: remote }, () => gh.branches());

  tool(
    'github_commit',
    {
      title: 'Commit protocols to GitHub',
      description:
        'Commit one or more protocols in a single commit. Each is written to <basePath>/<protocol-name>/ as spec file + README.md + design.json. The repository README.md is created on an empty branch and gets a "What\'s new" entry on later commits (a README not written by Protocol Designer is left alone); with ANTHROPIC_API_KEY set on the server, Claude writes its summaries. A missing branch is created from the default branch. Fails if any protocol has validation errors.',
      inputSchema: {
        protocols: z.array(protocolRef).min(1),
        message: z.string().min(1),
        branch: z.string().optional().describe('Defaults to the configured branch'),
        language: readmeLanguage,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ protocols, message, branch, language }) => {
      const ids = [];
      for (const ref of protocols) ids.push((await service.resolveProtocol(ref))._id);
      return gh.commit({ protocolIds: ids, message, branch, lang: language });
    },
  );

  tool(
    'github_list_remote',
    { title: 'List designs on GitHub', description: 'Paths of design.json files under the base folder on a branch.', inputSchema: { branch: z.string().optional() }, annotations: remote },
    ({ branch }) => gh.remote(branch),
  );

  tool(
    'github_pull',
    {
      title: 'Pull designs from GitHub',
      description: 'Import design.json files from the repository. Protocols with the same id are overwritten with the GitHub version.',
      inputSchema: { paths: z.array(z.string()).min(1).describe('Paths from github_list_remote'), branch: z.string().optional() },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    },
    ({ paths, branch }) => gh.pull({ paths, branch }),
  );

  // ── Resources: generated files of every protocol ────────────────────────────

  server.registerResource(
    'protocol-file',
    new ResourceTemplate('protocol://{id}/{file}', {
      list: async () => {
        const resources = [];
        for (const p of await service.listProtocols()) {
          const { files } = service.exportDraft(await service.getProtocol(p._id));
          for (const f of files) resources.push({ uri: `protocol://${p._id}/${f.name}`, name: `${p.name} · ${f.name}`, mimeType: MIME[f.language] });
        }
        return { resources };
      },
    }),
    { title: 'Generated protocol file', description: 'OpenAPI / OpenRPC / AsyncAPI spec, README.md or design.json of a protocol' },
    async (uri, { id, file }) => {
      const { files } = service.exportDraft(await service.getProtocol(id));
      const f = files.find((x) => x.name === file);
      if (!f) throw new HttpError(404, `No file ${file}`);
      return { contents: [{ uri: uri.href, mimeType: MIME[f.language], text: f.content }] };
    },
  );

  // ── Prompt ──────────────────────────────────────────────────────────────────

  server.registerPrompt(
    'design_protocol',
    {
      title: 'Design a protocol',
      description: 'Guide for designing a new protocol from a description.',
      argsSchema: { type: z.enum(PROTOCOL_TYPES), requirements: z.string().describe('What the protocol must do') },
    },
    ({ type, requirements }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Design a ${type} protocol in Protocol Designer for these requirements:\n\n${requirements}\n\nSteps: create_protocol (template=false), set_servers, add shared models with upsert_model, then add ${
              type === 'rest' ? 'endpoints with upsert_endpoint (include error responses)' : type === 'jsonrpc' ? 'methods with upsert_method (include error codes outside -32768..-32000)' : 'channels with upsert_channel and messages with upsert_message (link replies)'
            }. Finish with validate_protocol and fix every error, then show the result of export_protocol.`,
          },
        },
      ],
    }),
  );

  return server;
}

const MIME = { yaml: 'application/yaml', json: 'application/json', markdown: 'text/markdown' };

function safeParse(s) {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}
