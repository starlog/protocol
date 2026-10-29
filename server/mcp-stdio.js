// MCP server over stdio, for clients such as Claude Code or Claude Desktop.
// stdout carries the protocol, so diagnostics go to stderr only.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createMcpServer } from './mcp/server.js';
import { createService } from './service.js';
import { connectDb, createStore } from './store.js';

// MCP clients may launch this from any working directory, so find .env next to the project.
// Variables already set by the client win over the file.
const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const { client, db } = await connectDb();
const server = createMcpServer(createService(createStore(db)));
await server.connect(new StdioServerTransport());
console.error(`Protocol Designer MCP server ready (stdio, db: ${db.databaseName})`);

const shutdown = async () => {
  await server.close();
  await client.close();
  process.exit(0);
};
process.stdin.on('close', shutdown);
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
