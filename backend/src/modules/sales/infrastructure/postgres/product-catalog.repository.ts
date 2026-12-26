import type { PostgresDatabase } from "../../../../shared/database/postgres.js";
import type { ProductCatalogRepository } from "../../application/ports.js";
import type { Product } from "../../domain/models.js";

type Row = Record<string, unknown>;

/** Read-only view of the Inventory-owned logical catalog replica in Sales. */
export class PostgresProductCatalogRepository implements ProductCatalogRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async findByEan(ean: string): Promise<Product | null> {
    const result = await this.db.query(
      `SELECT id, ean, name, salepriceminor, currency, active, updatedat
       FROM app.product WHERE ean = $1`, [ean],
    );
    return result.rows[0] ? mapProduct(result.rows[0]) : null;
  }

  async list(): Promise<Product[]> {
    const result = await this.db.query(
      `SELECT id, ean, name, salepriceminor, currency, active, updatedat
       FROM app.product ORDER BY name, ean`,
    );
    return result.rows.map(mapProduct);
  }
}

function mapProduct(row: Row): Product {
  return {
    productId: String(row.id),
    ean: String(row.ean),
    name: String(row.name),
    unitPriceMinor: Number(row.salepriceminor),
    currency: String(row.currency).trim(),
    active: Boolean(row.active),
    catalogUpdatedAt: row.updatedat instanceof Date ? row.updatedat.toISOString() : String(row.updatedat),
  };
}
