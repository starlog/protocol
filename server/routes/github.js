import { Router } from 'express';

export function githubRouter(service) {
  const router = Router();
  const gh = service.github;

  router.get('/settings', async (req, res) => res.json(await gh.getSettings()));
  router.put('/settings', async (req, res) => res.json(await gh.saveSettings(req.body)));
  router.post('/test', async (req, res) => res.json(await gh.test()));
  router.get('/branches', async (req, res) => res.json(await gh.branches()));
  router.post('/commit', async (req, res) => res.json(await gh.commit(req.body)));
  router.get('/remote', async (req, res) => res.json(await gh.remote(req.query.branch)));
  router.post('/pull', async (req, res) => res.json(await gh.pull(req.body)));

  return router;
}
