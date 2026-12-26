import { randomUUID } from "node:crypto";
import type { PostgresDatabase } from "../../../../shared/database/postgres.js";
import { ConflictError } from "../../../../shared/errors/app-error.js";
import type { CartRepository } from "../../application/ports.js";
import type { CartItem, Id, ShoppingCart } from "../../domain/models.js";
import { KeyedLock } from "../keyed-lock.js";
import { isUuid } from "./uuid.js";

export interface CartLockTimes {
  /** Longer than any cart operation, including a checkout that waits for Inventory and a stalled standby. */
  readonly leaseMs: number;
  /** How long a request waits for another API instance to finish with the cart. */
  readonly waitMs: number;
}

const DEFAULT_LOCK_TIMES: CartLockTimes = { leaseMs: 60_000, waitMs: 5_000 };
const BUSY = "The cart is being changed by another request. Try again.";

/**
 * Carts in the Sales database.
 *
 * withLock takes a lease on the cart row instead of a database lock, so no transaction or connection
 * stays open while checkout waits for Inventory. A lease left by a stopped API lapses by itself, and
 * save only succeeds for the current lease holder, so a request that overran its lease cannot
 * overwrite a newer change.
 */
export class PostgresCartRepository implements CartRepository {
  // Requests in this process queue here, in order. Only different API instances compete for the lease.
  private readonly local = new KeyedLock();
  private readonly leases = new Map<Id, string>();

  constructor(
    private readonly db: Pick<PostgresDatabase, "query" | "transaction">,
    private readonly times: CartLockTimes = DEFAULT_LOCK_TIMES,
  ) {}

  async create(cart: ShoppingCart): Promise<void> {
    // Kept for a day after expiry, so a late request is told that the cart expired.
    await this.write("DELETE FROM app.cart WHERE expiresat <= now() - interval '1 day'", []);
    await this.write(
      `INSERT INTO app.cart (id, customerid, status, currency, totalminor, items, createdat, updatedat, expiresat)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`,
      [cart.id, cart.customerId ?? null, cart.status, cart.currency, cart.totalMinor, JSON.stringify(cart.items),
       cart.createdAt, cart.updatedAt, cart.expiresAt],
    );
  }

  async findById(cartId: Id): Promise<ShoppingCart | null> {
    if (!isUuid(cartId)) return null;
    // The order is what makes a cart checked out: the API may have stopped before marking the cart.
    const result = await this.db.query(
      `SELECT c.*, EXISTS (SELECT 1 FROM app.customerorder o WHERE o.cartid = c.id) AS ordered FROM app.cart c WHERE c.id = $1`,
      [cartId],
    );
    return result.rows[0] ? mapCart(result.rows[0]) : null;
  }

  async save(cart: ShoppingCart): Promise<void> {
    const saved = await this.write(
      `UPDATE app.cart SET status = $2, currency = $3, totalminor = $4, items = $5::jsonb, updatedat = $6
       WHERE id = $1 AND locktoken IS NOT DISTINCT FROM $7::uuid`,
      [cart.id, cart.status, cart.currency, cart.totalMinor, JSON.stringify(cart.items), cart.updatedAt, this.leases.get(cart.id) ?? null],
    );
    if (!saved) throw new ConflictError(BUSY);
  }

  withLock<T>(cartId: Id, work: () => Promise<T>): Promise<T> {
    if (!isUuid(cartId)) return work();
    return this.local.run(cartId, async () => {
      const token = randomUUID();
      // Without a row there is nothing to protect; the work reports the missing cart.
      if (!await this.acquire(cartId, token)) return work();
      this.leases.set(cartId, token);
      try {
        return await work();
      } finally {
        this.leases.delete(cartId);
        // If this fails the lease lapses by itself; the finished work must not be reported as failed.
        await this.write("UPDATE app.cart SET locktoken = NULL, lockeduntil = NULL WHERE id = $1 AND locktoken = $2", [cartId, token]).catch(() => undefined);
      }
    });
  }

  /** Waits for the lease. Returns false if the cart does not exist. */
  private async acquire(cartId: Id, token: string): Promise<boolean> {
    const deadline = Date.now() + this.times.waitMs;
    for (;;) {
      const taken = await this.write(
        `UPDATE app.cart SET locktoken = $2, lockeduntil = now() + $3 * interval '1 millisecond'
         WHERE id = $1 AND (lockeduntil IS NULL OR lockeduntil <= now())`,
        [cartId, token, this.times.leaseMs],
      );
      if (taken) return true;
      if (!(await this.db.query("SELECT 1 FROM app.cart WHERE id = $1", [cartId])).rowCount) return false;
      if (Date.now() >= deadline) throw new ConflictError(BUSY);
      await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 50));
    }
  }

  /**
   * Carts are temporary, so their writes do not wait for the synchronous standby. A failover can lose
   * the last scans; orders are still confirmed by the standby.
   */
  private write(sql: string, values: readonly unknown[]): Promise<number> {
    return this.db.transaction(async (client) => {
      await client.query("SET LOCAL synchronous_commit = local");
      return (await client.query(sql, values as unknown[])).rowCount ?? 0;
    });
  }
}

function mapCart(row: Record<string, unknown>): ShoppingCart {
  const iso = (value: unknown) => (value as Date).toISOString();
  return {
    id: String(row.id),
    ...(row.customerid == null ? {} : { customerId: String(row.customerid) }),
    status: row.ordered ? "checked_out" : row.status as ShoppingCart["status"],
    items: row.items as CartItem[],
    currency: row.currency == null ? null : String(row.currency),
    totalMinor: Number(row.totalminor),
    createdAt: iso(row.createdat),
    updatedAt: iso(row.updatedat),
    expiresAt: iso(row.expiresat),
  };
}
