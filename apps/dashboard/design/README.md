# Dashboard design material

Reference for building the dashboard. It is not the app.

- `prototype/`: a clickable prototype with made-up data. Open `index.html` in a browser. It shows the intended screens and behaviour. Where it differs from [ARCHITECTURE.md](../../../ARCHITECTURE.md) or an [ADR](../../../docs/adr/), those win. The Tailscale prod site still deploys this prototype. The `dev` site deploys the sample-data React dashboard ([deploy](../../../docs/deploy.md), [ADR-0038](../../../docs/adr/0038-dev-site-react-dashboard.md)).
- `brand/`: logos, icons, favicons, hero images and the axolotl animations (`motion/`).

The dashboard talks to the backend as [ADR-0026](../../../docs/adr/0026-dashboard-api.md) describes.
