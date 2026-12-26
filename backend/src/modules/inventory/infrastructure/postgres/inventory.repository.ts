import { createHash, randomUUID } from "node:crypto";
import { ConflictError, NotFoundError, ValidationError } from "../../../../shared/errors/app-error.js";
import { pgConstraint, pgErrorCode, type PostgresDatabase, type SqlClient } from "../../../../shared/database/postgres.js";
import type { InventoryRepository, StockReservationInput, StockShortage } from "../../application/ports.js";
import { toCatalogProductChangedEvent } from "../../contracts/events.js";
import type {
  DeliveryReceipt,
  DeliveryReceiptItem,
  Product,
  ProductSupplier,
  ReceiveDeliveryInput,
  ReorderItem,
  SetReorderLevelInput,
  StockAdjustment,
  StockAdjustmentInput,
  StockMovement,
  StorageLocation,
  Supplier,
  SupplyOrder,
  SupplyOrderItem,
  UpdateLocationInput,
  UpdatePricingInput,
  UpdateProductInput,
  UpdateSupplierInput,
} from "../../domain/models.js";
import { assertDetailsUnchanged, assertPricingUnchanged } from "../../domain/edit-conflict.js";
import { calculatePricing } from "../../domain/pricing.js";

type Row = Record<string, unknown>;
type Queryable = Pick<SqlClient, "query">;

const PRODUCT_COLUMNS = `
  p.id, p.name, p.ean, p.active, p.buyinpriceminor, p.salepriceminor, p.currency, p.pricingupdatedat,
  p.stockquantity, p.reorderlevel, p.version, p.createdat, p.updatedat,
  ARRAY(SELECT pl.locationid::text FROM app.productlocation pl WHERE pl.productid = p.id ORDER BY pl.createdat, pl.locationid) AS locationids`;

/**
 * Inventory-owned PostgreSQL adapter.
 *
 * Every operation that changes more than one row runs in a single transaction.
 * Product rows are locked with SELECT ... FOR UPDATE in ascending ID order, so
 * concurrent sales and deliveries serialize per product without deadlocking.
 * Catalog changes are written to app.catalogoutbox in the same transaction as
 * the product change (transactional outbox).
 */
export class PostgresInventoryRepository implements InventoryRepository {
  /** Tells the module wiring that catalog events are already persisted with each product change. */
  readonly writesCatalogOutbox = true;

  constructor(private readonly db: PostgresDatabase) {}

  // ---------------------------------------------------------------- products

