import type { PostgresDatabase, SqlClient } from "../database/postgres.js";
import type { SessionRecord, SessionStore } from "./session-store.js";

/** Sessions in the Employees database, so sign-ins survive an API restart. */
export class PostgresSessionStore implements SessionStore {
  constructor(private readonly db: Pick<PostgresDatabase, "query" | "transaction">) {}

  async create(record: SessionRecord): Promise<void> {
    await this.db.transaction((client) => insert(client, record));
  }

  async find(sessionKey: string): Promise<SessionRecord | null> {
    const result = await this.db.query<{ userid: string; createdat: Date; expiresat: Date }>(
      "SELECT userid, createdat, expiresat FROM app.session WHERE sessionkey = $1 AND expiresat > now()", [sessionKey],
    );
    const row = result.rows[0];
    return row ? { sessionKey, userId: row.userid, createdAt: row.createdat, expiresAt: row.expiresat } : null;
  }

  async rotate(oldSessionKey: string, next: SessionRecord): Promise<void> {
    await this.db.transaction(async (client) => {
      await client.query("DELETE FROM app.session WHERE sessionkey = $1", [oldSessionKey]);
      await insert(client, next);
    });
  }

  async destroy(sessionKey: string): Promise<void> {
    await this.db.query("DELETE FROM app.session WHERE sessionkey = $1", [sessionKey]);
  }
}

/** Each sign-in also removes expired sessions, so the table does not need a cleanup job. */
async function insert(client: SqlClient, record: SessionRecord): Promise<void> {
  await client.query("DELETE FROM app.session WHERE expiresat <= now()");
  await client.query("INSERT INTO app.session (sessionkey, userid, createdat, expiresat) VALUES ($1, $2, $3, $4)",
    [record.sessionKey, record.userId, record.createdAt, record.expiresAt]);
}
