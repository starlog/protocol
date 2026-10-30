import assert from 'node:assert/strict';
import { test } from 'node:test';
import { templateSpec } from '../server/model.js';
import { diffProtocols, operationModelRefs } from '../server/versioning.js';

// Contract used by other packages (AIR Simulator's Plan Compiler): the package exports, the
// operation keys and the shape of diffProtocols output. Changing these breaks consumers.

const protocol = (type) => ({ name: 'P', type, description: '', spec: structuredClone(templateSpec(type)) });
const pick = (changes, location) => changes.filter((c) => c.location === location);

test('package exports resolve to the library modules', async () => {
  const expected = {
    'protocol-designer/versioning': ['diffProtocols', 'modelUsage', 'operationModelRefs', 'compareSemver', 'parseSemver'],
    'protocol-designer/store': ['createStore', 'connectDb'],
    'protocol-designer/model': ['templateSpec', 'normalizeSpec', 'PROTOCOL_TYPES'],
    'protocol-designer/schema': ['toJsonSchema', 'walkSchema', 'typeLabel'],
    'protocol-designer/openapi': ['normalizePath'],
    'protocol-designer/generators': ['generateFiles'],
    'protocol-designer/wire': ['sampleValue', 'wrapEnvelope', 'wireSettings'],
    'protocol-designer/messages': ['english'],
  };
  for (const [specifier, names] of Object.entries(expected)) {
    const mod = await import(specifier);
    for (const name of names) assert.ok(name in mod, `${specifier} exports ${name}`);
  }
});

test('operationModelRefs: keys, directions and transitive model references', () => {
  const rest = protocol('rest');
  assert.deepEqual(
    operationModelRefs('rest', rest.spec).map((o) => [o.key, o.input, o.output]),
    [
      ['GET /items', [], ['Item']],
      ['GET /items/{id}', [], ['Error', 'Item']],
      ['POST /items', ['Item'], ['Error', 'Item']],
    ],
  );

  // A model referenced through another model is included on the same side.
  const item = rest.spec.models.find((m) => m.name === 'Item');
  item.schema.properties.push({ id: 'p', name: 'lastError', required: false, schema: { type: 'ref', ref: 'Error' } });
  const post = operationModelRefs('rest', rest.spec).find((o) => o.key === 'POST /items');
  assert.deepEqual(post.input, ['Error', 'Item']);

  assert.deepEqual(
    operationModelRefs('jsonrpc', protocol('jsonrpc').spec).map((o) => [o.key, o.input, o.output]),
    [
      ['user.get', [], ['User']],
      ['user.create', [], ['User']],
      ['log.event', [], []],
    ],
  );

  assert.deepEqual(
    operationModelRefs('websocket', protocol('websocket').spec).map((o) => [o.key, o.direction, o.input, o.output]),
    [
      ['/rooms/{roomId} › sendMessage', 'client', [], []],
      ['/rooms/{roomId} › messageAck', 'server', [], []],
      ['/rooms/{roomId} › messageReceived', 'server', [], ['ChatMessage']],
    ],
  );
});

test('operation keys equal the diff location of a removed operation', () => {
  for (const type of ['rest', 'jsonrpc', 'websocket']) {
    const a = protocol(type);
    for (const op of operationModelRefs(type, a.spec)) {
      const b = structuredClone(a);
      if (type === 'rest') b.spec.endpoints = b.spec.endpoints.filter((e) => `${e.method} ${e.path}` !== op.key);
      if (type === 'jsonrpc') b.spec.methods = b.spec.methods.filter((m) => m.name !== op.key);
      if (type === 'websocket') b.spec.channels[0].messages = b.spec.channels[0].messages.filter((m) => `${b.spec.channels[0].address} › ${m.name}` !== op.key);
      const removed = diffProtocols(a, b).filter((c) => c.kind === 'removed' && c.section !== 'Models');
      assert.deepEqual(removed.map((c) => c.location), [op.key], `${type}: ${op.key}`);
    }
  }
});

test('diff output shape: locations, codes and params', () => {
  const a = protocol('rest');
  const b = structuredClone(a);
  const list = b.spec.endpoints.find((e) => e.method === 'GET' && e.path === '/items');
  list.parameters.push({ id: 'q', name: 'q', in: 'query', required: false, description: '', schema: { type: 'string' } });
  b.spec.endpoints.find((e) => e.method === 'POST').summary = 'Create one item';
  b.spec.models.find((m) => m.name === 'Item').schema.properties.find((p) => p.name === 'price').schema = { type: 'string' };
  const changes = diffProtocols(a, b);

  for (const c of changes) {
    for (const key of ['kind', 'section', 'location', 'detail', 'breaking']) assert.ok(key in c, `${c.location} has ${key}`);
  }
  // Sub-items of an operation: "<opKey> › <what>", kind describes the sub-item, not the operation.
  assert.deepEqual(
    pick(changes, 'GET /items › query param q').map((c) => [c.kind, c.section, c.code, c.breaking]),
    [['added', 'Endpoints', 'optionalField', false]],
  );
  // Text-only edits at the operation key carry code "text" and the field name.
  assert.deepEqual(
    pick(changes, 'POST /items').map((c) => [c.kind, c.code, c.params.field]),
    [['changed', 'text', 'summary']],
  );
  // Model members: "<Model>.<field>".
  assert.deepEqual(
    pick(changes, 'Item.price').map((c) => [c.kind, c.section, c.code, c.breaking]),
    [['changed', 'Models', 'type', true]],
  );
});

test('diff locations for JSON-RPC and WebSocket sub-items', () => {
  const r1 = protocol('jsonrpc');
  const r2 = structuredClone(r1);
  r2.spec.methods.find((m) => m.name === 'user.get').params.push({ id: 'x', name: 'expand', required: true, description: '', schema: { type: 'boolean' } });
  assert.deepEqual(
    pick(diffProtocols(r1, r2), 'user.get › param expand').map((c) => [c.kind, c.code, c.breaking]),
    [['added', 'requiredField', true]],
  );

  const w1 = protocol('websocket');
  const w2 = structuredClone(w1);
  w2.spec.channels[0].messages.find((m) => m.name === 'sendMessage').payload.properties.push({ id: 'm', name: 'mood', required: false, schema: { type: 'string' } });
  w2.spec.channels.push({ id: 'c2', address: '/presence', description: '', messages: [{ id: 'p', name: 'online', direction: 'server', summary: '', reply: '', payload: { type: 'object', properties: [] } }] });
  const changes = diffProtocols(w1, w2);
  assert.deepEqual(pick(changes, '/rooms/{roomId} › sendMessage › payload.mood').map((c) => [c.kind, c.code]), [['added', 'optionalField']]);
  // A new channel is reported once, at the channel address, with its message count.
  assert.deepEqual(pick(changes, '/presence').map((c) => [c.kind, c.code, c.params.n]), [['added', 'messageCount', 1]]);
});
