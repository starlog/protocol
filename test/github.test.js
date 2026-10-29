import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitHubClient } from '../server/github.js';
import { fakeGitHub } from './helpers.js';

const files = [
  { path: 'protocols/a/openapi.yaml', content: 'openapi: 3.1.0\n' },
  { path: 'protocols/a/design.json', content: '{}\n' },
];

test('commits several files in one commit on an existing branch', async () => {
  const { fetchImpl, state } = fakeGitHub();
  const gh = new GitHubClient({ token: 't', fetchImpl });
  const result = await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'main', files, message: 'Add a' });
  assert.equal(state.refs.main, result.sha);
  assert.deepEqual(state.commits[result.sha].parents, ['c0']);
  assert.deepEqual(Object.keys(state.filesAt('main')).sort(), ['README.md', ...files.map((f) => f.path)].sort());
  assert.equal(result.createdBranch, false);
});

test('reports no changes when content is identical', async () => {
  const { fetchImpl } = fakeGitHub();
  const gh = new GitHubClient({ token: 't', fetchImpl });
  await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'main', files, message: 'one' });
  const again = await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'main', files, message: 'two' });
  assert.equal(again.noChanges, true);
});

test('creates a missing branch from the default branch', async () => {
  const { fetchImpl, state } = fakeGitHub();
  const gh = new GitHubClient({ token: 't', fetchImpl });
  const result = await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'feature/x', files, message: 'x' });
  assert.equal(result.createdBranch, true);
  assert.equal(state.refs['feature/x'], result.sha);
  assert.equal(state.refs.main, 'c0');
});

test('bootstraps an empty repository', async () => {
  const { fetchImpl, state } = fakeGitHub({ empty: true });
  const gh = new GitHubClient({ token: 't', fetchImpl });
  const result = await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'main', files, message: 'first' });
  assert.deepEqual(Object.keys(state.filesAt('main')).sort(), files.map((f) => f.path).sort());
  assert.equal(state.refs.main, result.sha);
});

test('lists design files and reads their content', async () => {
  const { fetchImpl } = fakeGitHub();
  const gh = new GitHubClient({ token: 't', fetchImpl });
  await gh.commitFiles({ owner: 'acme', repo: 'specs', branch: 'main', files, message: 'a' });
  const paths = await gh.listDesignFiles({ owner: 'acme', repo: 'specs', branch: 'main', basePath: 'protocols' });
  assert.deepEqual(paths, ['protocols/a/design.json']);
  assert.equal(await gh.getFileText({ owner: 'acme', repo: 'specs', branch: 'main', path: paths[0] }), '{}\n');
});

test('surfaces GitHub errors with status', async () => {
  const { fetchImpl } = fakeGitHub();
  const gh = new GitHubClient({ token: 't', fetchImpl });
  await assert.rejects(gh.getRepo('acme', 'nope'), (err) => err.status === 404);
});
