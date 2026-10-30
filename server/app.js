import { localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GitHubError } from './github.js';
import { createMcpServer } from './mcp/server.js';
import { HttpError } from './model.js';
import { githubRouter } from './routes/github.js';
import { exportRouter, protocolsRouter } from './routes/protocols.js';
import { createService } from './service.js';

const distDir = fileURLToPath(new URL('../dist', import.meta.url));

export function createApp({ store, fetchImpl, readmeWriter, serveClient = true }) {
  const service = createService(store, { fetchImpl, ...(readmeWriter !== undefined && { readmeWriter }) });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '5mb' }));

  app.use('/api/protocols', protocolsRouter(service));
  app.use('/api/export', exportRouter(service));
  app.use('/api/github', githubRouter(service));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // MCP over Streamable HTTP, stateless: a fresh server per request.
  // Host validation blocks DNS-rebinding attacks from web pages against this local endpoint.
  app.post('/mcp', localhostHostValidation(), async (req, res) => {
    const server = createMcpServer(service);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }));

  if (serveClient && existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((req, res, next) => (req.method === 'GET' ? res.sendFile('index.html', { root: distDir }) : next()));
  }

  app.use((err, req, res, next) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...err.details });
    if (err instanceof GitHubError) {
      const status = [401, 403, 404, 409, 422].includes(err.status) ? err.status : 502;
      return res.status(status).json({ error: err.message, source: 'github' });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON body' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