  async createProduct(product: Product): Promise<Product> {
    return this.db.transaction(async (client) => {
      const inserted = await client.query(
        `INSERT INTO app.product (name, ean, active, buyinpriceminor, salepriceminor, currency, pricingupdatedat,
                                  stockquantity, reorderlevel, version, createdat, updatedat)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [product.name, product.ean, product.active, product.pricing.buyInPriceMinor, product.pricing.salePriceMinor,
          product.pricing.currency, product.pricing.updatedAt, product.stockQuantity, product.reorderLevel, product.version,
          product.createdAt, product.updatedAt],
      ).catch(uniqueConflict({ product_ean_key: "A product with this EAN already exists." }));
      const id = String(inserted.rows[0]!.id);
      for (const locationId of product.locationIds) {
        const location = dbId(locationId);
        if (!location) throw new NotFoundError("The active storage location was not found.");
        await client.query("INSERT INTO app.productlocation (productid, locationid, createdat) VALUES ($1, $2, $3)", [id, location, product.createdAt]);
      }
      const created = (await findProduct(client, id))!;
      await enqueueCatalogChange(client, created);
      return created;
    });
  }

  findProductById(id: string): Promise<Product | null> {
    const key = dbId(id);
    return key ? findProduct(this.db.pool, key) : Promise.resolve(null);
  }

  async findProductByEan(ean: string): Promise<Product | null> {
    const result = await this.db.query(`SELECT ${PRODUCT_COLUMNS} FROM app.product p WHERE p.ean = $1`, [ean]);
    return result.rows[0] ? mapProduct(result.rows[0]) : null;
  }

  async listProducts(filters: {
    readonly query?: string;
    readonly active?: boolean;
    readonly locationId?: string;
    readonly belowReorderLevel?: boolean;
  }): Promise<readonly Product[]> {
    const where: string[] = [];
    const values: unknown[] = [];
    const query = filters.query?.trim();
    if (query) {
      values.push(`%${query.replace(/[\\%_]/g, "\\$&")}%`);
      where.push(`(p.name ILIKE $${values.length} OR p.ean LIKE $${values.length})`);
    }
    if (filters.active !== undefined) {
      values.push(filters.active);
      where.push(`p.active = $${values.length}`);
    }
    if (filters.locationId !== undefined) {
      const locationId = dbId(filters.locationId);
      if (!locationId) return [];
      values.push(locationId);
      where.push(`EXISTS (SELECT 1 FROM app.productlocation pl WHERE pl.productid = p.id AND pl.locationid = $${values.length})`);
    }
    if (filters.belowReorderLevel) where.push("p.reorderlevel IS NOT NULL AND p.stockquantity <= p.reorderlevel");
    const result = await this.db.query(
      `SELECT ${PRODUCT_COLUMNS} FROM app.product p ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY p.id`,
      values,
    );
    return result.rows.map(mapProduct);
  }

  async updateProduct(id: string, input: UpdateProductInput, updatedAt: string): Promise<Product | null> {
    const key = dbId(id);
    if (!key) return null;
    return this.db.transaction(async (client) => {
      if (input.expected) {
        await lockProducts(client, [key]);
        const current = await findProduct(client, key);
        if (!current) return null;
        assertDetailsUnchanged(current, input.expected);
      }
      const result = await client.query(
        `UPDATE app.product SET name = COALESCE($2, name), ean = COALESCE($3, ean), active = COALESCE($4, active),
                updatedat = $5, version = version + 1
         WHERE id = $1 RETURNING id`,
        [key, input.name ?? null, input.ean ?? null, input.active ?? null, updatedAt],
      ).catch(uniqueConflict({ product_ean_key: "A product with this EAN already exists." }));
      if (!result.rowCount) return null;
      const updated = (await findProduct(client, key))!;
      await enqueueCatalogChange(client, updated);
      return updated;
    });
  }

  async updatePricing(id: string, pricing: UpdatePricingInput, updatedAt: string): Promise<Product | null> {
    const key = dbId(id);
    if (!key) return null;
    return this.db.transaction(async (client) => {
      if (pricing.expected) {
        await lockProducts(client, [key]);
        const current = await findProduct(client, key);
        if (!current) return null;
        assertPricingUnchanged(current.pricing, pricing.expected);
      }
      const result = await client.query(
        `UPDATE app.product SET buyinpriceminor = $2, salepriceminor = $3, currency = $4, pricingupdatedat = $5,
                updatedat = $5, version = version + 1
         WHERE id = $1 RETURNING id`,
        [key, pricing.buyInPriceMinor, pricing.salePriceMinor, pricing.currency, updatedAt],
      );
      if (!result.rowCount) return null;
      const updated = (await findProduct(client, key))!;
      await enqueueCatalogChange(client, updated);
      return updated;
    });
  }

  // ------------------------------------------------------------------- stock

  async applyStockAdjustment(input: StockAdjustmentInput): Promise<{ readonly adjustment: StockAdjustment; readonly replayed: boolean }> {
    const employeeId = requiredEmployeeId(input.employeeId);
    return this.db.transaction(async (client) => {
      const productId = dbId(input.productId);
      // Lock the product first: concurrent retries of the same request then see each other's movement.
      const locked = productId ? await lockProducts(client, [productId]) : new Map<string, Row>();
      const prior = await client.query("SELECT * FROM app.stockmovement WHERE idempotencykey = $1", [input.idempotencyKey]);
      if (prior.rows[0]) {
        const row = prior.rows[0];
        const sameOperation = String(row.productid) === input.productId
          && Number(row.delta) === input.delta
          && row.reason === input.reason
          && String(row.actoremployeeid) === employeeId
          && (row.note ?? undefined) === input.note;
        if (!sameOperation) throw new ConflictError("The idempotency key was already used for a different stock adjustment.");
        return { adjustment: mapAdjustment(row), replayed: true };
      }
      const product = productId ? locked.get(productId) : undefined;
      if (!product) throw new NotFoundError("The product was not found.");
      const quantityAfter = Number(product.stockquantity) + input.delta;
      if (!Number.isSafeInteger(quantityAfter) || quantityAfter < 0) {
        throw new ValidationError([{ field: "delta", issue: "The adjustment would result in an invalid stock quantity." }]);
      }
      await client.query("UPDATE app.product SET stockquantity = $2, updatedat = $3, version = version + 1 WHERE id = $1", [productId, quantityAfter, input.occurredAt]);
      const movement = await client.query(
        `INSERT INTO app.stockmovement (productid, delta, quantityafter, reason, referenceid, idempotencykey, note, actoremployeeid, occurredat)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [productId, input.delta, quantityAfter, input.reason, input.id, input.idempotencyKey, input.note ?? null, employeeId, input.occurredAt],
      ).catch(uniqueConflict({ stockmovement_idempotencykey_key: "The idempotency key was already used for a different stock adjustment." }));
      return { adjustment: mapAdjustment(movement.rows[0]!), replayed: false };
    });
  }

  async setReorderLevel(input: SetReorderLevelInput): Promise<Product | null> {
    const key = dbId(input.productId);
    if (!key) return null;
    const result = await this.db.query(
      "UPDATE app.product SET reorderlevel = $2, updatedat = $3, version = version + 1 WHERE id = $1 RETURNING id",
      [key, input.minimumQuantity, input.updatedAt],
    );
    return result.rowCount ? findProduct(this.db.pool, key) : null;
  }

  async listReorderItems(): Promise<readonly ReorderItem[]> {
    const result = await this.db.query(
      `SELECT ${PRODUCT_COLUMNS} FROM app.product p
       WHERE p.active AND p.reorderlevel IS NOT NULL AND p.stockquantity <= p.reorderlevel ORDER BY p.id`,
    );
    return result.rows.map(mapProduct).map((product) => ({ product, currentQuantity: product.stockQuantity, reorderLevel: product.reorderLevel as number }));
  }

  async listStockMovements(productId: string): Promise<readonly StockMovement[]> {
    const key = dbId(productId);
    if (!key) return [];
    const result = await this.db.query("SELECT * FROM app.stockmovement WHERE productid = $1 ORDER BY id", [key]);
    return result.rows.map(mapMovement);
  }

  // --------------------------------------------------------------- locations

