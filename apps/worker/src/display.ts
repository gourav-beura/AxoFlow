// One virtual screen for one browser.

import { spawn } from "node:child_process";

export interface Display {
  /** The value of `DISPLAY`. */
  readonly name: string;
  stop(): void;
}

/** Starts an X server with no real screen on a free display number, which it reports on file descriptor 3. */
export function startDisplay(): Promise<Display> {
  return new Promise((resolve, reject) => {
    const server = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1280x900x24", "-nolisten", "tcp"], {
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      env: { PATH: "/usr/bin:/bin" },
    });
    const stop = () => {
      server.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error("the virtual screen did not start"));
    }, 10_000);
    let text = "";
    server.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.on("exit", () => {
      clearTimeout(timer);
      reject(new Error("the virtual screen stopped"));
    });
    server.stdio[3]?.on("data", (chunk) => {
      text += chunk.toString();
      if (!text.includes("\n")) return;
      clearTimeout(timer);
      resolve({ name: `:${text.trim()}`, stop });
    });
  });
}
