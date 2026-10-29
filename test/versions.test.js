import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { parse } from 'yaml';
import { createApp } from '../server/app.js';
import { createMcpServer } from '../server/mcp/server.js';
import { templateSpec } from '../server/model.js';
import { createService } from '../server/service.js';
import { connectDb, createStore } from '../server/store.js';
import { bumpVersion, compareSemver, diffFiles, diffProtocols, formatTag, parseSemver, suggestBump } from '../server/versioning.js';
import { fakeGitHub } from './helpers.js';

// ── Pure functions ────────────────────────────────────────────────────────────

test('semver parsing, ordering and bumps', () => {
  assert.ok(parseSemver('1.2.3'));
  assert.ok(parseSemver('2.0.0-rc.1'));
  assert.equal(parseSemver('1.2'), null);
  assert.equal(parseSemver('v1.2.3'), null);
  const sorted = ['1.0.0', '1.10.0', '1.2.0', '2.0.0-rc.1', '2.0.0-beta.2', '2.0.0', '0.9.9'].sort(compareSemver);
  assert.deepEqual(sorted, ['0.9.9', '1.0.0', '1.2.0', '1.10.0', '2.0.0-beta.2', '2.0.0-rc.1', '2.0.0']);
  assert.equal(bumpVersion('1.2.3', 'patch'), '1.2.4');
  assert.equal(bumpVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(bumpVersion('1.2.3', 'major'), '2.0.0');
  assert.equal(bumpVersion('2.0.0-rc.1', 'patch'), '2.0.0');
  assert.equal(formatTag('{name}/v{version}', 'orders-api', '1.2.0'), 'orders-api/v1.2.0');
});

const restProtocol = () => ({ name: 'Shop', type: 'rest', description: 'd', spec: structuredClone(templateSpec('rest')) });

test('semantic diff: additions only suggest a minor bump', () => {
  const a = restProtocol();
  const b = structuredClone(a);
  b.spec.endpoints.push({ ...b.spec.endpoints[0], id: 'n', method: 'DELETE', path: '/items/{id}' });
  b.spec.models[0].schema.properties.push({ id: 'x', name: 'color', required: false, schema: { type: 'string' } });
  const changes = diffProtocols(a, b);
  assert.deepEqual(
    changes.map((c) => [c.kind, c.location, c.breaking]),
    [
      ['added', 'Item.color', false],
      ['added', 'DELETE /items/{id}', false],
    ],
  );
  assert.equal(suggestBump(changes), 'minor');
});

test('semantic diff: flags breaking changes', () => {
  const a = restProtocol();
  const b = structuredClone(a);
  b.spec.endpoints = b.spec.endpoints.filter((e) => !(e.method === 'GET' && e.path === '/items')); // removed endpoint
  const post = b.spec.endpoints.find((e) => e.method === 'POST');
  post.requestBody.schema = { type: 'object', properties: [{ id: 'q', name: 'sku', required: true, schema: { type: 'string' } }] }; // body type ref → object
  b.spec.models[0].schema.properties.find((p) => p.name === 'price').schema = { type: 'string' }; // type change
  b.spec.models[1].description = 'Error payload v2'; // cosmetic
  const changes = diffProtocols(a, b);
  const find = (loc) => changes.find((c) => c.location === loc);
  assert.equal(find('GET /items').kind, 'removed');
  assert.equal(find('GET /items').breaking, true);
  assert.match(find('Item.price').detail, /number → string/);
  assert.equal(find('Item.price').breaking, true);
  assert.equal(find('POST /items › request body').breaking, true);
  assert.equal(find('Error').breaking, false);
  assert.equal(suggestBump(changes), 'major');
});

test('semantic diff: request vs response direction for websocket payloads', () => {
  const a = { name: 'WS', type: 'websocket', spec: structuredClone(templateSpec('websocket')) };
  const b = structuredClone(a);
  const [send, ack] = b.spec.channels[0].messages;
  send.payload.properties.push({ id: 'r', name: 'mentions', required: true, schema: { type: 'array', items: { type: 'string' } } }); // new required input
  ack.payload.properties.push({ id: 's', name: 'sentAt', required: true, schema: { type: 'string', format: 'date-time' } }); // new output
  const changes = diffProtocols(a, b);
  const input = changes.find((c) => c.location.endsWith('sendMessage › payload.mentions'));
  const output = changes.find((c) => c.location.endsWith('messageAck › payload.sentAt'));
  assert.equal(input.breaking, true);
  assert.equal(output.breaking, false);
});

test('semantic diff: models follow the direction they are used in', () => {
  const a = { name: 'WS', type: 'websocket', spec: structuredClone(templateSpec('websocket')) };
  const b = structuredClone(a);
  // ChatMessage is only sent server → client (messageReceived).
  b.spec.models[0].schema.properties.push({ id: 'e', name: 'editedAt', required: true, schema: { type: 'string', format: 'date-time' } });
  b.spec.models[0].schema.properties = b.spec.models[0].schema.properties.filter((p) => p.name !== 'author');
  const changes = diffProtocols(a, b);
  assert.equal(changes.find((c) => c.location === 'ChatMessage.editedAt').breaking, false, 'new required output field is safe');
  assert.equal(changes.find((c) => c.location === 'ChatMessage.author').breaking, true, 'removed output field breaks readers');

  // Once a client message also sends it, the model gets both rules.
  const c = structuredClone(b);
  c.spec.channels[0].messages[0].payload = { type: 'ref', ref: 'ChatMessage' };
  const both = diffProtocols(a, c);
  assert.equal(both.find((x) => x.location === 'ChatMessage.editedAt').breaking, true);
});

test('file diff returns hunks per generated file', () => {
  const a = restProtocol();
  const b = structuredClone(a);
  b.spec.endpoints[0].summary = 'List all items';
  const files = diffFiles(a, b, { unified: true });
  const spec = files.find((f) => f.name === 'openapi.yaml');
  assert.equal(spec.changed, true);
  assert.equal(spec.additions, 1);
  assert.equal(spec.deletions, 1);
  assert.ok(spec.hunks[0].lines.includes('-      summary: List items'));
  assert.ok(spec.hunks[0].lines.includes('+      summary: List all items'));
  assert.match(spec.patch, /^--- a\/openapi.yaml/m);
});

// ── Service, HTTP API and MCP ─────────────────────────────────────────────────

const dbName = `protocol_designer_versions_test_${process.pid}`;
let mongo;
let db;
let github;
let server;
let base;
let mcp;

before(async () => {
  ({ client: mongo, db } = await connectDb({ dbName }));
  github = fakeGitHub();
  const store = createStore(db);
  const app = createApp({ store, fetchImpl: github.fetchImpl, serveClient: false });
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}/api`;

  const [c, s] = InMemoryTransport.createLinkedPair();
  await createMcpServer(createService(store, { fetchImpl: github.fetchImpl })).connect(s);
  mcp = new Client({ name: 't', version: '1' });
  await mcp.connect(c);
});

after(async () => {
  await mcp.close();
  server.close();
  await db.dropDatabase();
  await mongo.close();
});

async function api(method, path, body) {
  const res = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function tool(name, args) {
  const res = await mcp.callTool({ name, arguments: args });
  if (res.isError) throw new Error(res.content[0].text);
  try {
    return JSON.parse(res.content[0].text);
  } catch {
    return res.content[0].text;
  }
}

test('release, view, diff and tag versions over the HTTP API', async () => {
  await api('PUT', '/github/settings', { owner: 'acme', repo: 'specs', branch: 'main', basePath: 'protocols', token: 'ghp_x1234' });
  const p = (await api('POST', '/protocols', { name: 'Catalog', type: 'rest' })).body;

  // First release, locally only.
  assert.deepEqual((await api('GET', `/protocols/${p._id}/versions/suggest`)).body, { latest: null, version: '1.0.0', bump: null, changes: 0 });
  const r1 = await api('POST', `/protocols/${p._id}/versions`, { version: '1.0.0', notes: 'Initial release', revision: p.revision });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.equal(r1.body.version.git, null);

  // Edit: add an optional field → minor.
  const cur = (await api('GET', `/protocols/${p._id}`)).body;
  cur.spec.models[0].schema.properties.push({ id: 'c1', name: 'color', required: false, schema: { type: 'string' } });
  const saved = (await api('PUT', `/protocols/${p._id}`, cur)).body;
  const suggestion = (await api('GET', `/protocols/${p._id}/versions/suggest`)).body;
  assert.deepEqual(suggestion, { latest: '1.0.0', version: '1.1.0', bump: 'minor', changes: 1 });

  // Versions must increase, and the revision must match what the user saw.
  assert.equal((await api('POST', `/protocols/${p._id}/versions`, { version: '1.0.0', revision: saved.revision })).status, 400);
  assert.equal((await api('POST', `/protocols/${p._id}/versions`, { version: '1.1.0', revision: saved.revision - 1 })).status, 409);
  assert.equal((await api('POST', `/protocols/${p._id}/versions`, { version: 'one' })).status, 400);

  // Release 1.1.0 with push: committed to main and tagged.
  const r2 = await api('POST', `/protocols/${p._id}/versions`, { version: '1.1.0', notes: 'Add color', revision: saved.revision, push: true });
  assert.equal(r2.status, 201);
  assert.equal(r2.body.gitError, undefined);
  assert.equal(r2.body.version.git.tag, 'catalog/v1.1.0');
  assert.equal(github.state.tags['catalog/v1.1.0'] !== undefined, true);
  assert.equal(github.state.tagObjects[github.state.tags['catalog/v1.1.0']].message, 'Release Catalog v1.1.0\n\nAdd color');
  assert.match(github.state.filesAt('main')['protocols/catalog/openapi.yaml'], /version: 1\.1\.0/);
  const afterRelease = (await api('GET', `/protocols/${p._id}`)).body;
  assert.equal(afterRelease.version, '1.1.0');
  assert.equal(afterRelease.github.committedRevision, afterRelease.revision);

  // Tag the older 1.0.0 later: its commit holds 1.0.0 content, but main is not moved.
  const mainBefore = github.state.refs.main;
  const tagged = await api('POST', `/protocols/${p._id}/versions/1.0.0/tag`, {});
  assert.equal(tagged.status, 200, JSON.stringify(tagged.body));
  assert.equal(tagged.body.onBranch, false);
  assert.equal(github.state.refs.main, mainBefore);
  assert.match(github.state.filesAtTag('catalog/v1.0.0')['protocols/catalog/openapi.yaml'], /version: 1\.0\.0/);
  assert.equal((await api('POST', `/protocols/${p._id}/versions/1.0.0/tag`, {})).status, 409, 'cannot tag twice');

  // List and view.
  const list = (await api('GET', `/protocols/${p._id}/versions`)).body;
  assert.deepEqual(list.map((v) => v.version), ['1.1.0', '1.0.0']);
  assert.equal(list[0].spec, undefined);
  const v1 = (await api('GET', `/protocols/${p._id}/versions/1.0.0`)).body;
  assert.equal(parse(v1.files.find((f) => f.name === 'openapi.yaml').content).info.version, '1.0.0');
  assert.ok(!v1.spec.models[0].schema.properties.some((x) => x.name === 'color'));

  // Diff between versions.
  const d = (await api('GET', `/protocols/${p._id}/diff?from=1.0.0&to=1.1.0`)).body;
  assert.equal(d.from.ref, '1.0.0');
  assert.equal(d.to.ref, '1.1.0');
  assert.deepEqual(d.summary, { added: 1, removed: 0, changed: 0, breaking: 0, suggestedBump: 'minor' });
  assert.ok(d.changes.some((c) => c.location === 'Item.color' && c.kind === 'added'));
  assert.ok(d.files.find((f) => f.name === 'openapi.yaml').changed);
  assert.deepEqual((await api('GET', `/protocols/${p._id}/diff?from=1.1.0`)).body.changes, [], 'current equals 1.1.0');

  // Tagged versions are protected; protocol deletion removes its history.
  assert.equal((await api('DELETE', `/protocols/${p._id}/versions/1.1.0`)).status, 409);
  assert.equal((await api('DELETE', `/protocols/${p._id}`)).status, 204);
  assert.equal(await db.collection('versions').countDocuments({ protocolId: p._id }), 0);
});

test('a GitHub failure keeps the local version', async () => {
  const p = (await api('POST', '/protocols', { name: 'Orders', type: 'jsonrpc' })).body;
  await api('POST', `/protocols/${p._id}/versions`, { version: '1.0.0', push: true });
  // Same tag name already exists remotely → second protocol with same folder name fails to tag.
  github.state.tags['orders/v2.0.0'] = 'x';
  const cur = (await api('GET', `/protocols/${p._id}`)).body;
  const r = await api('POST', `/protocols/${p._id}/versions`, { version: '2.0.0', push: true, revision: cur.revision });
  assert.equal(r.status, 201);
  assert.match(r.body.gitError, /already exists/);
  assert.equal(r.body.version.git, null);
  assert.equal((await api('DELETE', `/protocols/${p._id}/versions/2.0.0`)).status, 204, 'untagged versions can be deleted');
});

test('validation errors block a release', async () => {
  const p = (await api('POST', '/protocols', { name: 'Broken', type: 'rest' })).body;
  p.spec.endpoints[0].path = 'no-slash';
  await api('PUT', `/protocols/${p._id}`, p);
  const r = await api('POST', `/protocols/${p._id}/versions`, { version: '1.0.0' });
  assert.equal(r.status, 422);
});

test('version tools over MCP', async () => {
  await tool('create_protocol', { name: 'Feed', type: 'websocket', template: true });
  const first = await tool('release_version', { protocol: 'Feed', notes: 'First' });
  assert.equal(first.released.version, '1.0.0');
  await assert.rejects(tool('release_version', { protocol: 'Feed' }), /Nothing changed since 1\.0\.0/);

  await tool('upsert_message', { protocol: 'Feed', channel: '/rooms/{roomId}', name: 'messageAck', direction: 'server', payload: { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, sentAt: { type: 'string', format: 'date-time' } }, required: ['id', 'sentAt'] } });
  const diff = await tool('diff_versions', { protocol: 'Feed', from: '1.0.0', include_files: true });
  assert.equal(diff.summary.suggestedBump, 'minor');
  assert.match(diff.files.find((f) => f.name === 'asyncapi.yaml').patch, /^\+\s+format: date-time$/m);

  const second = await tool('release_version', { protocol: 'Feed', push_to_github: true, notes: 'Ack carries sentAt' });
  assert.equal(second.released.version, '1.1.0');
  assert.equal(second.released.git.tag, 'feed/v1.1.0');

  await tool('delete_message', { protocol: 'Feed', channel: '/rooms/{roomId}', name: 'messageReceived' });
  assert.equal((await tool('diff_versions', { protocol: 'Feed', from: '1.1.0' })).summary.suggestedBump, 'major');
  const major = await tool('release_version', { protocol: 'Feed', bump: 'major' });
  assert.equal(major.released.version, '2.0.0');

  // Re-sending an unchanged schema keeps editor ids, so design.json does not churn.
  const ackPayload = { type: 'object', properties: { id: { type: 'string', format: 'uuid' }, sentAt: { type: 'string', format: 'date-time' } }, required: ['id', 'sentAt'] };
  await tool('upsert_message', { protocol: 'Feed', channel: '/rooms/{roomId}', name: 'messageAck', payload: ackPayload });
  await tool('upsert_model', { protocol: 'Feed', name: 'ChatMessage', schema: (await tool('get_protocol', { protocol: 'Feed' })).spec.models[0].schema });
  const noop = await tool('diff_versions', { protocol: 'Feed', from: '2.0.0' });
  assert.equal(noop.changes.length, 0);
  assert.equal(noop.files.find((f) => f.name === 'design.json').changed, false);

  const versions = await tool('list_versions', { protocol: 'Feed' });
  assert.deepEqual(versions.versions.map((v) => v.version), ['2.0.0', '1.1.0', '1.0.0']);
  const old = await tool('get_version', { protocol: 'Feed', version: '1.0.0' });
  assert.ok(old.spec.channels[0].messages.some((m) => m.name === 'messageReceived'));
  assert.match(await tool('get_version', { protocol: 'Feed', version: '1.0.0', file: 'asyncapi.yaml' }), /version: 1\.0\.0/);

  await tool('tag_version', { protocol: 'Feed', version: '1.0.0' });
  assert.ok(github.state.tags['feed/v1.0.0']);
  await tool('delete_version', { protocol: 'Feed', version: '2.0.0' });
  assert.equal((await tool('list_versions', { protocol: 'Feed' })).versions.length, 2);
});
