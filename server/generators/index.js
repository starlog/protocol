import { stringify } from 'yaml';
import { DESIGN_FORMAT } from '../model.js';
import { toAsyncApi } from './asyncapi.js';
import { toMarkdown } from './markdown.js';
import { toOpenApi } from './openapi.js';
import { toOpenRpc } from './openrpc.js';

// aliasDuplicateObjects: shared objects must be written out, not as YAML anchors.
const toYaml = (doc) => stringify(doc, { lineWidth: 0, aliasDuplicateObjects: false });
const toJson = (doc) => `${JSON.stringify(doc, null, 2)}\n`;

export function toDesignFile(protocol) {
  return {
    format: DESIGN_FORMAT,
    id: protocol._id,
    name: protocol.name,
    type: protocol.type,
    version: protocol.version,
    description: protocol.description || '',
    spec: protocol.spec,
  };
}

/** All files committed for one protocol, relative to its directory. */
export function generateFiles(protocol) {
  const files = [];
  if (protocol.type === 'rest') files.push({ name: 'openapi.yaml', language: 'yaml', content: toYaml(toOpenApi(protocol)) });
  if (protocol.type === 'jsonrpc') files.push({ name: 'openrpc.json', language: 'json', content: toJson(toOpenRpc(protocol)) });
  if (protocol.type === 'websocket') files.push({ name: 'asyncapi.yaml', language: 'yaml', content: toYaml(toAsyncApi(protocol)) });
  files.push({ name: 'README.md', language: 'markdown', content: toMarkdown(protocol) });
  files.push({ name: 'design.json', language: 'json', content: toJson(toDesignFile(protocol)) });
  return files;
}