  async createLocation(location: StorageLocation): Promise<StorageLocation> {
    const result = await this.db.query(
      `INSERT INTO app.location (code, name, description, active, createdat, updatedat)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [location.code, location.name, location.description ?? null, location.active, location.createdAt, location.updatedAt],
    ).catch(uniqueConflict({ location_code_uq: "A storage location with this code already exists." }));
    return mapLocation(result.rows[0]!);
  }

  async findLocationById(id: string): Promise<StorageLocation | null> {
    const key = dbId(id);
    if (!key) return null;
    const result = await this.db.query("SELECT * FROM app.location WHERE id = $1", [key]);
    return result.rows[0] ? mapLocation(result.rows[0]) : null;
  }

  async listLocations(): Promise<readonly StorageLocation[]> {
    const result = await this.db.query("SELECT * FROM app.location ORDER BY id");
    return result.rows.map(mapLocation);
  }

  async updateLocation(id: string, input: UpdateLocationInput, updatedAt: string): Promise<StorageLocation | null> {
    const key = dbId(id);
    if (!key) return null;
    const result = await this.db.query(
      `UPDATE app.location SET name = COALESCE($2, name), description = COALESCE($3, description), active = COALESCE($4, active), updatedat = $5
       WHERE id = $1 RETURNING *`,
      [key, input.name ?? null, input.description ?? null, input.active ?? null, updatedAt],
    );
    return result.rows[0] ? mapLocation(result.rows[0]) : null;
  }

  async associateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null> {
    const product = dbId(productId);
    if (!product) return null;
    return this.db.transaction(async (client) => {
      if (!(await lockProducts(client, [product])).size) return null;
      const location = dbId(locationId);
      const active = location ? await client.query("SELECT 1 FROM app.location WHERE id = $1 AND active", [location]) : { rowCount: 0 };
      if (!active.rowCount) throw new NotFoundError("The active storage location was not found.");
      await client.query("INSERT INTO app.productlocation (productid, locationid, createdat) VALUES ($1, $2, $3)", [product, location, updatedAt])
        .catch(uniqueConflict({ productlocation_pkey: "The product is already associated with this location." }));
      await client.query("UPDATE app.product SET updatedat = $2, version = version + 1 WHERE id = $1", [product, updatedAt]);
      return findProduct(client, product);
    });
  }

  async disassociateProductLocation(productId: string, locationId: string, updatedAt: string): Promise<Product | null> {
    const product = dbId(productId);
    if (!product) return null;
    return this.db.transaction(async (client) => {
      if (!(await lockProducts(client, [product])).size) return null;
      const location = dbId(locationId);
      const removed = location
        ? await client.query("DELETE FROM app.productlocation WHERE productid = $1 AND locationid = $2", [product, location])
        : { rowCount: 0 };
      if (!removed.rowCount) throw new NotFoundError("The product-location association was not found.");
      await client.query("UPDATE app.product SET updatedat = $2, version = version + 1 WHERE id = $1", [product, updatedAt]);
      return findProduct(client, product);
    });
  }

  // --------------------------------------------------------------- suppliers

  async createSupplier(supplier: Supplier): Promise<Supplier> {
    const result = await this.db.query(
      `INSERT INTO app.supplier (name, externalreference, contact, email, phone, address, active, createdat, updatedat)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
      [supplier.name, supplier.externalReference ?? null, supplier.contact ?? null, supplier.email ?? null, supplier.phone ?? null,
        supplier.address ?? null, supplier.active, supplier.createdAt, supplier.updatedAt],
    ).catch(uniqueConflict({ supplier_externalreference_key: "A supplier with this external reference already exists." }));
    return mapSupplier(result.rows[0]!);
  }

  async findSupplierById(id: string): Promise<Supplier | null> {
    const key = dbId(id);
    if (!key) return null;
    const result = await this.db.query("SELECT * FROM app.supplier WHERE id = $1", [key]);
    return result.rows[0] ? mapSupplier(result.rows[0]) : null;
  }

  async listSuppliers(query?: string): Promise<readonly Supplier[]> {
    const normalized = query?.trim();
    const result = normalized
      ? await this.db.query("SELECT * FROM app.supplier WHERE name ILIKE $1 ORDER BY id", [`%${normalized.replace(/[\\%_]/g, "\\$&")}%`])
      : await this.db.query("SELECT * FROM app.supplier ORDER BY id");
    return result.rows.map(mapSupplier);
  }

  async updateSupplier(id: string, input: UpdateSupplierInput, updatedAt: string): Promise<Supplier | null> {
    const key = dbId(id);
    if (!key) return null;
    const result = await this.db.query(
      `UPDATE app.supplier SET name = COALESCE($2, name), contact = COALESCE($3, contact), email = COALESCE($4, email),
              phone = COALESCE($5, phone), address = COALESCE($6, address), active = COALESCE($7, active), updatedat = $8
       WHERE id = $1 RETURNING *`,
      [key, input.name ?? null, input.contact ?? null, input.email ?? null, input.phone ?? null, input.address ?? null, input.active ?? null, updatedAt],
    );
    return result.rows[0] ? mapSupplier(result.rows[0]) : null;
  }

  async associateProductSupplier(association: ProductSupplier): Promise<ProductSupplier> {
    const product = dbId(association.productId);
    const supplier = dbId(association.supplierId);
    if (!product || !(await this.db.query("SELECT 1 FROM app.product WHERE id = $1", [product])).rowCount) {
      throw new NotFoundError("The product was not found.");
    }
    if (!supplier || !(await this.db.query("SELECT 1 FROM app.supplier WHERE id = $1 AND active", [supplier])).rowCount) {
      throw new NotFoundError("The active supplier was not found.");
    }
    await this.db.query(
      "INSERT INTO app.productsupplier (productid, supplierid, supplierproductcode, createdat) VALUES ($1, $2, $3, $4)",
      [product, supplier, association.supplierProductCode ?? null, association.createdAt],
    ).catch(uniqueConflict({ productsupplier_pkey: "The product is already associated with this supplier." }));
    return association;
  }

  async disassociateProductSupplier(productId: string, supplierId: string): Promise<void> {
    const product = dbId(productId);
    const supplier = dbId(supplierId);
    if (!product || !supplier) return;
    await this.db.query("DELETE FROM app.productsupplier WHERE productid = $1 AND supplierid = $2", [product, supplier]);
  }

