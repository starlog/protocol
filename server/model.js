import { randomUUID } from 'node:crypto';

export const PROTOCOL_TYPES = ['rest', 'jsonrpc', 'websocket'];
export const DESIGN_FORMAT = 'protocol-designer/v1';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const uid = () => randomUUID();

// Schema nodes: { type, description?, format?, enum?, example?, nullable?, properties?, items?, ref? }
// Properties of an object node: { id, name, required, schema }
const prop = (name, schema, required = false) => ({ id: uid(), name, required, schema });
const str = (extra) => ({ type: 'string', ...extra });
const ref = (name) => ({ type: 'ref', ref: name });

export function emptySpec(type) {
  switch (type) {
    case 'rest':
      return { servers: [], models: [], auth: { type: 'none' }, endpoints: [] };
    case 'jsonrpc':
      return { servers: [], models: [], paramStructure: 'by-name', methods: [] };
    case 'websocket':
      return { servers: [], models: [], channels: [] };
    default:
      throw new HttpError(400, `Unknown protocol type: ${type}`);
  }
}

export function templateSpec(type) {
  switch (type) {
    case 'rest':
      return {
        servers: [{ id: uid(), url: 'https://api.example.com/v1', description: 'Production' }],
        auth: { type: 'bearer' },
        models: [
          {
            id: uid(),
            name: 'Item',
            description: 'A catalog item',
            schema: {
              type: 'object',
              properties: [
                prop('id', str({ format: 'uuid' }), true),
                prop('name', str({ example: 'Coffee mug' }), true),
                prop('price', { type: 'number', example: '9.5' }),
                prop('createdAt', str({ format: 'date-time' })),
              ],
            },
          },
          {
            id: uid(),
            name: 'Error',
            description: 'Error payload',
            schema: {
              type: 'object',
              properties: [prop('code', str(), true), prop('message', str(), true)],
            },
          },
        ],
        endpoints: [
          {
            id: uid(),
            method: 'GET',
            path: '/items',
            summary: 'List items',
            description: '',
            tags: ['items'],
            auth: true,
            parameters: [
              { id: uid(), name: 'limit', in: 'query', required: false, description: 'Maximum results', schema: { type: 'integer' } },
            ],
            requestBody: null,
            responses: [
              { id: uid(), status: '200', description: 'OK', contentType: 'application/json', schema: { type: 'array', items: ref('Item') } },
            ],
          },
          {
            id: uid(),
            method: 'GET',
            path: '/items/{id}',
            summary: 'Get an item',
            description: '',
            tags: ['items'],
            auth: true,
            parameters: [{ id: uid(), name: 'id', in: 'path', required: true, description: '', schema: str({ format: 'uuid' }) }],
            requestBody: null,
            responses: [
              { id: uid(), status: '200', description: 'OK', contentType: 'application/json', schema: ref('Item') },
              { id: uid(), status: '404', description: 'Not Found', contentType: 'application/json', schema: ref('Error') },
            ],
          },
          {
            id: uid(),
            method: 'POST',
            path: '/items',
            summary: 'Create an item',
            description: '',
            tags: ['items'],
            auth: true,
            parameters: [],
            requestBody: { contentType: 'application/json', required: true, description: '', schema: ref('Item') },
            responses: [
              { id: uid(), status: '201', description: 'Created', contentType: 'application/json', schema: ref('Item') },
              { id: uid(), status: '400', description: 'Bad Request', contentType: 'application/json', schema: ref('Error') },
            ],
          },
        ],
      };
    case 'jsonrpc':
      return {
        servers: [{ id: uid(), url: 'https://api.example.com/rpc', description: 'Production' }],
        paramStructure: 'by-name',
        models: [
          {
            id: uid(),
            name: 'User',
            description: 'A registered user',
            schema: {
              type: 'object',
              properties: [
                prop('id', str({ format: 'uuid' }), true),
                prop('email', str({ format: 'email' }), true),
                prop('displayName', str()),
              ],
            },
          },
        ],
        methods: [
          {
            id: uid(),
            name: 'user.get',
            summary: 'Get a user by id',
            description: '',
            notification: false,
            params: [{ id: uid(), name: 'id', required: true, description: 'User id', schema: str({ format: 'uuid' }) }],
            result: { name: 'user', description: '', schema: ref('User') },
            errors: [{ id: uid(), code: -32001, message: 'User not found', description: '' }],
          },
          {
            id: uid(),
            name: 'user.create',
            summary: 'Create a user',
            description: '',
            notification: false,
            params: [
              { id: uid(), name: 'email', required: true, description: '', schema: str({ format: 'email' }) },
              { id: uid(), name: 'displayName', required: false, description: '', schema: str() },
            ],
            result: { name: 'user', description: '', schema: ref('User') },
            errors: [{ id: uid(), code: -32002, message: 'Email already registered', description: '' }],
          },
          {
            id: uid(),
            name: 'log.event',
            summary: 'Fire-and-forget analytics event',
            description: '',
            notification: true,
            params: [{ id: uid(), name: 'event', required: true, description: '', schema: str() }],
            result: null,
            errors: [],
          },
        ],
      };
    case 'websocket':
      return {
        servers: [{ id: uid(), url: 'wss://api.example.com', description: 'Production' }],
        models: [
          {
            id: uid(),
            name: 'ChatMessage',
            description: 'A message posted to a room',
            schema: {
              type: 'object',
              properties: [
                prop('id', str({ format: 'uuid' }), true),
                prop('author', str(), true),
                prop('text', str(), true),
                prop('sentAt', str({ format: 'date-time' }), true),
              ],
            },
          },
        ],
        channels: [
          {
            id: uid(),
            address: '/rooms/{roomId}',
            description: 'Real-time chat room',
            messages: [
              {
                id: uid(),
                name: 'sendMessage',
                direction: 'client',
                summary: 'Client posts a message',
                reply: 'messageAck',
                payload: { type: 'object', properties: [prop('text', str(), true)] },
              },
              {
                id: uid(),
                name: 'messageAck',
                direction: 'server',
                summary: 'Server acknowledges a posted message',
                reply: '',
                payload: { type: 'object', properties: [prop('id', str({ format: 'uuid' }), true)] },
              },
              {
                id: uid(),
                name: 'messageReceived',
                direction: 'server',
                summary: 'Broadcast of a new message to the room',
                reply: '',
                payload: ref('ChatMessage'),
              },
            ],
          },
        ],
      };
    default:
      throw new HttpError(400, `Unknown protocol type: ${type}`);
  }
}

/** Ensure the spec has the arrays/objects every editor and generator relies on. */
export function normalizeSpec(type, spec) {
  const base = emptySpec(type);
  const merged = { ...base, ...(spec && typeof spec === 'object' ? spec : {}) };
  for (const [key, value] of Object.entries(base)) {
    if (Array.isArray(value) && !Array.isArray(merged[key])) merged[key] = [];
  }
  return merged;
}

/** Validate and pick the user-editable fields of a protocol payload. */
export function sanitizeProtocolInput(input, { requireType = true } = {}) {
  if (!input || typeof input !== 'object') throw new HttpError(400, 'Request body must be an object');
  const type = input.type;
  if (requireType && !PROTOCOL_TYPES.includes(type)) {
    throw new HttpError(400, `type must be one of ${PROTOCOL_TYPES.join(', ')}`);
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new HttpError(400, 'name is required');
  return {
    name,
    type,
    version: typeof input.version === 'string' && input.version.trim() ? input.version.trim() : '1.0.0',
    description: typeof input.description === 'string' ? input.description : '',
    spec: type ? normalizeSpec(type, input.spec) : input.spec,
  };
}

export function slugify(name) {
  return (
    String(name || '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || 'protocol'
  );
}

export function newId() {
  return uid();
}
