import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from 'yaml';
import { generateFiles } from '../server/generators/index.js';
import { toAsyncApi } from '../server/generators/asyncapi.js';
import { normalizePath, toOpenApi } from '../server/generators/openapi.js';
import { toOpenRpc } from '../server/generators/openrpc.js';
import { toJsonSchema } from '../server/generators/schema.js';
import { templateSpec } from '../server/model.js';
import { validateProtocol } from '../server/validator.js';

const make = (type) => ({ _id: 'p1', name: `Sample ${type}`, type, version: '1.2.0', description: 'desc', spec: templateSpec(type) });

test('templates are valid out of the box', () => {
  for (const type of ['rest', 'jsonrpc', 'websocket']) {
    const errors = validateProtocol(make(type)).filter((i) => i.level === 'error');
    assert.deepEqual(errors, [], `${type} template has errors`);
  }
});

test('schema nodes convert to JSON Schema', () => {
  const node = {
    type: 'object',
    properties: [
      { name: 'id', required: true, schema: { type: 'string', format: 'uuid' } },
      { name: 'tags', schema: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } } },
      { name: 'owner', schema: { type: 'ref', ref: 'User', nullable: true } },
      { name: 'count', schema: { type: 'integer', example: '3' } },
    ],
  };
  assert.deepEqual(toJsonSchema(node, '#/c/'), {
    type: 'object',
    properties: {
      id: { type: 'string', format: 'uuid' },
      tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
      owner: { anyOf: [{ $ref: '#/c/User' }, { type: 'null' }] },
      count: { type: 'integer', examples: [3] },
    },
    required: ['id'],
  });
});

test('string examples stay strings even when they look numeric', () => {
  assert.deepEqual(toJsonSchema({ type: 'string', example: '64250.50' }, '#/c/'), { type: 'string', examples: ['64250.50'] });
  assert.deepEqual(toJsonSchema({ type: 'string', example: '"quoted"' }, '#/c/'), { type: 'string', examples: ['quoted'] });
  assert.deepEqual(toJsonSchema({ type: 'number', example: '9.5' }, '#/c/'), { type: 'number', examples: [9.5] });
});

test('OpenAPI output has paths, security and components', () => {
  const doc = toOpenApi(make('rest'));
  assert.equal(doc.openapi, '3.1.0');
  assert.equal(doc.info.version, '1.2.0');
  assert.deepEqual(doc.security, [{ bearerAuth: [] }]);
  assert.ok(doc.paths['/items'].get);
  assert.ok(doc.paths['/items'].post.requestBody.required);
  assert.equal(doc.paths['/items/{id}'].get.parameters[0].in, 'path');
  assert.equal(doc.paths['/items/{id}'].get.operationId, 'getItemsById');
  assert.deepEqual(doc.paths['/items'].get.responses['200'].content['application/json'].schema, {
    type: 'array',
    items: { $ref: '#/components/schemas/Item' },
  });
  assert.ok(doc.components.schemas.Item);
});

test('express-style paths are normalized', () => {
  assert.equal(normalizePath('/users/:userId/posts/:id'), '/users/{userId}/posts/{id}');
});

test('public endpoints override global security', () => {
  const p = make('rest');
  p.spec.endpoints[0].auth = false;
  assert.deepEqual(toOpenApi(p).paths['/items'].get.security, []);
});

test('OpenRPC output marks notifications and errors', () => {
  const doc = toOpenRpc(make('jsonrpc'));
  assert.equal(doc.openrpc, '1.3.2');
  const get = doc.methods.find((m) => m.name === 'user.get');
  assert.equal(get.result.schema.$ref, '#/components/schemas/User');
  assert.deepEqual(get.errors, [{ code: -32001, message: 'User not found' }]);
  const log = doc.methods.find((m) => m.name === 'log.event');
  assert.equal(log.result, undefined);
  assert.equal(log['x-notification'], true);
});

test('AsyncAPI output maps directions to operations with replies', () => {
  const doc = toAsyncApi(make('websocket'));
  assert.equal(doc.asyncapi, '3.0.0');
  assert.deepEqual(doc.servers.production, { host: 'api.example.com', protocol: 'wss', description: 'Production' });
  assert.equal(doc.channels.rooms_roomId.address, '/rooms/{roomId}');
  assert.ok(doc.channels.rooms_roomId.parameters.roomId);
  assert.equal(doc.operations.sendMessage.action, 'receive');
  assert.equal(doc.operations.messageReceived.action, 'send');
  assert.deepEqual(doc.operations.sendMessage.reply.messages, [{ $ref: '#/channels/rooms_roomId/messages/messageAck' }]);
  assert.equal(doc.components.messages.messageReceived.payload.$ref, '#/components/schemas/ChatMessage');
});

test('generateFiles emits spec, README and round-trippable design.json', () => {
  for (const type of ['rest', 'jsonrpc', 'websocket']) {
    const p = make(type);
    const files = generateFiles(p);
    assert.equal(files.length, 3);
    const spec = files[0];
    const parsed = spec.language === 'yaml' ? parse(spec.content) : JSON.parse(spec.content);
    assert.equal(parsed.info.title, p.name);
    assert.ok(!spec.content.includes('*a'), 'YAML must not contain aliases');
    assert.match(files[1].content, new RegExp(`^# ${p.name}`));
    const design = JSON.parse(files[2].content);
    assert.equal(design.format, 'protocol-designer/v1');
    assert.deepEqual(design.spec, p.spec);
  }
});

test('validator reports REST path parameter mismatches and duplicates', () => {
  const p = make('rest');
  p.spec.endpoints.push({ ...p.spec.endpoints[1], id: 'dup' });
  p.spec.endpoints[0].path = '/items/{missing}';
  const messages = validateProtocol(p).map((i) => i.message);
  assert.ok(messages.includes('Path segment {missing} has no path parameter'));
  assert.ok(messages.includes('Duplicate endpoint (same method and path)'));
});

test('validator reports unknown model refs and reserved rpc names', () => {
  const p = make('jsonrpc');
  p.spec.methods[0].name = 'rpc.discover';
  p.spec.methods[1].result.schema = { type: 'ref', ref: 'Missing' };
  const messages = validateProtocol(p).map((i) => i.message);
  assert.ok(messages.some((m) => m.includes('reserved')));
  assert.ok(messages.includes('Unknown model "Missing"'));
});

test('validator reports bad websocket replies', () => {
  const p = make('websocket');
  p.spec.channels[0].messages[0].reply = 'nope';
  assert.ok(validateProtocol(p).some((i) => i.message.includes('Reply message "nope"')));
});
