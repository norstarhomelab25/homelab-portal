// "Check for updates" and "Update now" in the admin console.
//
// The published image knows which commit it was built from (PORTAL_REVISION) and where (PORTAL_REPOSITORY).
// A newer version exists when the repository's image workflow has since succeeded for a later commit on main.
// Updating is done by a separate updater container (Watchtower, see docs/updating.md): the portal only asks it,
// with a shared token, to pull the new image and recreate the portal's container. The portal itself never
// gets access to Docker.
const WORKFLOW = 'docker.yml';
const CACHE_MS = 30 * 60e3;

export function createUpdates(config, { settings, log = console, fetchImpl = globalThis.fetch } = {}) {
  let cached = null;      // the last check's result
  let running = null;     // a check in progress, shared by everyone who asks meanwhile
  // A check is only good for the build it was made from (after an update the old answer is wrong).
  const keep = (result) => (cached = { ...result, forRevision: config.revision });
  const fresh = () => (cached && cached.forRevision === config.revision ? cached : null);

  async function github(pathname) {
    const res = await fetchImpl(`${config.githubApi}${pathname}`, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'homelab-portal-update-check', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) throw Object.assign(new Error('not_found'), { status: 404 });
    if (res.status === 403 || res.status === 429) throw Object.assign(new Error('rate_limited'), { status: res.status });
    if (!res.ok) throw Object.assign(new Error(`GitHub answered ${res.status}`), { status: res.status });
    return res.json();
  }
  const firstLine = (s) => String(s || '').split('\n')[0].slice(0, 200);

  const svc = {
    current: () => ({ revision: config.revision, repository: config.repository, version: config.version ?? null }),
    updater: () => ({ configured: !!(config.updateUrl && config.updateToken) }),
    cached: () => fresh(),

    /** Is there a newer image? Results are kept for half an hour unless `force`. */
    check({ force = false } = {}) {
      const c = fresh();
      if (c && c.status !== 'error' && Date.now() - c.checkedAt < CACHE_MS && !force) return Promise.resolve(c);
      running ??= svc.checkNow().finally(() => { running = null; });
      return running;
    },
    async checkNow() {
      if (!config.repository) {
        return keep({ checkedAt: Date.now(), status: 'unknown', reason: 'no_source', message: 'This copy wasn’t built by the project’s GitHub workflow, so it can’t tell which version it is. Update it the way you installed it.' });
      }
      try {
        const runs = await github(`/repos/${config.repository}/actions/workflows/${WORKFLOW}/runs?branch=main&status=success&per_page=1`);
        const run = runs.workflow_runs?.[0];
        if (!run) return keep({ checkedAt: Date.now(), status: 'unknown', reason: 'no_builds', message: 'The repository hasn’t published an image yet.' });
        const latest = { revision: run.head_sha, message: firstLine(run.head_commit?.message), date: run.head_commit?.timestamp || run.updated_at };
        if (!config.revision) {
          return keep({ checkedAt: Date.now(), status: 'unknown', reason: 'no_revision', latest, message: 'This copy doesn’t know which commit it was built from (images built before the Update button existed don’t), so it can’t compare. Updating gets the latest version.' });
        }
        if (latest.revision.startsWith(config.revision) || config.revision.startsWith(latest.revision)) {
          return keep({ checkedAt: Date.now(), status: 'current', latest });
        }
        // What's changed since this build, newest first.
        let changes = [], behindBy = null;
        try {
          const cmp = await github(`/repos/${config.repository}/compare/${config.revision}...${latest.revision}`);
          if (cmp.status === 'behind' || cmp.status === 'identical') return keep({ checkedAt: Date.now(), status: 'current', latest });
          behindBy = cmp.ahead_by ?? null;
          changes = (cmp.commits || []).slice(-20).reverse().map((c) => ({ revision: c.sha, message: firstLine(c.commit?.message), date: c.commit?.author?.date || c.commit?.committer?.date }));
        } catch (err) { log.warn?.(`Update check: couldn’t list the changes: ${err.message}`); }
        return keep({ checkedAt: Date.now(), status: 'available', latest, behindBy, changes });
      } catch (err) {
        const message = err.status === 404 ? `GitHub has no public repository called ${config.repository}, so updates can’t be checked. (A private repository can’t be checked without a token.)`
          : err.status === 403 || err.status === 429 ? 'GitHub is limiting how often this server can ask. Try again in an hour.'
          : 'Couldn’t reach GitHub to check. Is the server online?';
        log.warn?.(`Update check failed: ${err.message}`);
        return keep({ checkedAt: Date.now(), status: 'error', message });
      }
    },

    /** Asks the updater to pull the new image and recreate the portal. It answers at once and works in the background. */
    async start() {
      if (!svc.updater().configured) return { error: 'not_configured', status: 400, message: 'The updater isn’t set up yet. docs/updating.md shows how.' };
      let res;
      try {
        res = await fetchImpl(`${config.updateUrl}/v1/update?async=true`, {
          method: 'POST', headers: { authorization: `Bearer ${config.updateToken}` }, signal: AbortSignal.timeout(15_000),
        });
      } catch (err) {
        log.warn?.(`Update: couldn’t reach the updater at ${config.updateUrl}: ${err.message}`);
        return { error: 'updater_unreachable', status: 502, message: `Couldn’t reach the updater at ${config.updateUrl}. Check that it’s running in the same stack as the portal.` };
      }
      if (res.status === 401 || res.status === 403) return { error: 'updater_token', status: 502, message: 'The updater turned down the token. UPDATE_TOKEN has to be the same for the portal and the updater (WATCHTOWER_HTTP_API_TOKEN).' };
      if (res.status === 429) return { error: 'updater_busy', status: 409, message: 'The updater is already busy. Wait a minute and check again.' };
      if (!res.ok) return { error: 'updater_failed', status: 502, message: `The updater answered with an error (${res.status}).` };
      const started = { at: Date.now(), from: config.revision };
      settings.set('updateStarted', started);
      return { started };
    },
  };
  return svc;
}
