# Dashboard

Thin client for watching and steering the pipeline. The main page is a Kanban board.

- No job logic here: read state and send commands through the backend API.
- Never talk to employer sites from here.
- Brief approval happens only here.
- The API it calls is described in [packages/api/openapi.json](../../packages/api/openapi.json). Change that description and its samples first, then this app.
- A card is one job. Its column comes from its stage, and its activity line is written by the station holding the job.
- Opening a card shows the live form, the brief, the answer sheet for a guided job, the replies and the history.
- Taking over the live form needs the browser lease, so the worker pauses its own steps meanwhile.
- It shows personal data and can trigger applications, so never expose it publicly.

Design material (prototype and brand assets) is in [design/](design/README.md).
