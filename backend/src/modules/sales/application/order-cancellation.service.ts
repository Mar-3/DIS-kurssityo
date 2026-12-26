import {
  OrderNotCancellableError,
  OrderNotFoundError,
  PaymentAlreadyFinalError,
  PaymentInProgressError,
  SalesError,
} from "../domain/errors.js";
import type { CustomerOrder, Id } from "../domain/models.js";
import type { Clock, OrderRepository, SaleTransaction } from "./ports.js";
import { StockHold } from "./stock-hold.js";

/** An unpaid order outlives its cart (8 h), so a slow sale is never cancelled mid-shift. */
const UNPAID_ORDER_TTL_MS = 24 * 60 * 60 * 1000;

export class OrderCancellationService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly transaction: SaleTransaction,
    private readonly clock: Clock,
    private readonly stock: StockHold = new StockHold(),
  ) {}

  /** Cancels an unpaid order. Runs under the order lock, so it can never overlap a payment of the same order. */
  async cancel(orderId: Id): Promise<CustomerOrder> {
    const cancelled = await this.transaction.run(orderId, async (repositories) => {
      const order = await repositories.orders.findById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      if (order.status === "cancelled") return order;
      if (order.status !== "pending_payment") throw new OrderNotCancellableError(orderId);
      const payments = await repositories.payments.findByOrderId(orderId);
      if (payments.some((payment) => payment.status === "succeeded")) throw new PaymentAlreadyFinalError(orderId);
      // The card may still be charged, so the payment has to be settled first.
      if (payments.some((payment) => payment.status === "pending" || payment.status === "processing")) {
        throw new PaymentInProgressError(orderId);
      }
      const updated: CustomerOrder = { ...order, status: "cancelled" };
      await repositories.orders.save(updated);
      return updated;
    });
    // After the commit: the order can no longer be paid, so its stock is free for others.
    await this.stock.release(orderId);
    return cancelled;
  }

  /** Cancels orders left unpaid for a day and returns how many. Orders with a card payment in progress are kept. */
  async expireUnpaid(limit = 100): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - UNPAID_ORDER_TTL_MS).toISOString();
    let expired = 0;
    for (const orderId of await this.orders.findUnpaidCreatedBefore(cutoff, limit)) {
      try {
        await this.cancel(orderId);
        expired += 1;
      } catch (error) {
        // Paid, or a payment started, since the list was read.
        if (!(error instanceof SalesError)) throw error;
      }
    }
    return expired;
  }
}