  async listProductSuppliers(productId: string): Promise<readonly Supplier[]> {
    const key = dbId(productId);
    if (!key || !(await this.db.query("SELECT 1 FROM app.product WHERE id = $1", [key])).rowCount) {
      throw new NotFoundError("The product was not found.");
    }
    const result = await this.db.query(
      "SELECT s.* FROM app.productsupplier ps JOIN app.supplier s ON s.id = ps.supplierid WHERE ps.productid = $1 ORDER BY ps.createdat, s.id",
      [key],
    );
    return result.rows.map(mapSupplier);
  }

  async listSupplierProducts(supplierId: string): Promise<readonly Product[]> {
    const key = dbId(supplierId);
    if (!key || !(await this.db.query("SELECT 1 FROM app.supplier WHERE id = $1", [key])).rowCount) {
      throw new NotFoundError("The supplier was not found.");
    }
    const result = await this.db.query(
      `SELECT ${PRODUCT_COLUMNS} FROM app.productsupplier ps JOIN app.product p ON p.id = ps.productid
       WHERE ps.supplierid = $1 ORDER BY ps.createdat, p.id`,
      [key],
    );
    return result.rows.map(mapProduct);
  }

  // ----------------------------------------------------------- supply orders

  async createSupplyOrder(order: SupplyOrder): Promise<SupplyOrder> {
    const supplier = dbId(order.supplierId);
    return this.db.transaction(async (client) => {
      if (!supplier || !(await client.query("SELECT 1 FROM app.supplier WHERE id = $1 AND active", [supplier])).rowCount) {
        throw new NotFoundError("The active supplier was not found.");
      }
      // The line inserts below lock their product rows in the order entered. Taking the same locks
      // here in ascending ID order keeps them from deadlocking with sales and deliveries.
      await client.query("SELECT id FROM app.product WHERE id = ANY($1::bigint[]) ORDER BY id FOR KEY SHARE",
        [order.items.map((item) => dbId(item.productId)).filter((id) => id !== null)]);
      for (const item of order.items) {
        const product = dbId(item.productId);
        const found = product
          ? await client.query(
            "SELECT EXISTS (SELECT 1 FROM app.productsupplier WHERE productid = p.id AND supplierid = $2) AS linked FROM app.product p WHERE p.id = $1 AND p.active",
            [product, supplier],
          )
          : { rows: [] as Row[] };
        if (!found.rows[0]) throw new NotFoundError("An active ordered product was not found.");
        if (!found.rows[0].linked) throw new ConflictError("The supplier is not associated with an ordered product.");
      }
      const inserted = await client.query(
        `INSERT INTO app.supplyorder (supplierid, status, createdbyemployeeid, expectedat, submittedat, receivedat, cancelledat, note, createdat, updatedat, version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [supplier, order.status, requiredEmployeeId(order.createdByEmployeeId), order.expectedAt ?? null, order.submittedAt ?? null,
          order.receivedAt ?? null, order.cancelledAt ?? null, order.note ?? null, order.createdAt, order.updatedAt, order.version],
      );
      const orderId = String(inserted.rows[0]!.id);
      for (const item of order.items) {
        await client.query(
          `INSERT INTO app.supplyorderproduct (supplyorderid, productid, orderedquantity, receivedquantity, unitbuyinpriceminorsnapshot, currency, productnamesnapshot)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [orderId, item.productId, item.orderedQuantity, item.receivedQuantity, item.unitBuyInPriceMinorSnapshot, item.currency, item.productNameSnapshot],
        );
      }
      return (await findSupplyOrder(client, orderId))!;
    });
  }

  findSupplyOrderById(id: string): Promise<SupplyOrder | null> {
    const key = dbId(id);
    return key ? findSupplyOrder(this.db.pool, key) : Promise.resolve(null);
  }

  async listSupplyOrders(filters: { readonly supplierId?: string; readonly status?: string }): Promise<readonly SupplyOrder[]> {
    const where: string[] = [];
    const values: unknown[] = [];
    if (filters.supplierId !== undefined) {
      const supplier = dbId(filters.supplierId);
      if (!supplier) return [];
      values.push(supplier);
      where.push(`supplierid = $${values.length}`);
    }
    if (filters.status !== undefined) {
      values.push(filters.status);
      where.push(`status = $${values.length}`);
    }
    const orders = await this.db.query(`SELECT * FROM app.supplyorder ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id`, values);
    const items = await loadOrderItems(this.db.pool, orders.rows.map((row) => String(row.id)));
    return orders.rows.map((row) => mapSupplyOrder(row, items.get(String(row.id)) ?? []));
  }

  async submitSupplyOrder(id: string, updatedAt: string): Promise<SupplyOrder | null> {
    const key = dbId(id);
    if (!key) return null;
    return this.db.transaction(async (client) => {
      const current = await client.query("SELECT status FROM app.supplyorder WHERE id = $1 FOR UPDATE", [key]);
      if (!current.rows[0]) return null;
      if (current.rows[0].status !== "draft") throw new ConflictError("Only draft supply orders can be submitted.");
      await client.query(
        "UPDATE app.supplyorder SET status = 'submitted', submittedat = $2, updatedat = $2, version = version + 1 WHERE id = $1",
        [key, updatedAt],
      );
      return findSupplyOrder(client, key);
    });
  }

  async cancelSupplyOrder(id: string, reason: string, updatedAt: string): Promise<SupplyOrder | null> {
    const key = dbId(id);
    if (!key) return null;
    return this.db.transaction(async (client) => {
      const current = await client.query("SELECT status, note FROM app.supplyorder WHERE id = $1 FOR UPDATE", [key]);
      const row = current.rows[0];
      if (!row) return null;
      if (row.status !== "draft" && row.status !== "submitted" && row.status !== "partially_received") throw new ConflictError("This supply order can no longer be cancelled.");
      const note = row.note ? `${row.note}\nCancellation: ${reason}` : `Cancellation: ${reason}`;
      await client.query(
        "UPDATE app.supplyorder SET status = 'cancelled', cancelledat = $2, updatedat = $2, note = $3, version = version + 1 WHERE id = $1",
        [key, updatedAt, note.slice(0, 1000)],
      );
      return findSupplyOrder(client, key);
    });
  }

  // -------------------------------------------------------------- deliveries

  async receiveDelivery(input: ReceiveDeliveryInput): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }> {
    try {
      return await this.db.transaction((client) => this.receiveDeliveryInTransaction(client, input));
    } catch (error) {
      const constraint = pgErrorCode(error) === "23505" ? pgConstraint(error) : undefined;
      const duplicateKey = constraint === "deliveryreceipt_idempotencykey_key";
      const duplicateReference = constraint === "deliveryreceipt_supplier_reference_uq";
      if (!duplicateKey && !duplicateReference && !(error instanceof ConflictError)) throw error;
      // A concurrent request with the same key may have committed first, which can also surface as a
      // duplicate delivery reference or a supply order that is no longer open: answer as a replay.
      const prior = await this.findDeliveryReceiptByIdempotencyKey(input.idempotencyKey);
      if (prior && prior.payloadFingerprint === input.payloadFingerprint) return { receipt: prior, replayed: true };
      if (duplicateKey) throw new ConflictError("The idempotency key was already used for a different delivery receipt.");
      if (duplicateReference) throw new ConflictError("A receipt already exists for this supplier delivery reference.");
      throw error;
    }
  }

  private async receiveDeliveryInTransaction(client: SqlClient, input: ReceiveDeliveryInput): Promise<{ readonly receipt: DeliveryReceipt; readonly replayed: boolean }> {
    const prior = await findReceipt(client, "idempotencykey", input.idempotencyKey);
    if (prior) {
      if (prior.payloadFingerprint !== input.payloadFingerprint) {
        throw new ConflictError("The idempotency key was already used for a different delivery receipt.");
      }
      return { receipt: prior, replayed: true };
    }
    if (!input.items.length) throw new ValidationError([{ field: "items", issue: "At least one received product is required." }]);

    let order: SupplyOrder | null = null;
    if (input.supplyOrderId) {
      const orderId = dbId(input.supplyOrderId);
      const locked = orderId ? await client.query("SELECT id FROM app.supplyorder WHERE id = $1 FOR UPDATE", [orderId]) : { rowCount: 0 };
      order = locked.rowCount ? await findSupplyOrder(client, orderId!) : null;
      if (!order) throw new NotFoundError("The supply order was not found.");
      if (order.status !== "submitted" && order.status !== "partially_received") {
        throw new ConflictError("The supply order is not open for receiving.");
      }
      if (input.supplierId && order.supplierId !== input.supplierId) {
        throw new ConflictError("The receipt supplier does not match the supply order supplier.");
      }
    }
    const supplierId = input.supplierId ?? order?.supplierId;
    if (supplierId) {
      const supplier = dbId(supplierId);
      // Goods already on order may still arrive after the supplier was deactivated.
      if (!supplier || !(await client.query("SELECT 1 FROM app.supplier WHERE id = $1 AND (active OR $2)", [supplier, order !== null])).rowCount) {
        throw new NotFoundError("The active supplier was not found.");
      }
      if (input.supplierDeliveryReference) {
        const duplicate = await client.query(
          "SELECT 1 FROM app.deliveryreceipt WHERE supplierid = $1 AND supplierdeliveryreference = $2",
          [supplier, input.supplierDeliveryReference],
        );
        if (duplicate.rowCount) throw new ConflictError("A receipt already exists for this supplier delivery reference.");
      }
    }

    const productIds = input.items.map((item) => dbId(item.productId));
    if (productIds.some((id) => id === null)) throw new NotFoundError("A received product was not found.");
    const products = await lockProducts(client, productIds as string[]);
    const plannedQuantities = new Map<string, number>();
    const orderReceived = new Map<string, number>();
    const lines = input.items.map((item, index) => {
      const product = products.get(item.productId);
      if (!product) throw new NotFoundError("A received product was not found.");
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Must be a positive whole number." }]);
      }
      const nextStock = (plannedQuantities.get(item.productId) ?? Number(product.stockquantity)) + item.quantity;
      if (!Number.isSafeInteger(nextStock)) throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Would exceed the supported stock quantity." }]);
      plannedQuantities.set(item.productId, nextStock);
      let supplyOrderItemId = item.supplyOrderItemId;
      if (order) {
        const orderItem = supplyOrderItemId
          ? order.items.find((candidate) => candidate.id === supplyOrderItemId)
          : order.items.find((candidate) => candidate.productId === item.productId
            && candidate.receivedQuantity + (orderReceived.get(candidate.id) ?? 0) < candidate.orderedQuantity);
        if (!orderItem || orderItem.productId !== item.productId) {
          throw new ConflictError("A received item does not match an open supply order line.");
        }
        const received = orderItem.receivedQuantity + (orderReceived.get(orderItem.id) ?? 0) + item.quantity;
        if (received > orderItem.orderedQuantity) throw new ConflictError("Received quantity exceeds the ordered quantity.");
        orderReceived.set(orderItem.id, (orderReceived.get(orderItem.id) ?? 0) + item.quantity);
        supplyOrderItemId = orderItem.id;
      } else if (supplyOrderItemId) {
        throw new ConflictError("A supply-order line cannot be supplied without its order.");
      }
      return { item, supplyOrderItemId, quantityAfter: nextStock, currency: String(product.currency) };
    });

    const inserted = await client.query(
      `INSERT INTO app.deliveryreceipt (supplierid, supplyorderid, supplierdeliveryreference, idempotencykey, payloadfingerprint, receivedbyemployeeid, receivedat, note)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [supplierId ?? null, input.supplyOrderId ?? null, input.supplierDeliveryReference ?? null, input.idempotencyKey, input.payloadFingerprint,
        requiredEmployeeId(input.receivedByEmployeeId), input.receivedAt, input.note ?? null],
    );
    const receiptId = String(inserted.rows[0]!.id);
    for (const line of lines) {
      await client.query(
        `INSERT INTO app.deliveryreceiptitem (receiptid, productid, supplyorderproductid, eansnapshot, productnamesnapshot, quantity, buyinpriceminorsnapshot, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [receiptId, line.item.productId, line.supplyOrderItemId ?? null, line.item.ean, line.item.productName, line.item.quantity, line.item.buyInPriceMinor, line.currency],
      );
      await client.query(
        `INSERT INTO app.stockmovement (productid, delta, quantityafter, reason, referenceid, actoremployeeid, occurredat)
         VALUES ($1, $2, $3, 'delivery_receipt', $4, $5, $6)`,
        [line.item.productId, line.item.quantity, line.quantityAfter, receiptId, requiredEmployeeId(input.receivedByEmployeeId), input.receivedAt],
      );
    }
    for (const [productId, quantityAfter] of plannedQuantities) {
      await client.query("UPDATE app.product SET stockquantity = $2, updatedat = $3, version = version + 1 WHERE id = $1", [productId, quantityAfter, input.receivedAt]);
    }
    if (order) {
      for (const [itemId, quantity] of orderReceived) {
        await client.query("UPDATE app.supplyorderproduct SET receivedquantity = receivedquantity + $2 WHERE id = $1", [itemId, quantity]);
      }
      const complete = order.items.every((item) => item.receivedQuantity + (orderReceived.get(item.id) ?? 0) === item.orderedQuantity);
      await client.query(
        `UPDATE app.supplyorder SET status = $2::varchar, receivedat = CASE WHEN $2::varchar = 'received' THEN $3::timestamptz ELSE receivedat END,
                updatedat = $3, version = version + 1 WHERE id = $1`,
        [order.id, complete ? "received" : "partially_received", input.receivedAt],
      );
    }
    return { receipt: (await findReceipt(client, "id", receiptId))!, replayed: false };
  }

  findDeliveryReceiptById(id: string): Promise<DeliveryReceipt | null> {
    const key = dbId(id);
    return key ? findReceipt(this.db.pool, "id", key) : Promise.resolve(null);
  }

  findDeliveryReceiptByIdempotencyKey(key: string): Promise<DeliveryReceipt | null> {
    return findReceipt(this.db.pool, "idempotencykey", key);
  }

  async listDeliveryReceipts(): Promise<readonly DeliveryReceipt[]> {
    const receipts = await this.db.query("SELECT * FROM app.deliveryreceipt ORDER BY receivedat DESC, id DESC");
    const items = await loadReceiptItems(this.db.pool, receipts.rows.map((row) => String(row.id)));
    return receipts.rows.map((row) => mapReceipt(row, items.get(String(row.id)) ?? []));
  }

  // ------------------------------------------------------------- sale events

  async reserveStock(input: StockReservationInput): Promise<readonly StockShortage[]> {
    const quantities = new Map<string, number>();
    for (const item of input.items) quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    return this.db.transaction(async (client) => {
      // The product locks make reservations and sales of the same product take turns.
      const products = await lockProducts(client, [...quantities.keys()].filter((id) => dbId(id)));
      const applied = await client.query("SELECT 1 FROM app.processedsaleevent WHERE saleid = $1 LIMIT 1", [input.saleId]);
      if (applied.rowCount) return [];

      const productIds = [...products.keys()];
      const held = await client.query(
        `SELECT productid, sum(quantity) AS quantity FROM app.stockreservation
          WHERE productid = ANY($1::bigint[]) AND saleid <> $2 AND expiresat > $3 GROUP BY productid`,
        [productIds, input.saleId, input.now],
      );
      const heldByOthers = new Map(held.rows.map((row: Row) => [String(row.productid), Number(row.quantity)]));
      const shortages: StockShortage[] = [];
      for (const [productId, quantity] of quantities) {
        const available = Math.max(0, Number(products.get(productId)?.stockquantity ?? 0) - (heldByOthers.get(productId) ?? 0));
        if (available < quantity) shortages.push({ productId, available });
      }
      if (shortages.length) return shortages;

      await client.query(
        "DELETE FROM app.stockreservation WHERE saleid = $1 OR (productid = ANY($2::bigint[]) AND expiresat <= $3)",
        [input.saleId, productIds, input.now],
      );
      for (const [productId, quantity] of quantities) {
        await client.query(
          "INSERT INTO app.stockreservation (saleid, productid, quantity, expiresat) VALUES ($1, $2, $3, $4)",
          [input.saleId, productId, quantity, input.expiresAt],
        );
      }
      return [];
    });
  }

  async releaseStock(saleId: string): Promise<void> {
    await this.db.transaction((client) => client.query("DELETE FROM app.stockreservation WHERE saleid = $1", [saleId]));
  }

  async heldQuantity(productId: string, now: string): Promise<number> {
    const key = dbId(productId);
    if (!key) return 0;
    const result = await this.db.query(
      "SELECT coalesce(sum(quantity), 0) AS held FROM app.stockreservation WHERE productid = $1 AND expiresat > $2",
      [key, now],
    );
    return Number(result.rows[0]!.held);
  }

  async applySaleCompleted(input: {
    readonly eventId: string;
    readonly saleId: string;
    readonly occurredAt: string;
    readonly items: readonly { readonly productId: string; readonly quantity: number }[];
  }): Promise<{ readonly replayed: boolean; readonly movements: readonly StockMovement[] }> {
    const fingerprint = sha256(JSON.stringify({ saleId: input.saleId, occurredAt: input.occurredAt, items: input.items }));
    return this.db.transaction(async (client) => {
      // Claim the event ID first. A concurrent duplicate blocks here until this transaction ends,
      // then finds the row and is answered as a replay: the stock is deducted exactly once.
      const claimed = await client.query(
        "INSERT INTO app.processedsaleevent (eventid, saleid, payloadfingerprint, appliedat) VALUES ($1, $2, $3, now()) ON CONFLICT (eventid) DO NOTHING",
        [input.eventId, input.saleId, fingerprint],
      );
      if (!claimed.rowCount) {
        const prior = await client.query("SELECT payloadfingerprint FROM app.processedsaleevent WHERE eventid = $1", [input.eventId]);
        if (prior.rows[0]?.payloadfingerprint !== fingerprint) throw new ConflictError("The event ID was already used for a different completed sale.");
        const movements = await client.query("SELECT * FROM app.stockmovement WHERE eventid = $1 ORDER BY id", [input.eventId]);
        return { replayed: true, movements: movements.rows.map(mapMovement) };
      }
      if (!input.items.length) throw new ValidationError([{ field: "items", issue: "A completed sale must contain at least one product." }]);
      const deductions = new Map<string, number>();
      for (const [index, item] of input.items.entries()) {
        if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
          throw new ValidationError([{ field: `items[${index}].quantity`, issue: "Must be a positive whole number." }]);
        }
        if (!dbId(item.productId)) throw new NotFoundError("A sold product was not found in Inventory.");
        deductions.set(item.productId, (deductions.get(item.productId) ?? 0) + item.quantity);
      }
      const products = await lockProducts(client, [...deductions.keys()]);
      for (const [productId, quantity] of deductions) {
        const product = products.get(productId);
        if (!product) throw new NotFoundError("A sold product was not found in Inventory.");
        if (Number(product.stockquantity) < quantity) throw new ConflictError("The completed sale would result in insufficient inventory stock.");
      }
      const movements: StockMovement[] = [];
      for (const [productId, quantity] of deductions) {
        const quantityAfter = Number(products.get(productId)!.stockquantity) - quantity;
        await client.query("UPDATE app.product SET stockquantity = $2, updatedat = $3, version = version + 1 WHERE id = $1", [productId, quantityAfter, input.occurredAt]);
        const movement = await client.query(
          `INSERT INTO app.stockmovement (productid, delta, quantityafter, reason, referenceid, eventid, occurredat)
           VALUES ($1, $2, $3, 'sale', $4, $5, $6) RETURNING *`,
          [productId, -quantity, quantityAfter, input.saleId, input.eventId, input.occurredAt],
        );
        movements.push(mapMovement(movement.rows[0]!));
      }
      await client.query("DELETE FROM app.stockreservation WHERE saleid = $1", [input.saleId]);
      await client.query("UPDATE app.processedsaleevent SET result = $2 WHERE eventid = $1", [input.eventId, JSON.stringify({ movementIds: movements.map((m) => m.id) })]);
      return { replayed: false, movements };
    });
  }
}

