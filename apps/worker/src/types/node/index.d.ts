// The few Node APIs the worker uses, typed by hand: the repo has no @types/node, and a new package needs the owner's
// approval (docs/engineering-rules.md). Add a member here when the worker starts to use it.

interface Buffer extends Uint8Array {
  toString(encoding?: string): string;
  includes(value: Uint8Array | number, start?: number): boolean;
}
declare const Buffer: {
  from(data: string, encoding?: string): Buffer;
  concat(parts: readonly Uint8Array[]): Buffer;
  byteLength(text: string): number;
};

declare const process: {
  env: Record<string, string | undefined>;
  on(signal: "SIGINT" | "SIGTERM" | "SIGHUP", listener: () => void): void;
  /** A negative number is a process group. */
  kill(pid: number, signal: "SIGSTOP" | "SIGKILL"): boolean;
  exit(code: number): never;
};

declare module "node:http" {
  interface IncomingMessage extends AsyncIterable<Buffer> {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
  }
  interface ServerResponse {
    writeHead(status: number, headers?: Record<string, string>): this;
    end(body?: string | Uint8Array): this;
    readonly headersSent: boolean;
  }
  interface Server {
    listen(port: number, host: string, listening?: () => void): this;
    address(): { port: number } | string | null;
    close(done?: () => void): this;
    closeAllConnections(): void;
  }
  export type { IncomingMessage, ServerResponse, Server };
  export function createServer(listener: (request: IncomingMessage, response: ServerResponse) => void): Server;
}

declare module "node:crypto" {
  export function randomBytes(size: number): Buffer;
  export function createHash(algorithm: "sha256"): { update(data: string): { digest(): Buffer } };
  export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

declare module "node:child_process" {
  interface Pipe {
    on(event: "data", listener: (chunk: Buffer) => void): void;
  }
  interface ChildProcess {
    stdio: (Pipe | null)[];
    exitCode: number | null;
    on(event: "error", listener: (error: Error) => void): void;
    on(event: "exit", listener: (code: number | null) => void): void;
    kill(signal?: "SIGKILL" | "SIGTERM"): boolean;
  }
  export type { ChildProcess };
  export function spawn(
    command: string,
    args: readonly string[],
    options: { stdio: ("ignore" | "pipe")[]; env: Record<string, string> },
  ): ChildProcess;
}

declare module "node:net" {
  interface Socket {
    on(event: "connect" | "timeout", listener: () => void): this;
    on(event: "error", listener: (error: Error & { code?: string }) => void): this;
    setTimeout(milliseconds: number): this;
    destroy(): void;
  }
  export function connect(options: { host: string; port: number }): Socket;
}

declare module "node:fs/promises" {
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
}

declare module "node:os" {
  export function hostname(): string;
}

declare module "node:timers/promises" {
  export function setTimeout(milliseconds: number): Promise<void>;
}
