import { Router } from 'express';

export function protocolsRouter(service) {
  const router = Router();

  router.get('/', async (req, res) => {
    res.json(await service.listProtocols());
  });

  router.post('/', async (req, res) => {
    res.status(201).json(await service.createProtocol(req.body || {}));
  });

  router.post('/import', async (req, res) => {
    res.status(201).json(await service.importDesign(req.body));
  });

  router.get('/:id', async (req, res) => {
    res.json(await service.getProtocol(req.params.id));
  });

  router.put('/:id', async (req, res) => {
    res.json(await service.updateProtocol(req.params.id, req.body, req.body?.revision));
  });

  router.delete('/:id', async (req, res) => {
    await service.deleteProtocol(req.params.id);
    res.status(204).end();
  });

  router.post('/:id/duplicate', async (req, res) => {
    res.status(201).json(await service.duplicateProtocol(req.params.id));
  });

  // Versions: immutable snapshots, optionally committed and tagged on GitHub.
  router.get('/:id/versions', async (req, res) => {
    res.json(await service.listVersions(req.params.id));
  });

  router.get('/:id/versions/suggest', async (req, res) => {
    res.json(await service.suggestVersion(req.params.id));
  });

  router.post('/:id/versions', async (req, res) => {
    res.status(201).json(await service.releaseVersion(req.params.id, req.body || {}));
  });

  router.get('/:id/versions/:version', async (req, res) => {
    res.json(await service.getVersion(req.params.id, req.params.version));
  });

  router.delete('/:id/versions/:version', async (req, res) => {
    await service.deleteVersion(req.params.id, req.params.version);
    res.status(204).end();
  });

  router.post('/:id/versions/:version/tag', async (req, res) => {
    res.json(await service.github.pushVersion(req.params.id, req.params.version, { branch: req.body?.branch, lang: req.body?.lang }));
  });

  // ?from=<version>&to=<version|current>
  router.get('/:id/diff', async (req, res) => {
    res.json(await service.diff(req.params.id, req.query.from, req.query.to || 'current'));
  });

  return router;
}

/** Generates files and validation issues for an unsaved draft, used by the live preview. */
export function exportRouter(service) {
  const router = Router();
  router.post('/', (req, res) => {
    res.json(service.exportDraft(req.body || {}));
  });
  return router;
}