// ------------------------------------------------------------------ helpers

/** Inventory IDs are BIGINT identities; anything else cannot exist and is treated as not found. */
function dbId(id: string): string | null {
  return /^[1-9]\d{0,17}$/.test(id) ? id : null;
}

function requiredEmployeeId(id: string): string {
  const key = dbId(id);
  if (!key) throw new ValidationError([{ field: "employeeId", issue: "Must be a numeric employee ID." }]);
  return key;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Maps a unique-constraint violation to a 409 with a message per constraint. */
function uniqueConflict(messages: Readonly<Record<string, string>>) {
  return (error: unknown): never => {
    const constraint = pgConstraint(error);
    if (pgErrorCode(error) === "23505" && constraint && messages[constraint]) throw new ConflictError(messages[constraint]);
    throw error;
  };
}

/** Locks product rows in ascending ID order (a fixed lock order prevents deadlocks). */
async function lockProducts(client: Queryable, ids: readonly string[]): Promise<Map<string, Row>> {
  const unique = [...new Set(ids)].sort((left, right) => (BigInt(left) < BigInt(right) ? -1 : 1));
  const result = await client.query("SELECT * FROM app.product WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE", [unique]);
  return new Map(result.rows.map((row: Row) => [String(row.id), row]));
}

async function findProduct(client: Queryable, id: string): Promise<Product | null> {
  const result = await client.query(`SELECT ${PRODUCT_COLUMNS} FROM app.product p WHERE p.id = $1`, [id]);
  return result.rows[0] ? mapProduct(result.rows[0]) : null;
}

async function enqueueCatalogChange(client: Queryable, product: Product): Promise<void> {
  const event = toCatalogProductChangedEvent(randomUUID(), product);
  await client.query(
    "INSERT INTO app.catalogoutbox (eventid, productid, productversion, payload, createdat, availableat) VALUES ($1, $2, $3, $4, now(), now())",
    [event.eventId, product.id, product.version, JSON.stringify(event)],
  );
}

async function findSupplyOrder(client: Queryable, id: string): Promise<SupplyOrder | null> {
  const result = await client.query("SELECT * FROM app.supplyorder WHERE id = $1", [id]);
  if (!result.rows[0]) return null;
  const items = await loadOrderItems(client, [id]);
  return mapSupplyOrder(result.rows[0], items.get(id) ?? []);
}

async function loadOrderItems(client: Queryable, orderIds: readonly string[]): Promise<Map<string, SupplyOrderItem[]>> {
  const grouped = new Map<string, SupplyOrderItem[]>();
  if (!orderIds.length) return grouped;
  const result = await client.query("SELECT * FROM app.supplyorderproduct WHERE supplyorderid = ANY($1::bigint[]) ORDER BY id", [orderIds]);
  for (const row of result.rows as Row[]) {
    const item: SupplyOrderItem = {
      id: String(row.id),
      supplyOrderId: String(row.supplyorderid),
      productId: String(row.productid),
      productNameSnapshot: String(row.productnamesnapshot),
      orderedQuantity: Number(row.orderedquantity),
      receivedQuantity: Number(row.receivedquantity),
      unitBuyInPriceMinorSnapshot: Number(row.unitbuyinpriceminorsnapshot),
      currency: String(row.currency),
    };
    grouped.set(item.supplyOrderId, [...(grouped.get(item.supplyOrderId) ?? []), item]);
  }
  return grouped;
}

async function findReceipt(client: Queryable, column: "id" | "idempotencykey", value: string): Promise<DeliveryReceipt | null> {
  const result = await client.query(`SELECT * FROM app.deliveryreceipt WHERE ${column} = $1`, [value]);
  if (!result.rows[0]) return null;
  const id = String(result.rows[0].id);
  const items = await loadReceiptItems(client, [id]);
  return mapReceipt(result.rows[0], items.get(id) ?? []);
}

async function loadReceiptItems(client: Queryable, receiptIds: readonly string[]): Promise<Map<string, DeliveryReceiptItem[]>> {
  const grouped = new Map<string, DeliveryReceiptItem[]>();
  if (!receiptIds.length) return grouped;
  const result = await client.query("SELECT * FROM app.deliveryreceiptitem WHERE receiptid = ANY($1::bigint[]) ORDER BY id", [receiptIds]);
  for (const row of result.rows as Row[]) {
    const item: DeliveryReceiptItem = {
      id: String(row.id),
      receiptId: String(row.receiptid),
      productId: String(row.productid),
      eanSnapshot: String(row.eansnapshot),
      productNameSnapshot: String(row.productnamesnapshot),
      ...(row.supplyorderproductid != null ? { supplyOrderItemId: String(row.supplyorderproductid) } : {}),
      quantity: Number(row.quantity),
      buyInPriceMinorSnapshot: Number(row.buyinpriceminorsnapshot),
      currency: String(row.currency),
    };
    grouped.set(item.receiptId, [...(grouped.get(item.receiptId) ?? []), item]);
  }
  return grouped;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function optional<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return value === null || value === undefined ? {} : ({ [key]: String(value) } as Record<K, string>);
}

function mapProduct(row: Row): Product {
  return {
    id: String(row.id),
    name: String(row.name),
    ean: String(row.ean),
    active: Boolean(row.active),
    pricing: calculatePricing(Number(row.buyinpriceminor), Number(row.salepriceminor), String(row.currency), iso(row.pricingupdatedat)),
    stockQuantity: Number(row.stockquantity),
    reorderLevel: row.reorderlevel === null ? null : Number(row.reorderlevel),
    locationIds: (row.locationids as string[] | null) ?? [],
    createdAt: iso(row.createdat),
    updatedAt: iso(row.updatedat),
    version: Number(row.version),
  };
}

function mapAdjustment(row: Row): StockAdjustment {
  return {
    id: String(row.referenceid),
    productId: String(row.productid),
    delta: Number(row.delta),
    quantityAfter: Number(row.quantityafter),
    reason: row.reason as StockAdjustment["reason"],
    employeeId: String(row.actoremployeeid),
    idempotencyKey: String(row.idempotencykey),
    ...optional("note", row.note),
    occurredAt: iso(row.occurredat),
  };
}

function mapMovement(row: Row): StockMovement {
  return {
    id: String(row.id),
    productId: String(row.productid),
    delta: Number(row.delta),
    quantityAfter: Number(row.quantityafter),
    reason: row.reason as StockMovement["reason"],
    referenceId: String(row.referenceid),
    ...optional("eventId", row.eventid),
    ...optional("employeeId", row.actoremployeeid),
    occurredAt: iso(row.occurredat),
  };
}

function mapLocation(row: Row): StorageLocation {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    ...optional("description", row.description),
    active: Boolean(row.active),
    createdAt: iso(row.createdat),
    updatedAt: iso(row.updatedat),
  };
}

