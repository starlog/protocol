import assert from 'node:assert/strict';
import { request } from 'node:http';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parse } from 'yaml';
import { createApp } from '../server/app.js';
import { createMcpServer } from '../server/mcp/server.js';
import { createService } from '../server/service.js';
import { connectDb, createStore } from '../server/store.js';
import { fakeGitHub } from './helpers.js';

const dbName = `protocol_designer_mcp_test_${process.pid}`;
let mongo;
let db;
let client;
let github;
let store;

before(async () => {
  ({ client: mongo, db } = await connectDb({ dbName }));
  github = fakeGitHub();
  store = createStore(db);
  const server = createMcpServer(createService(store, { fetchImpl: github.fetchImpl }));
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
});

after(async () => {
  await client.close();
  await db.dropDatabase();
  await mongo.close();
});

/** Calls a tool and returns its parsed JSON (or text) result; throws on tool errors. */
async function call(name, args = {}) {
  const res = await client.callTool({ name, arguments: args });
  const body = res.content[0].text;
  if (res.isError) throw new Error(body);
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

const errorsOf = (r) => r.issues.filter((i) => i.level === 'error');

test('exposes every application function as a tool', async () => {
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  for (const expected of [
    'list_protocols', 'get_protocol', 'create_protocol', 'update_protocol_info', 'replace_protocol_spec', 'delete_protocol',
    'duplicate_protocol', 'import_design', 'validate_protocol', 'export_protocol', 'set_servers', 'set_rest_auth',
    'set_jsonrpc_param_structure', 'upsert_model', 'rename_model', 'delete_model', 'upsert_endpoint', 'delete_endpoint',
    'upsert_method', 'delete_method', 'upsert_channel', 'delete_channel', 'upsert_message', 'delete_message', 'infer_schema',
    'github_get_settings', 'github_update_settings', 'github_test_connection', 'github_list_branches', 'github_commit',
    'github_list_remote', 'github_pull', 'github_list_repos',
  ]) {
    assert.ok(names.includes(expected), `missing tool ${expected}`);
  }
  const del = tools.find((t) => t.name === 'delete_protocol');
  assert.equal(del.annotations.destructiveHint, true);
});

test('designs a REST API with JSON Schema inputs', async () => {
  const created = await call('create_protocol', { name: 'Orders API', type: 'rest' });
  assert.equal(created.spec.endpoints.length, 0);

  await call('set_servers', { protocol: 'Orders API', servers: [{ url: 'https://orders.example.com', description: 'Production' }] });
  await call('set_rest_auth', { protocol: 'Orders API', type: 'apiKey', name: 'X-API-Key', in: 'header' });
  await call('upsert_model', {
    protocol: 'Orders API',
    name: 'Order',
    schema: {
      type: 'object',
      required: ['id', 'total'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        total: { type: 'number', examples: [12.5] },
        status: { type: 'string', enum: ['new', 'paid'] },
        note: { type: ['string', 'null'] },
        lines: { type: 'array', items: { type: 'object', properties: { sku: { type: 'string' } } } },
      },
    },
  });
  const r = await call('upsert_endpoint', {
    protocol: 'Orders API',
    method: 'GET',
    path: '/orders/:orderId',
    summary: 'Get order',
    parameters: [{ name: 'orderId', in: 'path', schema: { type: 'string', format: 'uuid' } }],
    responses: [
      { status: '200', description: 'OK', schema: 'Order' },
      { status: '404', description: 'Not found' },
    ],
  });
  assert.equal(r.result, 'created GET /orders/{orderId}');
  assert.deepEqual(errorsOf(r), []);

  // Updating keeps fields that are not passed.
  await call('upsert_endpoint', { protocol: 'Orders API', method: 'GET', path: '/orders/{orderId}', auth: false });
  // Changing the method of an existing endpoint.
  await call('upsert_endpoint', {
    protocol: 'Orders API',
    method: 'POST',
    path: '/orders',
    requestBody: { schema: { $ref: '#/components/schemas/Order' } },
    responses: [{ status: '201', schema: { $ref: '#/components/schemas/Order' } }],
  });

  const doc = await call('get_protocol', { protocol: 'Orders API' });
  const get = doc.spec.endpoints.find((e) => e.method === 'GET');
  assert.equal(get.summary, 'Get order');
  assert.equal(get.auth, false);
  assert.deepEqual(get.responses[0].schema, { $ref: '#/components/schemas/Order' });
  const order = doc.spec.models[0].schema;
  assert.deepEqual(order.required, ['id', 'total']);
  assert.deepEqual(order.properties.note, { type: ['string', 'null'] });
  assert.deepEqual(order.properties.total.examples, [12.5]);
  assert.equal(order.properties.lines.items.properties.sku.type, 'string');
  assert.equal(doc.spec.endpoints[0].id, undefined, 'editor ids are hidden from clients');

  const yaml = parse(await call('export_protocol', { protocol: 'Orders API', file: 'openapi.yaml' }));
  assert.deepEqual(yaml.paths['/orders/{orderId}'].get.security, []);
  assert.deepEqual(yaml.components.securitySchemes.apiKeyAuth, { type: 'apiKey', in: 'header', name: 'X-API-Key' });

  // The GUI keeps working on the stored data: every list item has an id.
  const stored = await store.getProtocol(created.id);
  assert.ok(stored.spec.endpoints.every((e) => e.id && e.parameters.every((p) => p.id)));
  assert.ok(stored.spec.models[0].schema.properties.every((p) => p.id));
});

test('model rename follows references and delete is guarded', async () => {
  const renamed = await call('rename_model', { protocol: 'Orders API', from: 'Order', to: 'PurchaseOrder' });
  assert.deepEqual(errorsOf(renamed), []);
  const doc = await call('get_protocol', { protocol: 'Orders API' });
  assert.deepEqual(doc.spec.endpoints[0].responses[0].schema, { $ref: '#/components/schemas/PurchaseOrder' });

  await assert.rejects(call('delete_model', { protocol: 'Orders API', name: 'PurchaseOrder' }), /referenced 3 time/);
  const forced = await call('delete_model', { protocol: 'Orders API', name: 'PurchaseOrder', force: true });
  assert.ok(errorsOf(forced).some((i) => i.message === 'Unknown model "PurchaseOrder"'));
});

test('designs a JSON-RPC service', async () => {
  await call('create_protocol', { name: 'Billing RPC', type: 'jsonrpc' });
  await call('set_jsonrpc_param_structure', { protocol: 'Billing RPC', paramStructure: 'by-position' });
  await call('upsert_method', {
    protocol: 'Billing RPC',
    name: 'invoice.get',
    params: [{ name: 'id', required: true, schema: { type: 'integer' } }],
    result: { name: 'invoice', schema: { type: 'object', properties: { amount: { type: 'number' } } } },
    errors: [{ code: 1001, message: 'Invoice not found' }],
  });
  const renamed = await call('upsert_method', { protocol: 'Billing RPC', name: 'invoice.get', new_name: 'invoice.fetch', summary: 'Fetch' });
  assert.deepEqual(errorsOf(renamed), []);
  const doc = await call('export_protocol', { protocol: 'Billing RPC', file: 'openrpc.json' });
  assert.equal(doc.methods[0].name, 'invoice.fetch');
  assert.equal(doc.methods[0].summary, 'Fetch');
  assert.equal(doc.methods[0].paramStructure, 'by-position');
  assert.deepEqual(doc.methods[0].errors, [{ code: 1001, message: 'Invoice not found' }]);

  await assert.rejects(call('upsert_endpoint', { protocol: 'Billing RPC', method: 'GET', path: '/x' }), /only works on rest/);
  await call('delete_method', { protocol: 'Billing RPC', name: 'invoice.fetch' });
  assert.equal((await call('get_protocol', { protocol: 'Billing RPC' })).spec.methods.length, 0);
});

test('designs a WebSocket protocol with replies', async () => {
  await call('create_protocol', { name: 'Live Feed', type: 'websocket' });
  await call('set_servers', { protocol: 'Live Feed', servers: [{ url: 'wss://feed.example.com/ws' }] });
  await call('upsert_channel', { protocol: 'Live Feed', address: '/feed/{topic}', description: 'Topic feed' });
  await call('upsert_message', { protocol: 'Live Feed', channel: '/feed/{topic}', name: 'subscribe', direction: 'client', payload: { type: 'object', properties: { since: { type: 'string', format: 'date-time' } } } });
  await call('upsert_message', { protocol: 'Live Feed', channel: '/feed/{topic}', name: 'subscribed', direction: 'server' });
  await call('upsert_message', { protocol: 'Live Feed', channel: '/feed/{topic}', name: 'subscribe', reply: 'subscribed' });
  // Renaming the reply target keeps the link.
  const r = await call('upsert_message', { protocol: 'Live Feed', channel: '/feed/{topic}', name: 'subscribed', new_name: 'subscriptionAck' });
  assert.deepEqual(errorsOf(r), []);

  const doc = parse(await call('export_protocol', { protocol: 'Live Feed', file: 'asyncapi.yaml' }));
  assert.equal(doc.operations.subscribe.action, 'receive');
  assert.deepEqual(doc.operations.subscribe.reply.messages, [{ $ref: '#/channels/feed_topic/messages/subscriptionAck' }]);
  assert.equal(doc.servers.server1.pathname, '/ws');

  await call('delete_message', { protocol: 'Live Feed', channel: '/feed/{topic}', name: 'subscriptionAck' });
  const after = await call('get_protocol', { protocol: 'Live Feed' });
  assert.equal(after.spec.channels[0].messages[0].reply, '');
});

test('replace_protocol_spec round-trips get_protocol output', async () => {
  await call('create_protocol', { name: 'Round Trip', type: 'rest', template: true });
  const before = await call('get_protocol', { protocol: 'Round Trip' });
  await call('replace_protocol_spec', { protocol: 'Round Trip', spec: before.spec });
  const again = await call('get_protocol', { protocol: 'Round Trip' });
  assert.deepEqual(again.spec, before.spec);
  assert.equal(again.revision, before.revision + 1);
});

test('protocol management tools', async () => {
  const info = await call('update_protocol_info', { protocol: 'Round Trip', name: 'Round Trip 2', version: '2.0.0' });
  assert.equal(info.protocol.version, '2.0.0');
  const dup = await call('duplicate_protocol', { protocol: 'Round Trip 2', name: 'Copy' });
  const design = await call('export_protocol', { protocol: dup.id, file: 'design.json' });
  await call('delete_protocol', { protocol: dup.id });
  const imported = await call('import_design', { design });
  assert.equal(imported.id, design.id, 'the original id is reused when free');
  assert.equal((await call('validate_protocol', { protocol: 'Copy' })).valid, true);
  assert.ok((await call('list_protocols')).some((p) => p.name === 'Copy'));
  assert.deepEqual(await call('infer_schema', { example: { id: 1, at: '2024-01-01' } }), {
    type: 'object',
    properties: { id: { type: 'integer' }, at: { type: 'string', format: 'date' } },
    required: ['id', 'at'],
  });
  await assert.rejects(call('get_protocol', { protocol: 'does not exist' }), /No protocol/);
});

test('GitHub tools commit and pull', async () => {
  const settings = await call('github_update_settings', { owner: 'acme', repo: 'specs', branch: 'main', basePath: 'apis', token: 'ghp_test0000' });
  assert.equal(settings.token, undefined);
  assert.equal(settings.hasToken, true);
  assert.equal((await call('github_test_connection')).fullName, 'acme/specs');
  assert.ok((await call('github_list_branches')).includes('main'));

  const commit = await call('github_commit', { protocols: ['Live Feed', 'Billing RPC'], message: 'Add feed and billing', branch: 'design/feeds' });
  assert.equal(commit.createdBranch, true);
  const files = github.state.filesAt('design/feeds');
  assert.ok(files['apis/live-feed/asyncapi.yaml']);
  assert.ok(files['apis/billing-rpc/openrpc.json']);

  // Commits are blocked by validation errors (Orders API references a deleted model).
  await assert.rejects(call('github_commit', { protocols: ['Orders API'], message: 'x' }), /Fix validation errors/);

  const remote = await call('github_list_remote', { branch: 'design/feeds' });
  assert.deepEqual(remote.paths.sort(), ['apis/billing-rpc/design.json', 'apis/live-feed/design.json']);
  await call('update_protocol_info', { protocol: 'Live Feed', description: 'local edit' });
  const pulled = await call('github_pull', { paths: ['apis/live-feed/design.json'], branch: 'design/feeds' });
  assert.equal(pulled[0].status, 'updated');
  assert.equal((await call('get_protocol', { protocol: 'Live Feed' })).description, '');
});

test('MCP over HTTP at /mcp, protected against DNS rebinding', async () => {
  const app = createApp({ store, serveClient: false });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const url = `http://127.0.0.1:${server.address().port}/mcp`;
  try {
    const http = new Client({ name: 'http-test', version: '1.0.0' });
    await http.connect(new StreamableHTTPClientTransport(new URL(url)));
    const res = await http.callTool({ name: 'list_protocols', arguments: {} });
    assert.ok(JSON.parse(res.content[0].text).some((p) => p.name === 'Live Feed'));
    const { resources } = await http.listResources();
    assert.ok(resources.some((r) => r.name === 'Live Feed · asyncapi.yaml'));
    await http.close();

    // fetch() always sends the URL's host, so use node:http to forge a Host header
    // the way a DNS-rebinding page would.
    const status = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      const req = request(url, { method: 'POST', headers: { host: 'evil.example', 'content-type': 'application/json', accept: 'application/json, text/event-stream' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end(body);
    });
    assert.equal(status, 403);
  } finally {
    server.close();
  }
});

test('stdio entry point starts and serves tools', async () => {
  const stdio = new Client({ name: 'stdio-test', version: '1.0.0' });
  await stdio.connect(new StdioClientTransport({ command: process.execPath, args: ['server/mcp-stdio.js'], env: { ...process.env, MONGODB_DB: dbName }, stderr: 'ignore' }));
  const res = await stdio.callTool({ name: 'list_protocols', arguments: {} });
  assert.ok(JSON.parse(res.content[0].text).some((p) => p.name === 'Billing RPC'));
  await stdio.close();
});
