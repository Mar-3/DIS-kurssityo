import type { PostgresDatabase } from "../../../../shared/database/postgres.js";

/** Rejects unless the Inventory catalog has been copied to Sales and changes are still being applied. */
export async function checkCatalogReplication(db: Pick<PostgresDatabase, "query">): Promise<void> {
  const result = await db.query<{ enabled: boolean; copied: boolean; running: boolean }>(
    `SELECT s.subenabled AS enabled,
            EXISTS (SELECT 1 FROM pg_subscription_rel r WHERE r.srsubid = s.oid)
              AND NOT EXISTS (SELECT 1 FROM pg_subscription_rel r WHERE r.srsubid = s.oid AND r.srsubstate <> 'r') AS copied,
            EXISTS (SELECT 1 FROM pg_stat_subscription w WHERE w.subid = s.oid AND w.relid IS NULL AND w.pid IS NOT NULL) AS running
     FROM pg_subscription s
     WHERE s.subname = 'sales_product_catalog_sub'
       AND s.subdbid = (SELECT oid FROM pg_database WHERE datname = current_database())`,
  );
  const state = result.rows[0];
  if (!state) throw new Error("The product catalog subscription does not exist.");
  if (!state.enabled) throw new Error("The product catalog subscription is disabled.");
  if (!state.copied) throw new Error("The first product catalog copy has not finished.");
  if (!state.running) throw new Error("Product catalog replication is not running.");
}
