# Dashboard design material

Reference for building the dashboard. It is not the app.

- `prototype/`: a clickable prototype with made-up data. Open `index.html` in a browser. It is the reference for how the app looks and moves ([ADR-0045](../../../docs/adr/0045-dashboard-follows-the-prototype.md)). Where it differs from [ARCHITECTURE.md](../../../ARCHITECTURE.md) or an [ADR](../../../docs/adr/), those win. It stays as design reference; it is not packed for either site. The Tailscale `dev` site at `/job-dev/` and the `prod` site at `/jobs/` both deploy the sample-data React dashboard ([deploy](../../../docs/deploy.md), [ADR-0039](../../../docs/adr/0039-both-sites-react-dashboard.md)).
- `brand/`: logos, icons, favicons, hero images and the axolotl animations (`motion/`).

The dashboard talks to the backend as [ADR-0026](../../../docs/adr/0026-dashboard-api.md) describes.
