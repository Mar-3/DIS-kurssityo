import { SaleNotCompletedError } from "../domain/errors.js";
import type { CustomerOrder, Id, Payment, Receipt, SaleCompletedEvent } from "../domain/models.js";
import type {
  Clock,
  IdGenerator,
  OrderRepository,
  OutboxRepository,
  PaymentRepository,
  ReceiptRepository,
  InventorySalesPort,
  SaleRepositories,
  SaleTransaction,
} from "./ports.js";

export interface CompletedSale {
  readonly receipt: Receipt;
  readonly event: SaleCompletedEvent;
}

export class SaleCompletionService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly receipts: ReceiptRepository,
    private readonly outbox: OutboxRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly inventory?: InventorySalesPort,
    private readonly transaction?: SaleTransaction,
  ) {}

  /** Runs work in one Sales transaction that holds the order lock. Never call other modules or providers inside it. */
  atomically<T>(orderId: Id, work: (repositories: SaleRepositories) => Promise<T>): Promise<T> {
    if (this.transaction) return this.transaction.run(orderId, work);
    return work({ orders: this.orders, payments: this.payments, receipts: this.receipts, outbox: this.outbox });
  }

  /** Writes the receipt, outbox event and completed order. Call inside atomically(); repeating it is harmless. */
  async record(repositories: SaleRepositories, order: CustomerOrder, payment: Payment): Promise<CompletedSale> {
    if (payment.status !== "succeeded") throw new SaleNotCompletedError(order.id);

    const existing = await repositories.receipts.findByOrderId(order.id);
    const now = this.clock.now().toISOString();
    const completedAt = order.completedAt ?? now;
    const receipt: Receipt = existing ?? {
      id: this.ids.nextId(),
      orderId: order.id,
      paymentId: payment.id,
      receiptNumber: `R-${this.ids.nextId()}`,
      issuedAt: now,
      customerId: order.customerId,
      employeeId: order.employeeId,
      currency: order.currency,
      items: order.items.map((item) => ({
        productId: item.productId,
        productEan: item.productEan,
        productName: item.productName,
        quantity: item.quantity,
        unitPriceMinor: item.unitPriceMinor,
        lineTotalMinor: item.lineTotalMinor,
      })),
      totalMinor: order.totalMinor,
      paymentMethod: payment.method,
    };
    const completedOrder: CustomerOrder = {
      ...order,
      status: "completed",
      paidAt: order.paidAt ?? payment.updatedAt,
      completedAt,
    };
    const event: SaleCompletedEvent = {
      eventId: `sale-completed-${order.id}`,
      schemaVersion: 1,
      saleId: order.id,
      occurredAt: completedAt,
      items: order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
    };

    if (!existing) await repositories.receipts.create(receipt);
    await repositories.outbox.append(event);
    await repositories.orders.save(completedOrder);
    return { receipt: cloneReceipt(receipt), event };
  }

  /**
   * Sends a committed sale to Inventory straight away. The sale is already final, so a
   * failure is not reported to the cashier: the event stays in the outbox for SalesOutboxDispatcher.
   */
  async deliver(event: SaleCompletedEvent): Promise<void> {
    if (!this.inventory) return;
    try {
      await this.inventory.publish(event);
      await this.outbox.markDelivered(event.eventId);
    } catch {
      // Retried from the outbox.
    }
  }
}

function cloneReceipt(receipt: Receipt): Receipt {
  return { ...receipt, items: receipt.items.map((item) => ({ ...item })) };
}
