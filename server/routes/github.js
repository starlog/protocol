import { Router } from 'express';

/** Callback URL of "Sign in with GitHub"; it must match the one registered in the OAuth app. */
function redirectUri(req) {
  const origin = process.env.PUBLIC_URL?.replace(/\/+$/, '') || `${req.protocol}://${req.get('host')}`;
  return `${origin}/api/github/oauth/callback`;
}

/** Back to the web UI with the outcome in the query (read once by the client) and the old selection. */
function backToApp(res, result, returnTo = '') {
  const query = new URLSearchParams(result.ok ? { github: 'connected', login: result.login } : { github: 'error', message: result.error });
  res.redirect(`/?${query}${/^#[\w%.-]*$/.test(returnTo) ? returnTo : ''}`);
}

export function githubRouter(service) {
  const router = Router();
  const gh = service.github;

  router.get('/settings', async (req, res) => res.json(await gh.getSettings()));
  router.put('/settings', async (req, res) => res.json(await gh.saveSettings(req.body)));
  router.post('/test', async (req, res) => res.json(await gh.test()));
  router.get('/repos', async (req, res) => res.json(await gh.repos()));
  router.get('/branches', async (req, res) => res.json(await gh.branches()));
  router.post('/commit', async (req, res) => res.json(await gh.commit(req.body)));
  router.get('/remote', async (req, res) => res.json(await gh.remote(req.query.branch)));
  router.post('/pull', async (req, res) => res.json(await gh.pull(req.body)));

  // OAuth 2.0 sign-in: the browser navigates here, goes to GitHub and comes back to the callback.
  router.get('/oauth/start', async (req, res) => {
    const returnTo = typeof req.query.return === 'string' ? req.query.return : '';
    try {
      const { url } = await gh.oauthStart({ redirectUri: redirectUri(req), returnTo });
      res.redirect(url);
    } catch (err) {
      backToApp(res, { ok: false, error: err.message }, returnTo);
    }
  });
  router.get('/oauth/callback', async (req, res) => {
    const result = await gh.oauthCallback(req.query);
    backToApp(res, result, result.returnTo);
  });
  router.post('/oauth/disconnect', async (req, res) => res.json(await gh.disconnect()));

  return router;
}
