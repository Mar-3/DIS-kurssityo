import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { promisify } from "node:util";
import pg from "pg";

export type Module = "employees" | "inventory" | "sales";
export const MODULES: readonly Module[] = ["employees", "inventory", "sales"];

const run = promisify(execFile);
const root = resolve(import.meta.dirname, "../..");
export const LEGACY_SCHEMAS = resolve(root, "backend/tests/postgres/legacy-schemas");
export const initFile = (module: Module, file = "01-schema.sql") => resolve(root, "postgres/init", module, file);

/** The gated script that drops tables. Never part of a normal upgrade. */
export const RETIREMENT = "V20261217_02__retire_empty_nonowned_tables.sql";

/** The module's migrations in the documented order (by version), so that new ones are covered automatically. */
export const migrations = (module: Module) =>
  readdirSync(resolve(root, "postgres/migrations", module)).filter((name) => name.endsWith(".sql") && name !== RETIREMENT).sort();
export const migrationFile = (module: Module, name: string) => resolve(root, "postgres/migrations", module, name);

/** Creates databases on a server given by a superuser URL, and drops exactly those afterwards. */
export class TestServer {
  private readonly prefix = `setup_test_${randomBytes(4).toString("hex")}`;
  private readonly admin: pg.Client;
  private readonly clients = new Map<string, pg.Client>();
  private readonly created: string[] = [];
  private rolesBefore: ReadonlySet<string> = new Set();

  constructor(private readonly url: string) {
    this.admin = new pg.Client({ connectionString: url });
  }

  async start(): Promise<void> {
    await this.admin.connect();
    this.rolesBefore = new Set(await this.roles());
  }

  /** Returns the new database's name. */
  async createDatabase(label: string): Promise<string> {
    const name = `${this.prefix}_${label.replaceAll("-", "")}`;
    await this.admin.query(`CREATE DATABASE ${name}`);
    this.created.push(name);
    return name;
  }

  async createFresh(module: Module, label = "fresh"): Promise<string> {
    const database = await this.createDatabase(`${label}_${module}`);
    await this.runFile(database, initFile(module));
    if (module === "employees") await this.runFile(database, initFile(module, "02-seed.sql"));
    return database;
  }

  /** Runs a script the way an administrator does. Rejects with psql's message at the first error. */
  async runFile(database: string, file: string): Promise<void> {
    await run("psql", [this.urlFor(database), "-X", "-q", "-v", "ON_ERROR_STOP=1", "-f", file], {
      env: {
        ...process.env,
        // Roles belong to the whole server, so each database gets its own replication role.
        INVENTORY_CATALOG_REPLICATION_USER: `${database}_repl`,
        INVENTORY_CATALOG_REPLICATION_PASSWORD: "test",
        PGOPTIONS: "-c client_min_messages=warning",
      },
    });
  }

  async query(database: string, sql: string, values?: unknown[]): Promise<pg.QueryResult> {
    let client = this.clients.get(database);
    if (!client) {
      // Compiling the catalog queries (JIT) takes seconds and running them takes milliseconds.
      client = new pg.Client({ connectionString: this.urlFor(database), options: "-c jit=off" });
      this.clients.set(database, client);
      await client.connect();
    }
    return client.query(sql, values);
  }

  /** Runs postgres/roles/setup.sh and returns the API's connection URL for each module. */
  async setUpLogins(databases: Readonly<Record<Module, string>>): Promise<Record<Module, string>> {
    const url = new URL(this.url);
    const env: NodeJS.ProcessEnv = { ...process.env, PGPORT: url.port || "5432" };
    const urls = {} as Record<Module, string>;
    for (const module of MODULES) {
      const prefix = module.toUpperCase();
      const password = randomBytes(8).toString("hex");
      env[`${prefix}_DB_HOST`] = url.hostname;
      env[`${prefix}_DB_USER`] = decodeURIComponent(url.username);
      env[`${prefix}_DB_PASSWORD`] = decodeURIComponent(url.password);
      env[`${prefix}_DB_NAME`] = databases[module];
      env[`${prefix}_APP_PASSWORD`] = password;
      urls[module] = this.urlFor(databases[module], `${module}_application`, password);
    }
    await run("sh", [resolve(root, "postgres/roles/setup.sh")], { env });
    return urls;
  }

  urlFor(database: string, user?: string, password?: string): string {
    const url = new URL(this.url);
    url.pathname = `/${database}`;
    if (user !== undefined) url.username = user;
    if (password !== undefined) url.password = password;
    return url.toString();
  }

  async stop(): Promise<void> {
    await Promise.all([...this.clients.values()].map((client) => client.end()));
    for (const database of this.created) await this.admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    // Roles that these tests added. A role that existed before may be in use by other databases.
    const added = (await this.roles()).filter((role) => !this.rolesBefore.has(role)
      && (role.startsWith(this.prefix) || MODULES.some((module) => role === `${module}_application`)));
    for (const role of added) await this.admin.query(`DROP ROLE ${role}`);
    await this.admin.end();
  }

  private async roles(): Promise<string[]> {
    return (await this.admin.query("SELECT rolname FROM pg_roles")).rows.map((row) => String(row.rolname));
  }
}
