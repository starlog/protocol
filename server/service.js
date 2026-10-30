// Application operations shared by the HTTP API and the MCP server.
import { createHash, randomBytes } from 'node:crypto';
import { GitHubClient, GitHubOAuth, webUrlFor } from './github.js';
import { generateFiles, toDesignFile } from './generators/index.js';
import { README_PATH, buildRepoReadme, changeFacts, changedItems, isGeneratedReadme, readmeEntries, whatsNewEntry } from './generators/repo-readme.js';
import { createReadmeWriter } from './readme-writer.js';
import { DESIGN_FORMAT, HttpError, emptySpec, sanitizeProtocolInput, slugify, templateSpec } from './model.js';
import { validateProtocol } from './validator.js';
import { MESSAGES } from '../shared/messages.js';
import { assertSemver, bumpVersion, compareSemver, diffFiles, diffProtocols, formatTag, sortVersionsDesc, summarize } from './versioning.js';

const EDITABLE_SETTINGS = ['owner', 'repo', 'branch', 'basePath', 'authorName', 'authorEmail', 'apiUrl', 'tagFormat', 'oauthClientId'];

/** How long a "Sign in with GitHub" attempt may take before its state is rejected. */
const OAUTH_STATE_TTL = 10 * 60 * 1000;
/** Expiring (GitHub App) tokens are refreshed this long before they run out. */
const REFRESH_MARGIN = 60 * 1000;
/** Language of the repository README when no web UI has told the server its language yet. */
const DEFAULT_LANGUAGE = 'ko';

/** Repository folder of a protocol; fixed after the first commit so renames don't move files. */
const protocolDir = (p, settings) => p.github?.path || joinPath(settings.basePath, slugify(p.name));

/** A version snapshot in the shape the generators expect. */
const snapshotProtocol = (v) => ({ _id: v.protocolId, name: v.name, type: v.type, version: v.version, description: v.description, spec: v.spec });

const releaseMessage = (v) => `Release ${v.name} v${v.version}${v.notes ? `\n\n${v.notes}` : ''}`;

