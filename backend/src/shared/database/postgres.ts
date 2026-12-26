import pg from "pg";
import type { DatabaseConfig } from "../../config/types.js";
import { DependencyUnavailableError } from "../errors/app-error.js";
import type { ModuleDatabaseAdapter } from "./database-ports.js";

export type SqlClient = pg.PoolClient;

/** One connection pool per module database; modules never share a pool or a schema. */
export class PostgresDatabase implements ModuleDatabaseAdapter {
  readonly pool: pg.Pool;

  constructor(config: DatabaseConfig, applicationName: string) {
    this.pool = new pg.Pool({
      ...(config.connectionString ? { connectionString: config.connectionString } : {}),
      ...(config.host ? { host: config.host } : {}),
      ...(config.port ? { port: config.port } : {}),
      ...(config.database ? { database: config.database } : {}),
      ...(config.username ? { user: config.username } : {}),
      ...(config.password ? { password: config.password } : {}),
      application_name: applicationName,
      max: 10,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
    });
    // An idle client losing its connection must not crash the process; the pool replaces it.
    this.pool.on("error", () => undefined);
  }

  query<Row extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: readonly unknown[]): Promise<pg.QueryResult<Row>> {
    return this.pool.query<Row>(text, values as unknown[]).catch(translateConnectionError);
  }

  /**
   * Runs work in one transaction. Rolls back on any error, and retries the whole
   * unit when PostgreSQL aborted it as a deadlock victim or serialization failure.
   */
  async transaction<T>(work: (client: SqlClient) => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const client = await this.pool.connect().catch(translateConnectionError);
      try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        if (attempt < attempts && isRetryable(error)) continue;
        throw translateConnectionError(error);
      } finally {
        client.release();
      }
    }
  }

  async checkHealth(): Promise<void> {
    await this.query("SELECT 1");
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

/** What a repository needs from a database: the pool, or one open transaction. */
export type SqlExecutor = Pick<PostgresDatabase, "query" | "transaction">;

/** Lets repositories take part in a transaction that is already open on this client. */
export function clientExecutor(client: SqlClient): SqlExecutor {
  return {
    query: (text, values) => client.query(text, values as unknown[]),
    transaction: (work) => work(client),
  };
}

export function pgErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

export function pgConstraint(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "constraint" in error && typeof error.constraint === "string"
    ? error.constraint
    : undefined;
}

function isRetryable(error: unknown): boolean {
  const code = pgErrorCode(error);
  return code === "40P01" || code === "40001";
}

const connectionErrorCodes = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EHOSTUNREACH", "57P01", "57P03", "08000", "08001", "08003", "08006"]);

function translateConnectionError(error: unknown): never {
  const code = pgErrorCode(error);
  if ((code && connectionErrorCodes.has(code)) || (error instanceof Error && /timeout exceeded when trying to connect|Connection terminated/i.test(error.message))) {
    throw new DependencyUnavailableError("The database is temporarily unavailable.");
  }
  throw error;
}
