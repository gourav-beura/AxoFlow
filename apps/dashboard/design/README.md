# Dashboard design material

Reference for building the dashboard. It is not the app.

- `prototype/`: a clickable prototype with made-up data. Open `index.html` in a browser. It is the reference for how the app looks and moves ([ADR-0045](../../../docs/adr/0045-dashboard-follows-the-prototype.md)). Where it differs from [ARCHITECTURE.md](../../../ARCHITECTURE.md) or an [ADR](../../../docs/adr/), those win. It stays as design reference; it is not packed for the site. The Tailscale `prod` site at `/jobs/` deploys the sample-data React dashboard ([deploy](../../../docs/deploy.md), [ADR-0039](../../../docs/adr/0039-both-sites-react-dashboard.md)), and `/job-dev/` redirects to the dev app, which reads the API ([ADR-0050](../../../docs/adr/0050-job-dev-redirects-to-the-dev-app.md)).
- `brand/`: logos, icons, favicons, hero images and the axolotl animations (`motion/`).

The dashboard talks to the backend as [ADR-0026](../../../docs/adr/0026-dashboard-api.md) describes.
