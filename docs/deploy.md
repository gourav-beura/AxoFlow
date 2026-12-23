# Deploy

CI and the two sites are described in [ADR-0030](adr/0030-axoflow-path-urls.md). Which tree each environment publishes is in [ADR-0038](adr/0038-dev-site-react-dashboard.md).

| Event | What runs | Where |
|---|---|---|
| Pull request | `npm run check` | GitHub-hosted Ubuntu runner |
| Push to `dev` | Check, then deploy | [dev](https://cephilab.tail6bc98a.ts.net/job-dev/) |
| Push to `main` | Check, then deploy | [prod](https://cephilab.tail6bc98a.ts.net/jobs/) |

Both URLs work only on the tailnet. `/job-dev` and `/jobs` redirect to those trailing-slash addresses. The `dev` site serves the sample-data [React dashboard](../apps/dashboard/AGENTS.md) built so far (`packSite` stamps `site: "dashboard"`). The `prod` site still serves the [dashboard prototype](../apps/dashboard/design/prototype/index.html) (`site: "prototype"`). A `dev` pack runs the Vite production build with `base` `/job-dev/` so assets and client routes match the browser path after Forgejo nginx strips the prefix. Local `npm run dev --workspace @axoflow/dashboard` stays at `/`.

## One-time host setup

On cephi-server, from a checkout of this repo:

```bash
bash deploy/host-setup.sh
```

That starts the two site containers, joins them to the Forgejo Docker network, and adds `/job-dev/` and `/jobs/` to the existing nginx on `:443`. It leaves `/git/`, `/errors/` and `/analytics` alone.

## One-time GitHub and Tailscale setup

1. `dev` is the branch pull requests merge into. Keep `main` as prod.
2. In Tailscale, add `tag:ci` and a grant from `tag:ci` to `tag:axolab` on TCP 22. Create a federated identity with Auth Keys write, limited to `tag:ci`.
3. Add a deploy key for `cephi@cephilab`. Put the private key in `CEPHI_SSH_KEY`, and the server host keys in `CEPHI_KNOWN_HOSTS`.
4. Add repository secrets `TS_OAUTH_CLIENT_ID` and `TS_AUDIENCE` from the federated identity.
5. Create GitHub environments `dev` and `prod`.

The deploy job fails until those secrets exist. Pull request checks do not need them.
