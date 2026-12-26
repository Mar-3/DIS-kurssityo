import { clientExecutor, type PostgresDatabase } from "../../../../shared/database/postgres.js";
import type { SaleRepositories, SaleTransaction } from "../../application/ports.js";
import type { Id } from "../../domain/models.js";
import { PostgresOrderRepository } from "./order.repository.js";
import { PostgresOutboxRepository } from "./outbox.repository.js";
import { PostgresPaymentRepository } from "./payment.repository.js";
import { PostgresReceiptRepository } from "./receipt.repository.js";
import { isUuid } from "./uuid.js";

/** One Sales transaction per unit of work. The order row is always locked first, so payments for it serialize. */
export class PostgresSaleTransaction implements SaleTransaction {
  constructor(private readonly db: PostgresDatabase) {}

  run<T>(orderId: Id, work: (repositories: SaleRepositories) => Promise<T>): Promise<T> {
    return this.db.transaction(async (client) => {
      if (isUuid(orderId)) await client.query("SELECT 1 FROM app.customerorder WHERE id = $1 FOR UPDATE", [orderId]);
      const db = clientExecutor(client);
      return work({
        orders: new PostgresOrderRepository(db),
        payments: new PostgresPaymentRepository(db),
        receipts: new PostgresReceiptRepository(db),
        outbox: new PostgresOutboxRepository(db),
      });
    });
  }
}
