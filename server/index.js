import { createApp } from './app.js';
import { connectDb, createStore } from './store.js';

const port = Number(process.env.PORT || 4000);
// The GitHub token is stored server-side, so only listen on loopback unless told otherwise.
const host = process.env.HOST || '127.0.0.1';

const { client, db } = await connectDb();
const app = createApp({ store: createStore(db) });
const server = app.listen(port, host, () => {
  console.log(`Protocol Designer listening on http://${host}:${port} (MCP: /mcp, db: ${db.databaseName})`);
});

const shutdown = () => server.close(() => client.close().then(() => process.exit(0)));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
