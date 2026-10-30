async function request(method, url, body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `${res.status} ${res.statusText}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  listProtocols: () => request('GET', '/protocols'),
  getProtocol: (id) => request('GET', `/protocols/${id}`),
  createProtocol: (body) => request('POST', '/protocols', body),
  importProtocol: (design) => request('POST', '/protocols/import', design),
  saveProtocol: (p) => request('PUT', `/protocols/${p._id}`, p),
  deleteProtocol: (id) => request('DELETE', `/protocols/${id}`),
  duplicateProtocol: (id) => request('POST', `/protocols/${id}/duplicate`),
  exportDraft: (p) => request('POST', '/export', p),
  versions: {
    list: (id) => request('GET', `/protocols/${id}/versions`),
    suggest: (id) => request('GET', `/protocols/${id}/versions/suggest`),
    get: (id, version) => request('GET', `/protocols/${id}/versions/${encodeURIComponent(version)}`),
    release: (id, body) => request('POST', `/protocols/${id}/versions`, body),
    tag: (id, version, body = {}) => request('POST', `/protocols/${id}/versions/${encodeURIComponent(version)}/tag`, body),
    remove: (id, version) => request('DELETE', `/protocols/${id}/versions/${encodeURIComponent(version)}`),
    diff: (id, from, to = 'current') => request('GET', `/protocols/${id}/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`),
  },
  github: {
    getSettings: () => request('GET', '/github/settings'),
    saveSettings: (s) => request('PUT', '/github/settings', s),
    test: () => request('POST', '/github/test'),
    repos: () => request('GET', '/github/repos'),
    disconnect: () => request('POST', '/github/oauth/disconnect'),
    /** Full-page navigation: GitHub's consent screen, then back to the app (keeping `hash`). */
    signIn: (hash = '') => window.location.assign(`/api/github/oauth/start${hash ? `?return=${encodeURIComponent(hash)}` : ''}`),
    branches: () => request('GET', '/github/branches'),
    commit: (body) => request('POST', '/github/commit', body),
    remote: (branch) => request('GET', `/github/remote${branch ? `?branch=${encodeURIComponent(branch)}` : ''}`),
    pull: (body) => request('POST', '/github/pull', body),
  },
};
