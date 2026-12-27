// Starts the worker. The only place that reads the environment: the token, where to listen, and the server's tailnet
// address, which the network check tries to reach. No variable widens the host list or turns a wall off.

import { TIMINGS } from "./fill.ts";
import { REAL_HOSTS } from "./hosts.ts";
import { createWorker } from "./server.ts";
import { browserWall, networkWall } from "./walls.ts";

const { env } = process;

const worker = createWorker({
  token: env["AXOFLOW_WORKER_TOKEN"] ?? "",
  setup: { hosts: REAL_HOSTS, screen: "virtual", timings: TIMINGS },
  check: async () => {
    const health = await browserWall(REAL_HOSTS, "virtual");
    if (health.problem !== null) return health;
    const walled = await networkWall(env["AXOFLOW_WORKER_TAILNET_ADDRESS"]);
    return walled ? health : { ...health, problem: "walls" };
  },
});

const host = env["AXOFLOW_WORKER_HOST"] ?? "127.0.0.1";
const port = Number(env["AXOFLOW_WORKER_PORT"] ?? "8161");
worker.server.listen(port, host, () => {
  console.log(`worker listening on ${host}:${String(port)}`);
});
void worker.check();

const stop = () => {
  void worker.close().then(() => process.exit(0));
};
// Handled every time they come: a worker that dies leaves its browsers to close themselves.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