function mapSupplier(row: Row): Supplier {
  return {
    id: String(row.id),
    name: String(row.name),
    ...optional("externalReference", row.externalreference),
    ...optional("contact", row.contact),
    ...optional("email", row.email),
    ...optional("phone", row.phone),
    ...optional("address", row.address),
    active: Boolean(row.active),
    createdAt: iso(row.createdat),
    updatedAt: iso(row.updatedat),
  };
}

function mapSupplyOrder(row: Row, items: readonly SupplyOrderItem[]): SupplyOrder {
  return {
    id: String(row.id),
    supplierId: String(row.supplierid),
    status: row.status as SupplyOrder["status"],
    items,
    createdByEmployeeId: String(row.createdbyemployeeid),
    createdAt: iso(row.createdat),
    updatedAt: iso(row.updatedat),
    ...(row.expectedat ? { expectedAt: iso(row.expectedat) } : {}),
    ...(row.submittedat ? { submittedAt: iso(row.submittedat) } : {}),
    ...(row.receivedat ? { receivedAt: iso(row.receivedat) } : {}),
    ...(row.cancelledat ? { cancelledAt: iso(row.cancelledat) } : {}),
    ...optional("note", row.note),
    version: Number(row.version),
  };
}

function mapReceipt(row: Row, items: readonly DeliveryReceiptItem[]): DeliveryReceipt {
  return {
    id: String(row.id),
    ...optional("supplierId", row.supplierid),
    ...optional("supplyOrderId", row.supplyorderid),
    ...optional("supplierDeliveryReference", row.supplierdeliveryreference),
    idempotencyKey: String(row.idempotencykey),
    payloadFingerprint: String(row.payloadfingerprint),
    items,
    receivedByEmployeeId: String(row.receivedbyemployeeid),
    receivedAt: iso(row.receivedat),
    ...optional("note", row.note),
  };
}
