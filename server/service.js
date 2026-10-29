// Application operations shared by the HTTP API and the MCP server.
import { GitHubClient } from './github.js';
import { generateFiles } from './generators/index.js';
import { DESIGN_FORMAT, HttpError, emptySpec, sanitizeProtocolInput, slugify, templateSpec } from './model.js';
import { validateProtocol } from './validator.js';
import { assertSemver, bumpVersion, compareSemver, diffFiles, diffProtocols, formatTag, sortVersionsDesc, summarize } from './versioning.js';

const EDITABLE_SETTINGS = ['owner', 'repo', 'branch', 'basePath', 'authorName', 'authorEmail', 'apiUrl', 'tagFormat'];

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

export function publicSettings(s) {
  const { token, ...rest } = s;
  return { ...rest, hasToken: !!token, tokenPreview: token ? `${token.slice(0, 4)}…${token.slice(-4)}` : '' };
}

export function createService(store, { fetchImpl } = {}) {
  async function connection() {
    const settings = await store.getGithubSettings();
    if (!settings.token) throw new HttpError(400, 'GitHub token is not configured. Open GitHub settings first.');
    if (!settings.owner || !settings.repo) throw new HttpError(400, 'GitHub repository is not configured. Open GitHub settings first.');
    return { settings, client: new GitHubClient({ token: settings.token, apiUrl: settings.apiUrl, fetchImpl }) };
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
    async releaseVersion(protocolId, { version, notes = '', revision, push = false, branch } = {}) {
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
        const git = await service.github.pushVersion(protocolId, version, { branch, moveBranch: true });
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
        // An empty token means "keep the stored token".
        if (typeof body.token === 'string' && body.token.trim()) values.token = body.token.trim();
        await store.saveGithubSettings(values);
        if (body.clearToken) await store.clearGithubToken();
        return publicSettings(await store.getGithubSettings());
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

      async commit({ protocolIds, message, branch: branchOverride } = {}) {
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

        const author = settings.authorName && settings.authorEmail ? { name: settings.authorName, email: settings.authorEmail } : undefined;
        const result = await client.commitFiles({ owner: settings.owner, repo: settings.repo, branch, files, message: message.trim(), author });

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
      async pushVersion(protocolId, version, { branch: branchOverride, moveBranch = false } = {}) {
        const v = await store.getVersion(protocolId, version);
        if (v.git?.tag) throw new HttpError(409, `Version ${version} is already tagged as ${v.git.tag}`);
        const { settings, client } = await connection();
        const protocol = await store.getProtocol(protocolId);
        const branch = branchOverride?.trim() || settings.branch || 'main';
        const dir = protocolDir(protocol, settings);
        const files = generateFiles(snapshotProtocol(v)).map((f) => ({ path: `${dir}/${f.name}`, content: f.content }));
        const author = settings.authorName && settings.authorEmail ? { name: settings.authorName, email: settings.authorEmail } : undefined;

        const commit = await client.commitFiles({ owner: settings.owner, repo: settings.repo, branch, files, message: releaseMessage(v), author, updateRef: moveBranch });
        const tagName = formatTag(settings.tagFormat, dir.split('/').pop(), version);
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
