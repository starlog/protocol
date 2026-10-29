/**
 * In-memory fake of the parts of the GitHub REST API the client uses.
 * Returns a fetch implementation plus the repo state for assertions.
 */
export function fakeGitHub({ empty = false, branches = { main: 'c0' } } = {}) {
  const state = {
    refs: empty ? {} : { ...branches },
    commits: empty ? {} : { c0: { sha: 'c0', tree: 't0', parents: [], message: 'init' } },
    trees: empty ? {} : { t0: { 'README.md': '# repo' } },
    tags: {},
    tagObjects: {},
    calls: [],
    seq: 0,
  };
  const id = (p) => `${p}${++state.seq}`;
  const json = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const method = init.method;
    const body = init.body ? JSON.parse(init.body) : undefined;
    state.calls.push(`${method} ${pathname}`);
    if (!init.headers.Authorization?.startsWith('Bearer ')) return json(401, { message: 'Bad credentials' });

    const m = pathname.match(/^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/);
    if (!m || m[1] !== 'acme' || m[2] !== 'specs') return json(404, { message: 'Not Found' });
    const rest = m[3] || '';

    if (method === 'GET' && rest === '') {
      return json(200, { full_name: 'acme/specs', private: true, default_branch: 'main', permissions: { push: true }, html_url: 'https://github.com/acme/specs' });
    }
    if (method === 'GET' && rest === '/branches') return json(200, Object.keys(state.refs).map((name) => ({ name })));

    let r;
    if (method === 'GET' && (r = rest.match(/^\/git\/ref\/heads\/(.+)$/))) {
      if (empty) return json(409, { message: 'Git Repository is empty.' });
      const sha = state.refs[decodeURIComponent(r[1])];
      return sha ? json(200, { object: { sha } }) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && rest === '/git/refs') {
      if (body.ref.startsWith('refs/tags/')) {
        const name = body.ref.slice('refs/tags/'.length);
        if (state.tags[name]) return json(422, { message: 'Reference already exists' });
        state.tags[name] = body.sha;
        return json(201, { ref: body.ref });
      }
      state.refs[body.ref.replace('refs/heads/', '')] = body.sha;
      return json(201, { ref: body.ref });
    }
    if (method === 'POST' && rest === '/git/tags') {
      const sha = id('tag');
      state.tagObjects[sha] = body;
      return json(201, { sha });
    }
    if (method === 'PATCH' && (r = rest.match(/^\/git\/refs\/heads\/(.+)$/))) {
      state.refs[decodeURIComponent(r[1])] = body.sha;
      return json(200, {});
    }
    if (method === 'GET' && (r = rest.match(/^\/git\/commits\/(.+)$/))) {
      const c = state.commits[r[1]];
      return c ? json(200, { sha: c.sha, tree: { sha: c.tree }, html_url: `https://github.com/acme/specs/commit/${c.sha}` }) : json(404, { message: 'Not Found' });
    }
    if (method === 'POST' && rest === '/git/trees') {
      const files = { ...(state.trees[body.base_tree] || {}) };
      for (const e of body.tree) files[e.path] = e.content;
      const existing = Object.entries(state.trees).find(([, t]) => JSON.stringify(t) === JSON.stringify(files));
      if (existing) return json(201, { sha: existing[0] });
      const sha = id('t');
      state.trees[sha] = files;
      return json(201, { sha });
    }
    if (method === 'POST' && rest === '/git/commits') {
      const sha = id('c');
      state.commits[sha] = { sha, tree: body.tree, parents: body.parents, message: body.message, author: body.author };
      return json(201, { sha, html_url: `https://github.com/acme/specs/commit/${sha}` });
    }
    if (method === 'PUT' && (r = rest.match(/^\/contents\/(.+)$/))) {
      const sha = id('c');
      const tree = id('t');
      state.trees[tree] = { [decodeURIComponent(r[1])]: Buffer.from(body.content, 'base64').toString('utf8') };
      state.commits[sha] = { sha, tree, parents: [], message: body.message };
      state.refs[body.branch] = sha;
      empty = false;
      return json(201, { commit: { sha, html_url: `https://github.com/acme/specs/commit/${sha}` } });
    }
    if (method === 'GET' && (r = rest.match(/^\/git\/trees\/(.+)$/))) {
      const commit = state.commits[r[1]];
      const files = state.trees[commit?.tree] || {};
      return json(200, { tree: Object.keys(files).map((path) => ({ path, type: 'blob' })) });
    }
    if (method === 'GET' && (r = rest.match(/^\/contents\/(.+)$/))) {
      const branch = searchParams.get('ref');
      const files = state.trees[state.commits[state.refs[branch]]?.tree] || {};
      const content = files[decodeURIComponent(r[1])];
      return content === undefined ? json(404, { message: 'Not Found' }) : json(200, { content: Buffer.from(content).toString('base64') });
    }
    return json(500, { message: `fake: unhandled ${method} ${pathname}` });
  };

  /** Files at the head of a branch. */
  state.filesAt = (branch) => state.trees[state.commits[state.refs[branch]]?.tree] || {};
  /** Files in the commit an annotated tag points at. */
  state.filesAtTag = (tag) => state.trees[state.commits[state.tagObjects[state.tags[tag]]?.object]?.tree] || {};
  return { fetchImpl, state };
}
