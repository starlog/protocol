// Minimal GitHub REST client built on fetch. Commits several files atomically
// using the Git Data API (tree → commit → ref update).

export class GitHubError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const encPath = (path) => path.split('/').map(encodeURIComponent).join('/');

export class GitHubClient {
  constructor({ token, apiUrl = 'https://api.github.com', fetchImpl = globalThis.fetch }) {
    if (!token) throw new GitHubError(400, 'GitHub token is not configured');
    this.token = token;
    this.apiUrl = apiUrl.replace(/\/+$/, '');
    this.fetch = fetchImpl;
  }

  async request(method, path, body) {
    const res = await this.fetch(this.apiUrl + path, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'protocol-designer',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { message: text };
    }
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${method} ${path}: ${data?.message || res.statusText}`);
    return data;
  }

  repo(owner, repo) {
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  }

  getRepo(owner, repo) {
    return this.request('GET', this.repo(owner, repo));
  }

  async listBranches(owner, repo) {
    const branches = await this.request('GET', `${this.repo(owner, repo)}/branches?per_page=100`);
    return branches.map((b) => b.name);
  }

  /** Head commit sha of a branch, or null when the branch (or the whole repo) is empty/missing. */
  async getBranchHead(owner, repo, branch) {
    try {
      const ref = await this.request('GET', `${this.repo(owner, repo)}/git/ref/heads/${encPath(branch)}`);
      return ref.object.sha;
    } catch (err) {
      if (err.status === 404 || err.status === 409) return null;
      throw err;
    }
  }

  /**
   * Commits `files` ([{ path, content }]) to `branch` in a single commit.
   * Creates the branch from the default branch when it does not exist yet.
   * With updateRef=false the commit is created on top of the branch head but the
   * branch is left where it is (used to tag an older version).
   */
  async commitFiles({ owner, repo, branch, files, message, author, updateRef = true }) {
    if (!files.length) throw new GitHubError(400, 'Nothing to commit');
    const base = this.repo(owner, repo);
    let headSha = await this.getBranchHead(owner, repo, branch);
    let createdBranch = false;
    let pending = files;

    if (!headSha && !updateRef) throw new GitHubError(404, `Branch "${branch}" does not exist`);
    if (!headSha) {
      const info = await this.getRepo(owner, repo);
      const defaultHead = info.default_branch ? await this.getBranchHead(owner, repo, info.default_branch) : null;
      if (defaultHead) {
        await this.request('POST', `${base}/git/refs`, { ref: `refs/heads/${branch}`, sha: defaultHead });
        headSha = defaultHead;
      } else {
        // The Git Data API rejects empty repositories; the contents API can create the first commit.
        const [first, ...rest] = files;
        const created = await this.request('PUT', `${base}/contents/${encPath(first.path)}`, {
          message,
          branch,
          content: Buffer.from(first.content, 'utf8').toString('base64'),
          ...(author && { author, committer: author }),
        });
        headSha = created.commit.sha;
        pending = rest;
        if (!pending.length) {
          return { sha: headSha, url: created.commit.html_url, branch, createdBranch: true, files: files.map((f) => f.path) };
        }
      }
      createdBranch = true;
    }

    const headCommit = await this.request('GET', `${base}/git/commits/${headSha}`);
    const tree = await this.request('POST', `${base}/git/trees`, {
      base_tree: headCommit.tree.sha,
      tree: pending.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    });

    if (tree.sha === headCommit.tree.sha) {
      return { sha: headSha, url: headCommit.html_url, branch, createdBranch, noChanges: true, files: files.map((f) => f.path) };
    }

    const commit = await this.request('POST', `${base}/git/commits`, {
      message,
      tree: tree.sha,
      parents: [headSha],
      ...(author && { author }),
    });
    if (updateRef) await this.request('PATCH', `${base}/git/refs/heads/${encPath(branch)}`, { sha: commit.sha });
    return { sha: commit.sha, url: commit.html_url, branch, createdBranch, files: files.map((f) => f.path) };
  }

  /** Creates an annotated tag pointing at commit `sha`. */
  async createTag({ owner, repo, tag, message, sha, tagger }) {
    const base = this.repo(owner, repo);
    const object = await this.request('POST', `${base}/git/tags`, {
      tag,
      message: message || tag,
      object: sha,
      type: 'commit',
      ...(tagger && { tagger: { ...tagger, date: new Date().toISOString() } }),
    });
    try {
      await this.request('POST', `${base}/git/refs`, { ref: `refs/tags/${tag}`, sha: object.sha });
    } catch (err) {
      if (err.status === 422) throw new GitHubError(409, `Tag "${tag}" already exists on GitHub`);
      throw err;
    }
    return { tag, tagSha: object.sha, commitSha: sha };
  }

  /** Paths of every `design.json` under `basePath` on `branch`. */
  async listDesignFiles({ owner, repo, branch, basePath = '' }) {
    const head = await this.getBranchHead(owner, repo, branch);
    if (!head) return [];
    const tree = await this.request('GET', `${this.repo(owner, repo)}/git/trees/${head}?recursive=1`);
    const prefix = basePath ? `${basePath.replace(/\/+$/, '')}/` : '';
    return tree.tree
      .filter((e) => e.type === 'blob' && e.path.startsWith(prefix) && /(^|\/)design\.json$/.test(e.path))
      .map((e) => e.path);
  }

  async getFileText({ owner, repo, branch, path }) {
    const file = await this.request('GET', `${this.repo(owner, repo)}/contents/${encPath(path)}?ref=${encodeURIComponent(branch)}`);
    return Buffer.from(file.content, 'base64').toString('utf8');
  }
}
