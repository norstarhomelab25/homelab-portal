# Updating the portal

There are two ways to update:

- **The Update now button** in the admin console (owner only). One click, once a small updater container is set up next to the portal. The steps are below.
- **By hand in Portainer**, the way it's always worked: open the stack, choose **Update the stack**, turn on **Re-pull image**, and click **Update**. Or `docker compose pull portal && docker compose up -d` on the command line.

Either way, people stay signed in, and the database and settings in `data/` are kept. The database upgrades itself on start.

## Using Update now

Open the admin console → **Pending actions**, and scroll to **Updates**:

1. **Check for updates** asks GitHub whether a newer version has been built. If there is one, it lists what's changed. (The console also checks by itself when you open the tab, at most every half hour, and adds "An update is available" to the list at the top.)
2. **Update now…** installs it. The portal restarts, which takes a minute or two, and the page reloads by itself when the new version is running.

The **Update now** button stays greyed out until the setup below is done.

## One-time setup in Portainer

You'll add one small container, the **updater**, to the portal's stack. When you click **Update now**, the portal asks it to download the new version and restart the portal with it.

1. **Update by hand once** (see the top of this page), so you're running a version that has the Update button. You need to be using the published image, `ghcr.io/<owner>/<repo>:latest`, not one built on your server.
2. **Get a token.** In the admin console → Pending actions → Updates, there's a random token with a **Copy** button. Copy it somewhere for a minute. (Any long random string works: `openssl rand -hex 32` makes one too.)
3. **Edit the stack.** In Portainer, open **Stacks**, then your portal's stack, then **Editor**.
   - Under the portal's service, add the `environment` and `labels` lines shown below. If the service already has an `environment:` section, add the two lines to it instead of starting a second one.
   - At the end, add the `updater` service, lined up with the portal's service.
4. **Add the token.** Further down the same page, under **Environment variables**, click **Add an environment variable**. Name: `UPDATE_TOKEN`. Value: the token from step 2.
5. Click **Update the stack**.

```yaml
services:
  portal:
    # … keep everything that's already here, and add:
    environment:
      UPDATE_URL: http://updater:8080
      UPDATE_TOKEN: ${UPDATE_TOKEN}
    labels:
      com.centurylinklabs.watchtower.enable: "true"

  updater:
    image: nickfedor/watchtower
    restart: unless-stopped
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
    environment:
      WATCHTOWER_HTTP_API_ENDPOINTS: update
      WATCHTOWER_HTTP_API_TOKEN: ${UPDATE_TOKEN}
      WATCHTOWER_LABEL_ENABLE: "true"
      WATCHTOWER_CLEANUP: "true"
```

Back in the admin console, reload the page. **Update now** is no longer greyed out.

The updater must be in the **same stack** as the portal and named `updater`, because the portal reaches it at `http://updater:8080`.

## With docker compose on the command line

The bundled `docker-compose.yml` already has the updater, switched off until you ask for it:

1. In `docker-compose.yml`, use the published image for the portal: `image: ghcr.io/<owner>/<repo>:latest` (and remove `build: .`).
2. In `.env`, set `UPDATE_TOKEN` to a long random string (`openssl rand -hex 32`). `UPDATE_URL` is already `http://updater:8080`.
3. Start it with the `updater` profile:

```bash
docker compose --profile updater up -d
```

## How it works, and why it's safe

- The updater is [Watchtower](https://watchtower.nickfedor.com/), the maintained version of a tool that's been the usual way to update Docker containers for years. (The original project stopped in December 2025; this one carries on from it.)
- **It only does something when the portal asks.** With its HTTP API turned on, it never updates anything on a schedule.
- **It only touches the portal.** `WATCHTOWER_LABEL_ENABLE` limits it to containers with the `com.centurylinklabs.watchtower.enable` label, and only the portal has that label. Your other containers aren't affected.
- **Nobody else can ask it.** It has no published port, so only containers in the same stack can reach it, and every request needs the token.
- **The portal never gets access to Docker.** The updater needs the Docker socket to replace a container, which is a lot of power. That's why it's kept separate from the portal, which is the part that faces the internet. All the portal can do is say "update now".
- **What gets installed** is the newest image of the tag your stack uses (normally `latest`): the one GitHub's workflow built and published after the tests passed on the main branch.
- **Check for updates** asks GitHub's public API which commit was built last, and compares it with the one the portal was built from. That's all it sends. It only works when the repository is public.

## When it doesn't work

**"Couldn't reach the updater".** The updater isn't running, isn't in the same stack as the portal, or isn't called `updater`. In Portainer, check **Containers** for it.

**"The updater turned down the token".** The portal and the updater have different tokens. Both should get theirs from the same `UPDATE_TOKEN` variable, as in the example above.

**It says it's updating, then "Still the same version" after 10 minutes.** Either there wasn't a newer image to download yet (a new version takes a few minutes to build after a change is pushed, sometimes 15), or the updater couldn't download it. Open **Containers → updater → Logs** in Portainer to see which. If your GitHub package is private, the updater needs a login: see Watchtower's documentation on private registries (`REPO_USER` and `REPO_PASS`).

**"This copy wasn't built by the project's GitHub workflow…".** You're running an image built on your own server. Switch to the published image, or keep updating the way you built it.

**"…doesn't know which commit it was built from…".** You're running an image from before the Update button existed. **Update now** still works and gets the newest version. After that, checking works too.

**Going back to an older version.** Every build is also published with a tag for its commit, like `sha-1a2b3c4` (the "build" shown under Updates). Put that tag on the portal's `image:` line in place of `latest`, and update the stack. Change it back to `latest` to get updates again.
