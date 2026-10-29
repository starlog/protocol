import { modelsToSchemas, toJsonSchema } from './schema.js';

const REF = '#/components/schemas/';

/** Turns `/rooms/{roomId}` into a stable channel key like `rooms_roomId`. */
export function channelKey(address) {
  return (
    String(address || '')
      .replace(/[{}]/g, '')
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .join('_') || 'root'
  );
}

function parseServer(url) {
  try {
    const u = new URL(url);
    return {
      host: u.host,
      protocol: u.protocol.replace(':', ''),
      ...(u.pathname && u.pathname !== '/' && { pathname: u.pathname }),
    };
  } catch {
    return { host: url, protocol: 'ws' };
  }
}

// Documents are written from the server's point of view: a message the client
// sends is something the server "receives".
const ACTION = { client: 'receive', server: 'send' };

export function toAsyncApi(protocol) {
  const spec = protocol.spec || {};
  const doc = {
    asyncapi: '3.0.0',
    info: {
      title: protocol.name,
      version: protocol.version || '1.0.0',
      ...(protocol.description && { description: protocol.description }),
    },
  };

  const servers = (spec.servers || []).filter((s) => s.url);
  if (servers.length) {
    doc.servers = {};
    servers.forEach((s, i) => {
      const key = s.description ? s.description.toLowerCase().replace(/[^a-z0-9]+/g, '-') : `server${i + 1}`;
      doc.servers[key] = { ...parseServer(s.url), ...(s.description && { description: s.description }) };
    });
  }

  doc.channels = {};
  doc.operations = {};
  const messages = {};
  const usedKeys = new Set();

  for (const ch of spec.channels || []) {
    let key = channelKey(ch.address);
    for (let n = 2; usedKeys.has(key); n++) key = `${channelKey(ch.address)}${n}`;
    usedKeys.add(key);

    const channel = { address: ch.address || '/' };
    if (ch.description) channel.description = ch.description;
    const params = [...String(ch.address || '').matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    if (params.length) {
      channel.parameters = Object.fromEntries(params.map((p) => [p, { description: `Value of {${p}}` }]));
    }
    channel.messages = {};
    const channelMessages = (ch.messages || []).filter((m) => m.name);
    for (const m of channelMessages) {
      channel.messages[m.name] = { $ref: `#/components/messages/${m.name}` };
      messages[m.name] = {
        name: m.name,
        ...(m.summary && { summary: m.summary }),
        ...(m.description && { description: m.description }),
        contentType: m.contentType || 'application/json',
        payload: toJsonSchema(m.payload, REF),
      };
    }
    doc.channels[key] = channel;

    for (const m of channelMessages) {
      const op = {
        action: ACTION[m.direction] || 'receive',
        channel: { $ref: `#/channels/${key}` },
        ...(m.summary && { summary: m.summary }),
        messages: [{ $ref: `#/channels/${key}/messages/${m.name}` }],
      };
      const reply = m.direction === 'client' && m.reply && channelMessages.find((r) => r.name === m.reply);
      if (reply) {
        op.reply = {
          channel: { $ref: `#/channels/${key}` },
          messages: [{ $ref: `#/channels/${key}/messages/${reply.name}` }],
        };
      }
      doc.operations[`${m.name}`] = op;
    }
  }

  const schemas = modelsToSchemas(spec.models, REF);
  doc.components = { messages };
  if (Object.keys(schemas).length) doc.components.schemas = schemas;
  return doc;
}
