import { MongoClient } from 'mongodb';
import { HttpError, newId, normalizeSpec } from './model.js';

export async function connectDb({
  uri = process.env.MONGODB_URI || 'mongodb://localhost:27017',
  dbName = process.env.MONGODB_DB || 'protocol_designer',
} = {}) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(dbName);
  await db.collection('protocols').createIndex({ name: 1 });
  await db.collection('versions').createIndex({ protocolId: 1, version: 1 }, { unique: true });
  return { client, db };
}

function itemCount(p) {
  const s = p.spec || {};
  if (p.type === 'rest') return s.endpoints?.length || 0;
  if (p.type === 'jsonrpc') return s.methods?.length || 0;
  return s.channels?.length || 0;
}

export function createStore(db) {
  const protocols = db.collection('protocols');
  const versions = db.collection('versions');
  const settings = db.collection('settings');

  async function mustUpdate(filter, update, id) {
    const doc = await protocols.findOneAndUpdate(filter, update, { returnDocument: 'after' });
    if (doc) return doc;
    const exists = await protocols.countDocuments({ _id: id }, { limit: 1 });
    if (exists) throw new HttpError(409, 'This protocol was changed by someone else. Reload it before saving.');
    throw new HttpError(404, 'Protocol not found');
  }

  return {
    async listProtocols() {
      const docs = await protocols.find().sort({ name: 1 }).toArray();
      return docs.map((p) => ({
        _id: p._id,
        name: p.name,
        type: p.type,
        version: p.version,
        description: p.description,
        revision: p.revision,
        updatedAt: p.updatedAt,
        itemCount: itemCount(p),
        github: p.github || null,
      }));
    },

    async getProtocol(id) {
      const doc = await protocols.findOne({ _id: id });
      if (!doc) throw new HttpError(404, 'Protocol not found');
      return doc;
    },

    async createProtocol(data, id = newId()) {
      const now = new Date();
      const doc = { _id: id, ...data, revision: 1, createdAt: now, updatedAt: now, github: null };
      await protocols.insertOne(doc);
      return doc;
    },

    async exists(id) {
      return (await protocols.countDocuments({ _id: id }, { limit: 1 })) > 0;
    },

    /** Optimistic concurrency: the update only applies when `revision` matches. */
    updateProtocol(id, data, revision) {
      return mustUpdate(
        { _id: id, revision: Number(revision) },
        { $set: { ...data, spec: normalizeSpec(data.type, data.spec), updatedAt: new Date() }, $inc: { revision: 1 } },
        id,
      );
    },

    /** Overwrites a protocol regardless of revision (used when pulling from GitHub). */
    replaceProtocol(id, data) {
      return mustUpdate({ _id: id }, { $set: { ...data, updatedAt: new Date() }, $inc: { revision: 1 } }, id);
    },

    async deleteProtocol(id) {
      const res = await protocols.deleteOne({ _id: id });
      if (!res.deletedCount) throw new HttpError(404, 'Protocol not found');
      await versions.deleteMany({ protocolId: id });
    },

    /** Released versions of a protocol, without their (large) specs. */
    listVersions(protocolId) {
      return versions.find({ protocolId }, { projection: { spec: 0 } }).toArray();
    },

    async getVersion(protocolId, version) {
      const doc = await versions.findOne({ protocolId, version });
      if (!doc) throw new HttpError(404, `Version ${version} not found`);
      return doc;
    },

    async createVersion(doc) {
      const full = { _id: newId(), ...doc, createdAt: new Date(), git: null };
      try {
        await versions.insertOne(full);
      } catch (err) {
        if (err.code === 11000) throw new HttpError(409, `Version ${doc.version} already exists`);
        throw err;
      }
      return full;
    },

    setVersionGit(protocolId, version, git) {
      return versions.updateOne({ protocolId, version }, { $set: { git } });
    },

    async deleteVersion(protocolId, version) {
      const res = await versions.deleteOne({ protocolId, version });
      if (!res.deletedCount) throw new HttpError(404, `Version ${version} not found`);
    },

    setGithubMeta(id, github) {
      return protocols.updateOne({ _id: id }, { $set: { github } });
    },

    async getGithubSettings() {
      const doc = (await settings.findOne({ _id: 'github' })) || {};
      return {
        owner: doc.owner || '',
        repo: doc.repo || '',
        branch: doc.branch || 'main',
        basePath: doc.basePath ?? 'protocols',
        authorName: doc.authorName || '',
        authorEmail: doc.authorEmail || '',
        apiUrl: doc.apiUrl || 'https://api.github.com',
        tagFormat: doc.tagFormat || '{name}/v{version}',
        // Language of the generated repository README: the web UI's language at the last commit.
        language: doc.language || '',
        token: doc.token || process.env.GITHUB_TOKEN || '',
        tokenSource: doc.token ? (doc.oauth ? 'oauth' : 'settings') : process.env.GITHUB_TOKEN ? 'env' : null,
        // Sign-in session when the token came from "Sign in with GitHub": login, scopes, expiry, refresh token.
        oauth: doc.token && doc.oauth ? doc.oauth : null,
        oauthClientId: doc.oauthClientId || process.env.GITHUB_OAUTH_CLIENT_ID || '',
        oauthClientSecret: doc.oauthClientSecret || process.env.GITHUB_OAUTH_CLIENT_SECRET || '',
        oauthClientSource: doc.oauthClientSecret ? 'settings' : process.env.GITHUB_OAUTH_CLIENT_SECRET ? 'env' : null,
      };
    },

    async saveGithubSettings(values, unset = []) {
      const update = { $set: values };
      if (unset.length) update.$unset = Object.fromEntries(unset.filter((k) => !(k in values)).map((k) => [k, '']));
      await settings.updateOne({ _id: 'github' }, update, { upsert: true });
    },

    async clearGithubToken() {
      await settings.updateOne({ _id: 'github' }, { $unset: { token: '', oauth: '' } });
    },
  };
}