export const joinPath = (...parts) =>
  parts
    .map((p) => String(p || '').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');

/** Validates a design.json payload and returns the protocol fields it carries. */
export function parseDesign(design) {
  if (!design || design.format !== DESIGN_FORMAT) {
    throw new HttpError(400, `Not a Protocol Designer file (expected format "${DESIGN_FORMAT}")`);
  }
  return sanitizeProtocolInput(design);
}

/** Settings as shown to the browser and MCP clients: no token, refresh token or client secret. */
export function publicSettings(s) {
  const { token, oauth, oauthClientSecret, ...rest } = s;
  return {
    ...rest,
    hasToken: !!token,
    tokenPreview: token ? `${token.slice(0, 4)}…${token.slice(-4)}` : '',
    oauth: oauth && { login: oauth.login, scopes: oauth.scopes || [], connectedAt: oauth.connectedAt || null, expiresAt: oauth.expiresAt || null },
    hasOAuthClient: !!(s.oauthClientId && oauthClientSecret),
    webUrl: webUrlFor(s.apiUrl),
  };
}

export function createService(store, { fetchImpl, readmeWriter = createReadmeWriter() } = {}) {
  // Pending "Sign in with GitHub" attempts: state → { verifier, redirectUri, returnTo, expires }.
  const oauthStates = new Map();

  const oauthApp = (settings) => new GitHubOAuth({ clientId: settings.oauthClientId, clientSecret: settings.oauthClientSecret, apiUrl: settings.apiUrl, fetchImpl });

  /** Settings with a usable token: an expiring sign-in token is refreshed first. */
  async function authorizedSettings() {
    const settings = await store.getGithubSettings();
    const { oauth } = settings;
    if (!oauth?.expiresAt || new Date(oauth.expiresAt).getTime() - Date.now() > REFRESH_MARGIN) return settings;
    if (!oauth.refreshToken) throw new HttpError(401, 'The GitHub sign-in has expired. Sign in again in GitHub settings.');
    let fresh;
    try {
      fresh = await oauthApp(settings).refresh(oauth.refreshToken);
    } catch (err) {
      throw new HttpError(401, `The GitHub sign-in has expired and could not be renewed (${err.message}). Sign in again in GitHub settings.`);
    }
    const { token, ...grant } = fresh;
    const next = { ...oauth, ...grant, refreshToken: grant.refreshToken || oauth.refreshToken };
    await store.saveGithubSettings({ token, oauth: next });
    return { ...settings, token, oauth: next };
  }

  async function connection({ needRepo = true } = {}) {
    const settings = await store.getGithubSettings();
    if (!settings.token) throw new HttpError(400, 'GitHub is not connected. Sign in or add a token in GitHub settings first.');
    if (needRepo && (!settings.owner || !settings.repo)) throw new HttpError(400, 'GitHub repository is not configured. Open GitHub settings first.');
    const authorized = await authorizedSettings();
    return { settings: authorized, client: new GitHubClient({ token: authorized.token, apiUrl: authorized.apiUrl, fetchImpl }) };
  }

  /**
   * Language of the generated repository README: the web UI sends its current language, which is
   * remembered so that commits from MCP clients use the same one.
   */
  async function readmeLanguage(lang) {
    const settings = await store.getGithubSettings();
    if (!MESSAGES[lang]) return settings.language || DEFAULT_LANGUAGE;
    if (settings.language !== lang) await store.saveGithubSettings({ language: lang });
    return lang;
  }

  /** README.md and designs on `branch`, or on the default branch a new branch will start from. */
  async function repoSnapshot(client, settings, branch) {
    const { owner, repo } = settings;
    let ref = branch;
    if (!(await client.getBranchHead(owner, repo, branch))) {
      const info = await client.getRepo(owner, repo);
      ref = info.default_branch && (await client.getBranchHead(owner, repo, info.default_branch)) ? info.default_branch : null;
    }
    if (!ref) return { readme: null, designs: new Map() };
    const read = (path) =>
      client.getFileText({ owner, repo, branch: ref, path }).catch((err) => {
        if (err.status === 404) return null;
        throw err;
      });
    const paths = await client.listDesignFiles({ owner, repo, branch: ref, basePath: settings.basePath });
    const [readme, ...texts] = await Promise.all([read(README_PATH), ...paths.map(read)]);
    const designs = new Map();
    paths.forEach((path, i) => {
      try {
        designs.set(path.replace(/\/?design\.json$/, ''), JSON.parse(texts[i]));
      } catch {
        /* not a readable design: left out of the overview */
      }
    });
    return { readme, designs };
  }

  async function latestTag(protocolId) {
    if (!protocolId || !(await store.exists(protocolId))) return null;
    return sortVersionsDesc(await store.listVersions(protocolId)).find((v) => v.git?.tag)?.git.tag || null;
  }

  /**
   * The repository README.md for a commit that writes `items` ([{ dir, design, tag? }]): created on an
   * empty branch, updated with a "What's new" entry when Protocol Designer wrote the current one, and
   * left alone when the README is someone else's or no design changed.
   * Returns { status, file?, lang, ai: 'claude' | 'off' | 'failed', aiError? }.
   */
  async function repoReadme({ client, settings, branch, lang, message, items }) {
    const snapshot = await repoSnapshot(client, settings, branch);
    if (snapshot.readme !== null && !isGeneratedReadme(snapshot.readme)) return { status: 'kept', reason: 'not generated by Protocol Designer', lang };
    const withPrevious = items.map((i) => ({ ...i, previous: snapshot.designs.get(i.dir) || null }));
    const changed = changedItems(withPrevious);
    if (snapshot.readme !== null && !changed.length) return { status: 'unchanged', lang };

    const designs = new Map(snapshot.designs);
    for (const i of items) designs.set(i.dir, i.design);
    const protocols = await Promise.all(
      [...designs].map(async ([dir, design]) => ({ dir, design, latestTag: items.find((i) => i.dir === dir)?.tag || (await latestTag(design.id)) })),
    );

    let prose = null;
    let ai = readmeWriter ? 'claude' : 'off';
    let aiError;
    if (readmeWriter) {
      try {
        prose = await readmeWriter({ lang, repo: `${settings.owner}/${settings.repo}`, protocols, commit: changed.length ? { message, changes: changeFacts(withPrevious) } : null });
      } catch (err) {
        // The README is still written, just without the prose.
        ai = 'failed';
        aiError = err.message;
      }
    }
    const entry = whatsNewEntry(lang, { message, items: withPrevious, summary: prose?.whatsNew });
    const entries = [entry, ...readmeEntries(snapshot.readme)].filter(Boolean);
    const content = buildRepoReadme(lang, { repo: settings.repo, branch, tagFormat: settings.tagFormat, protocols, entries, prose });
    return { status: snapshot.readme === null ? 'created' : 'updated', file: { path: README_PATH, content }, lang, ai, ...(aiError && { aiError }) };
  }

  const service = {
    listProtocols: () => store.listProtocols(),
    getProtocol: (id) => store.getProtocol(id),

    /** Finds a protocol by id, or by exact (case-insensitive) name. */
    async resolveProtocol(ref) {
      if (await store.exists(ref)) return store.getProtocol(ref);
      const matches = (await store.listProtocols()).filter((p) => p.name.toLowerCase() === String(ref).toLowerCase());
      if (matches.length > 1) throw new HttpError(409, `Several protocols are named "${ref}"; use the id instead (${matches.map((m) => m._id).join(', ')})`);
      if (!matches.length) throw new HttpError(404, `No protocol with id or name "${ref}"`);
      return store.getProtocol(matches[0]._id);
    },

    async createProtocol({ name, type, version, description, template = true }) {
      const data = sanitizeProtocolInput({ name, type, version, description });
      data.spec = template ? templateSpec(type) : emptySpec(type);
      return store.createProtocol(data);
    },

    async importDesign(design) {
      const data = parseDesign(design);
      const keepId = typeof design.id === 'string' && !(await store.exists(design.id));
      return store.createProtocol(data, keepId ? design.id : undefined);
    },

    async updateProtocol(id, input, revision) {
      const current = await store.getProtocol(id);
      // The type of a protocol is fixed at creation.
      const data = sanitizeProtocolInput({ ...input, type: current.type });
      return store.updateProtocol(id, data, revision);
    },

    /**
     * Read-modify-write of one protocol. `mutate` receives a copy and returns the new
     * { name, version, description, spec }. Retries when someone else saved in between.
     */
    async mutateProtocol(id, mutate, attempts = 3) {
      for (let i = 0; ; i++) {
        const current = await store.getProtocol(id);
        const next = await mutate(structuredClone(current));
        try {
          return await service.updateProtocol(id, { ...current, ...next }, current.revision);
        } catch (err) {
          if (err.status !== 409 || i >= attempts - 1) throw err;
        }
      }
    },

    deleteProtocol: (id) => store.deleteProtocol(id),

    async duplicateProtocol(id, newName) {
      const { name, type, version, description, spec } = await store.getProtocol(id);
      return store.createProtocol({ name: newName || `${name} copy`, type, version, description, spec });
    },

    /** Generated files and validation issues for a stored protocol or an unsaved draft. */
    exportDraft(draft) {
      const protocol = sanitizeProtocolInput({ ...draft, name: draft?.name || 'Untitled' });
      protocol._id = draft._id;
      return { files: generateFiles(protocol), issues: validateProtocol({ ...protocol, name: draft?.name }) };
    },

    validate: (protocol) => validateProtocol(protocol),

    // ── Versions ──────────────────────────────────────────────────────────────

    async listVersions(protocolId) {
      await store.getProtocol(protocolId);
      return sortVersionsDesc(await store.listVersions(protocolId));
    },

    async latestVersion(protocolId) {
      return sortVersionsDesc(await store.listVersions(protocolId))[0] || null;
    },

    /** One released version with its generated files. */
    async getVersion(protocolId, version) {
      const v = await store.getVersion(protocolId, version);
      return { ...v, files: generateFiles(snapshotProtocol(v)) };
    },

    /** Version the next release should get, from the change since the latest release. */
    async suggestVersion(protocolId) {
      const current = await store.getProtocol(protocolId);
      const latest = await service.latestVersion(protocolId);
      if (!latest) return { latest: null, version: current.version || '1.0.0', bump: null, changes: 0 };
      const changes = diffProtocols(await store.getVersion(protocolId, latest.version), current);
      const bump = summarize(changes).suggestedBump;
      return { latest: latest.version, version: bumpVersion(latest.version, bump || 'patch'), bump, changes: changes.length };
    },

    /**
     * Freezes the saved protocol as `version`. With push=true the files are committed
     * to the branch and tagged; a GitHub failure keeps the local version (tag it later).
     */
    async releaseVersion(protocolId, { version, notes = '', revision, push = false, branch, lang } = {}) {
      assertSemver(version);
      const current = await store.getProtocol(protocolId);
      if (revision !== undefined && revision !== null && Number(revision) !== current.revision) {
        throw new HttpError(409, 'The protocol changed since you opened it. Reload before releasing.');
      }
      const errors = validateProtocol(current).filter((i) => i.level === 'error');
      if (errors.length) throw new HttpError(422, 'Fix validation errors before releasing', { blocked: [{ id: current._id, name: current.name, issues: errors }] });

      const latest = await service.latestVersion(protocolId);
      if (latest && compareSemver(version, latest.version) <= 0) {
        throw new HttpError(400, `Version must be greater than the latest release ${latest.version}`);
      }

      // Stamp the version on the working copy so generated files carry it.
      const stamped =
        current.version === version
          ? current
          : await store.updateProtocol(protocolId, { name: current.name, type: current.type, version, description: current.description, spec: current.spec }, current.revision);
      const snapshot = await store.createVersion({
        protocolId,
        version,
        notes: String(notes || '').trim(),
        name: stamped.name,
        type: stamped.type,
        description: stamped.description,
        spec: stamped.spec,
        sourceRevision: stamped.revision,
      });

      if (!push) return { version: snapshot };
      try {
        const git = await service.github.pushVersion(protocolId, version, { branch, moveBranch: true, lang });
        return { version: { ...snapshot, git } };
      } catch (err) {
        return { version: snapshot, gitError: err.message };
      }
    },

    async deleteVersion(protocolId, version) {
      const v = await store.getVersion(protocolId, version);
      if (v.git?.tag) throw new HttpError(409, `Version ${version} is tagged on GitHub as ${v.git.tag} and cannot be deleted`);
      await store.deleteVersion(protocolId, version);
    },

    /** Resolves "current" (the saved working copy) or a released version to a snapshot. */
    async resolveSide(protocolId, ref) {
      if (!ref || ref === 'current') {
        const p = await store.getProtocol(protocolId);
        return { label: 'current', snapshot: p, meta: { version: p.version, revision: p.revision, updatedAt: p.updatedAt } };
      }
      const v = await store.getVersion(protocolId, ref);
      return { label: v.version, snapshot: snapshotProtocol(v), meta: { version: v.version, createdAt: v.createdAt, notes: v.notes, git: v.git } };
    },

    async diff(protocolId, from, to = 'current', { unified = false } = {}) {
      const a = await service.resolveSide(protocolId, from);
      const b = await service.resolveSide(protocolId, to);
      const changes = diffProtocols(a.snapshot, b.snapshot);
      return {
        from: { ref: a.label, ...a.meta },
        to: { ref: b.label, ...b.meta },
        summary: summarize(changes),
        changes,
        files: diffFiles(a.snapshot, b.snapshot, { unified, labels: [a.label, b.label] }),
      };
    },


    github: {
      async getSettings() {
        return publicSettings(await store.getGithubSettings());
      },

      async saveSettings(body = {}) {
        const values = {};
        for (const key of EDITABLE_SETTINGS) if (typeof body[key] === 'string') values[key] = body[key].trim();
        if (values.basePath !== undefined) values.basePath = joinPath(values.basePath);
        if (values.tagFormat === '') values.tagFormat = '{name}/v{version}';
        if (values.tagFormat !== undefined && !values.tagFormat.includes('{version}')) throw new HttpError(400, 'Tag format must contain {version}');
        // An empty token or secret means "keep the stored one". A pasted token replaces a sign-in.
        const unset = [];
        if (typeof body.token === 'string' && body.token.trim()) {
          values.token = body.token.trim();
          unset.push('oauth');
        }
        if (typeof body.oauthClientSecret === 'string' && body.oauthClientSecret.trim()) values.oauthClientSecret = body.oauthClientSecret.trim();
        if (body.clearOAuthClient) unset.push('oauthClientId', 'oauthClientSecret');
        await store.saveGithubSettings(values, unset);
        if (body.clearToken) return service.github.disconnect();
        return publicSettings(await store.getGithubSettings());
      },

      /**
       * First step of "Sign in with GitHub" (OAuth 2.0 authorization code + PKCE): returns the GitHub URL
       * to send the browser to. `redirectUri` must be the callback registered in the OAuth app.
       */
      async oauthStart({ redirectUri, returnTo = '' }) {
        const settings = await store.getGithubSettings();
        const app = oauthApp(settings);
        const now = Date.now();
        for (const [key, pending] of oauthStates) if (pending.expires < now) oauthStates.delete(key);
        const state = randomBytes(16).toString('base64url');
        const verifier = randomBytes(32).toString('base64url');
        oauthStates.set(state, { verifier, redirectUri, returnTo, expires: now + OAUTH_STATE_TTL });
        const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
        return { url: app.authorizeUrl({ redirectUri, state, codeChallenge }), state };
      },

      /**
       * GitHub redirected back with `code` and `state`: exchanges the code for a token and stores it.
       * Never throws; returns { ok, login | error, returnTo } so the browser can always be sent back.
       */
      async oauthCallback({ code, state, error, error_description: errorDescription } = {}) {
        const pending = typeof state === 'string' ? oauthStates.get(state) : undefined;
        if (pending) oauthStates.delete(state);
        if (!pending || pending.expires < Date.now()) return { ok: false, error: 'The sign-in link expired or was not started here. Try again.' };
        const { returnTo } = pending;
        if (error) return { ok: false, error: errorDescription || error, returnTo };
        if (!code) return { ok: false, error: 'GitHub did not return an authorization code', returnTo };
        try {
          const settings = await store.getGithubSettings();
          const grant = await oauthApp(settings).exchangeCode({ code, redirectUri: pending.redirectUri, codeVerifier: pending.verifier });
          const user = await new GitHubClient({ token: grant.token, apiUrl: settings.apiUrl, fetchImpl }).getUser();
          const { token, ...session } = grant;
          await store.saveGithubSettings({
            token,
            oauth: { ...session, login: user.login, connectedAt: new Date() },
            // A fresh setup points at the user's own account until a repository is chosen.
            ...(!settings.owner && { owner: user.login }),
          });
          return { ok: true, login: user.login, returnTo };
        } catch (err) {
          return { ok: false, error: err.message, returnTo };
        }
      },

      /** Forgets the token; a sign-in is also revoked on GitHub (best effort). */
      async disconnect() {
        const settings = await store.getGithubSettings();
        let revoked = false;
        if (settings.oauth && settings.oauthClientSecret) {
          try {
            await oauthApp(settings).revoke(settings.token);
            revoked = true;
          } catch {
            /* the token is forgotten locally either way */
          }
        }
        await store.clearGithubToken();
        return { ...publicSettings(await store.getGithubSettings()), ...(settings.oauth && { revoked }) };
      },

      /** Repositories the connected account can push to (for picking one in the settings). */
      async repos() {
        const { client } = await connection({ needRepo: false });
        return client.listRepos();
      },

      async test() {
        const { settings, client } = await connection();
        const repo = await client.getRepo(settings.owner, settings.repo);
        return {
          fullName: repo.full_name,
          private: repo.private,
          defaultBranch: repo.default_branch,
          canPush: !!repo.permissions?.push,
          url: repo.html_url,
        };
      },

      async branches() {
        const { settings, client } = await connection();
        return client.listBranches(settings.owner, settings.repo);
      },

      async commit({ protocolIds, message, branch: branchOverride, lang } = {}) {
        if (!Array.isArray(protocolIds) || !protocolIds.length) throw new HttpError(400, 'Select at least one protocol to commit');
        if (!message?.trim()) throw new HttpError(400, 'Commit message is required');

        const { settings, client } = await connection();
        const branch = branchOverride?.trim() || settings.branch || 'main';
        const protocols = await Promise.all(protocolIds.map((id) => store.getProtocol(id)));

        const blocked = [];
        const files = [];
        const dirs = new Map();
        const dirById = new Map();
        for (const p of protocols) {
          const errors = validateProtocol(p).filter((i) => i.level === 'error');
          if (errors.length) blocked.push({ id: p._id, name: p.name, issues: errors });
          const dir = protocolDir(p, settings);
          if (dirs.has(dir)) throw new HttpError(400, `"${p.name}" and "${dirs.get(dir)}" would both be written to ${dir}/. Rename one of them.`);
          dirs.set(dir, p.name);
          dirById.set(p._id, dir);
          for (const f of generateFiles(p)) files.push({ path: `${dir}/${f.name}`, content: f.content });
        }
        if (blocked.length) throw new HttpError(422, 'Fix validation errors before committing', { blocked });

        const readme = await repoReadme({
          client,
          settings,
          branch,
          lang: await readmeLanguage(lang),
          message: message.trim(),
          items: protocols.map((p) => ({ dir: dirById.get(p._id), design: toDesignFile(p) })),
        });
        // README first: in an empty repository the first file becomes the initial commit.
        if (readme.file) files.unshift(readme.file);

        const author = settings.authorName && settings.authorEmail ? { name: settings.authorName, email: settings.authorEmail } : undefined;
        const { file, ...readmeInfo } = readme;
        const result = { ...(await client.commitFiles({ owner: settings.owner, repo: settings.repo, branch, files, message: message.trim(), author })), readme: readmeInfo };

        const committedAt = new Date();
        await Promise.all(
          protocols.map((p) =>
            store.setGithubMeta(p._id, {
              path: dirById.get(p._id),
              branch,
              lastCommitSha: result.sha,
              lastCommitUrl: result.url,
              lastCommitAt: committedAt,
              committedRevision: p.revision,
            }),
          ),
        );
        return result;
      },

      /**
       * Commits a version's files and tags the commit. moveBranch=false builds the commit on
       * top of the branch without moving it, so tagging an old version never rewinds the branch.
       */
      async pushVersion(protocolId, version, { branch: branchOverride, moveBranch = false, lang } = {}) {
        const v = await store.getVersion(protocolId, version);
        if (v.git?.tag) throw new HttpError(409, `Version ${version} is already tagged as ${v.git.tag}`);
        const { settings, client } = await connection();
        const protocol = await store.getProtocol(protocolId);
        const branch = branchOverride?.trim() || settings.branch || 'main';
        const dir = protocolDir(protocol, settings);
        const files = generateFiles(snapshotProtocol(v)).map((f) => ({ path: `${dir}/${f.name}`, content: f.content }));
        const author = settings.authorName && settings.authorEmail ? { name: settings.authorName, email: settings.authorEmail } : undefined;
        const tagName = formatTag(settings.tagFormat, dir.split('/').pop(), version);

        // A release that moves the branch also updates the repository README; tagging an old version
        // builds a side commit and keeps the README the branch has.
        let readme = null;
        if (moveBranch) {
          readme = await repoReadme({ client, settings, branch, lang: await readmeLanguage(lang), message: releaseMessage(v), items: [{ dir, design: toDesignFile(snapshotProtocol(v)), tag: tagName }] });
          if (readme.file) files.unshift(readme.file);
        }

        const commit = await client.commitFiles({ owner: settings.owner, repo: settings.repo, branch, files, message: releaseMessage(v), author, updateRef: moveBranch });
        await client.createTag({ owner: settings.owner, repo: settings.repo, tag: tagName, message: releaseMessage(v), sha: commit.sha, tagger: author });

        const git = {
          tag: tagName,
          commitSha: commit.sha,
          commitUrl: commit.url,
          tagUrl: commit.url ? commit.url.replace(/\/commit\/[0-9a-f]+$/i, `/tree/${encodeURIComponent(tagName)}`) : null,
          branch,
          onBranch: moveBranch,
          pushedAt: new Date(),
        };
        await store.setVersionGit(protocolId, version, git);
        if (moveBranch) {
          await store.setGithubMeta(protocolId, {
            path: dir,
            branch,
            lastCommitSha: commit.sha,
            lastCommitUrl: commit.url,
            lastCommitAt: git.pushedAt,
            committedRevision: v.sourceRevision,
          });
        }
        if (readme) {
          const { file, ...readmeInfo } = readme;
          return { ...git, readme: readmeInfo };
        }
        return git;
      },

      async remote(branchOverride) {
        const { settings, client } = await connection();
        const branch = branchOverride || settings.branch || 'main';
        const paths = await client.listDesignFiles({ owner: settings.owner, repo: settings.repo, branch, basePath: settings.basePath });
        return { branch, paths };
      },

      async pull({ paths, branch: branchOverride } = {}) {
        if (!Array.isArray(paths) || !paths.length) throw new HttpError(400, 'Select at least one design to pull');
        const { settings, client } = await connection();
        const branch = branchOverride || settings.branch || 'main';

        const results = [];
        for (const path of paths) {
          try {
            const design = JSON.parse(await client.getFileText({ owner: settings.owner, repo: settings.repo, branch, path }));
            const data = parseDesign(design);
            const existing = typeof design.id === 'string' && (await store.exists(design.id));
            const doc = existing
              ? await store.replaceProtocol(design.id, data)
              : await store.createProtocol(data, typeof design.id === 'string' ? design.id : undefined);
            // The local copy now matches the branch, so it counts as committed at this revision.
            await store.setGithubMeta(doc._id, { path: path.replace(/\/?design\.json$/, ''), branch, pulledAt: new Date(), committedRevision: doc.revision });
            results.push({ path, id: doc._id, name: doc.name, status: existing ? 'updated' : 'created' });
          } catch (err) {
            results.push({ path, status: 'failed', error: err.message });
          }
        }
        return results;
      },
    },
  };
  return service;
}
