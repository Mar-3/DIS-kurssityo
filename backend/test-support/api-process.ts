import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { resolve } from "node:path";
import type { Module } from "./setup-databases.js";

const backend = resolve(import.meta.dirname, "..");
const START_TIMEOUT_MS = 60_000;

/** The real server (src/main.ts) in its own process, so that it can be killed like a crashed one. */
export class ApiProcess {
  cookie = "";

  private constructor(private readonly child: ChildProcess, private readonly baseUrl: string, private readonly output: string[]) {}

  static async start(urls: Readonly<Record<Module, string>>): Promise<ApiProcess> {
    const port = await freePort();
    const output: string[] = [];
    const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: backend,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH, HOME: process.env.HOME,
        NODE_ENV: "development", EMPLOYEES_DEMO_MODE: "true", HOST: "127.0.0.1", PORT: String(port),
        // The same after every restart: sessions are stored under a key derived from it.
        SESSION_SECRET: "test-only-secret-that-stays-the-same",
        EMPLOYEES_DATABASE_URL: urls.employees, INVENTORY_DATABASE_URL: urls.inventory, SALES_DATABASE_URL: urls.sales,
      },
    });
    const api = new ApiProcess(child, `http://127.0.0.1:${port}/api`, output);
    await new Promise<void>((ready, fail) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); fail(new Error(`The server did not start in time:\n${output.join("")}`)); }, START_TIMEOUT_MS);
      const read = (chunk: Buffer) => {
        output.push(String(chunk));
        if (output.join("").includes("API listening on")) { clearTimeout(timer); ready(); }
      };
      child.stdout!.on("data", read);
      child.stderr!.on("data", read);
      child.once("exit", (code) => { clearTimeout(timer); fail(new Error(`The server exited with code ${code}:\n${output.join("")}`)); });
    });
    return api;
  }

  /** Log entries of these levels, for checking that nothing went wrong unnoticed. */
  logged(...levels: string[]): Record<string, unknown>[] {
    return this.output.join("").split("\n").filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => levels.includes(String(entry.level)));
  }

  async signIn(username: string, password: string): Promise<void> {
    this.cookie = ""; // Otherwise the server replaces the session that is signed in now.
    const response = await this.send("POST", "/employees/login", { username, password });
    if (response.status !== 200) throw new Error(`Sign-in as ${username} answered ${response.status}`);
    this.cookie = response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
  }

  send(method: string, path: string, body?: unknown, key?: string): Promise<Response> {
    return fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key ? { "Idempotency-Key": key } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }

  /** Sends a request that must succeed and returns its data. */
  async call(method: string, path: string, body?: unknown, key?: string): Promise<any> {
    const response = await this.send(method, path, body, key);
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    return text ? JSON.parse(text).data : undefined;
  }

  /** SIGKILL stops the server at once, as a crash would. */
  async stop(): Promise<void> {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.kill("SIGKILL");
    await once(this.child, "exit");
  }
}

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

/** Passes connections on to a database server; closing it looks like that server going down. */
export class DatabaseLink {
  private readonly sockets = new Set<Socket>();
  private server: Server | undefined;
  private port = 0;

  constructor(private readonly target: string) {}

  async open(): Promise<void> {
    const { hostname, port } = new URL(this.target);
    this.server = createServer((client) => {
      const upstream = connect(Number(port || 5432), hostname);
      for (const socket of [client, upstream]) {
        this.sockets.add(socket);
        socket.on("error", () => undefined);
        socket.on("close", () => { this.sockets.delete(socket); client.destroy(); upstream.destroy(); });
      }
      client.pipe(upstream).pipe(client);
    }).listen(this.port, "127.0.0.1");
    await once(this.server, "listening");
    this.port = (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    if (!this.server) return;
    const closed = once(this.server, "close");
    this.server.close();
    for (const socket of this.sockets) socket.destroy();
    await closed;
    this.server = undefined;
  }

  get url(): string {
    const url = new URL(this.target);
    url.hostname = "127.0.0.1";
    url.port = String(this.port);
    return url.toString();
  }
}
