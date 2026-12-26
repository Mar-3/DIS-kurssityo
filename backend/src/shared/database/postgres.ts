import pg from "pg";
import type { DatabaseConfig } from "../../config/types.js";
import { DependencyUnavailableError } from "../errors/app-error.js";
import type { ModuleDatabaseAdapter } from "./database-ports.js";

export type SqlClient = pg.PoolClient;

export interface DatabaseTimeouts {
  /** PostgreSQL aborts a statement that runs longer than this. */
  readonly statementMs: number;
  /** PostgreSQL aborts a statement that waits longer than this for a lock. */
  readonly lockMs: number;
  /**
   * The API stops waiting for any reply after this. It is the only limit that covers COMMIT:
   * PostgreSQL's own timeouts do not interrupt a commit waiting for a synchronous standby.
   */
  readonly replyMs: number;
}

const DEFAULT_TIMEOUTS: DatabaseTimeouts = { statementMs: 10_000, lockMs: 5_000, replyMs: 12_000 };

/** One connection pool per module database; modules never share a pool or a schema. */
export class PostgresDatabase implements ModuleDatabaseAdapter {
  readonly pool: pg.Pool;

  constructor(config: DatabaseConfig, applicationName: string, timeouts: DatabaseTimeouts = DEFAULT_TIMEOUTS) {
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
      statement_timeout: timeouts.statementMs,
      lock_timeout: timeouts.lockMs,
      query_timeout: timeouts.replyMs,
    });
    // An idle client losing its connection must not crash the process; the pool replaces it.
    this.pool.on("error", () => undefined);
  }

  async query<Row extends pg.QueryResultRow = pg.QueryResultRow>(text: string, values?: readonly unknown[]): Promise<pg.QueryResult<Row>> {
    const client = await this.pool.connect().catch(translateConnectionError);
    let failure: unknown;
    try {
      return await client.query<Row>(text, values as unknown[]);
    } catch (error) {
      failure = error;
      return translateConnectionError(error);
    } finally {
      this.release(client, failure);
    }
  }

  /**
   * Runs work in one transaction. Rolls back on any error, and retries the whole
   * unit when PostgreSQL aborted it as a deadlock victim or serialization failure.
   */
  async transaction<T>(work: (client: SqlClient) => Promise<T>, attempts = 3): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      const client = await this.pool.connect().catch(translateConnectionError);
      let failure: unknown;
      try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        failure = error;
        // After a reply timeout the connection is still busy, so a rollback could not run on it.
        if (!isReplyTimeout(error)) await client.query("ROLLBACK").catch(() => undefined);
        if (attempt < attempts && isRetryable(error)) continue;
        throw translateConnectionError(error);
      } finally {
        this.release(client, failure);
      }
    }
  }

  /**
   * Returns a client to the pool. After a reply timeout the connection is closed instead, and its
   * backend is cancelled: otherwise it would keep its locks and connection slot until the standby
   * returns. Cancelling a commit that waits for the standby keeps the change on the primary, so a
   * retry with the same idempotency key finds it.
   */
  private release(client: SqlClient, failure: unknown): void {
    if (!isReplyTimeout(failure)) {
      client.release();
      return;
    }
    const { processID } = client as SqlClient & { processID?: number };
    client.release(true);
    if (processID) void this.pool.query("SELECT pg_cancel_backend($1)", [processID]).catch(() => undefined);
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

function isReplyTimeout(error: unknown): boolean {
  return error instanceof Error && error.message === "Query read timeout";
}

// statement_timeout and lock_timeout
const timeoutErrorCodes = new Set(["57014", "55P03"]);
const connectionErrorCodes = new Set(["ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EHOSTUNREACH", "53300", "57P01", "57P02", "57P03", "08000", "08001", "08003", "08006"]);

function translateConnectionError(error: unknown): never {
  const code = pgErrorCode(error);
  if (isReplyTimeout(error)) {
    throw new DependencyUnavailableError("The database did not confirm the request in time. It may still have been saved; check before repeating it.");
  }
  if (code && timeoutErrorCodes.has(code)) {
    throw new DependencyUnavailableError("The database is too busy to complete the request. Nothing was changed.");
  }
  if ((code && connectionErrorCodes.has(code)) || (error instanceof Error && /timeout exceeded when trying to connect|Connection terminated/i.test(error.message))) {
    throw new DependencyUnavailableError("The database is temporarily unavailable.");
  }
  throw error;
}
