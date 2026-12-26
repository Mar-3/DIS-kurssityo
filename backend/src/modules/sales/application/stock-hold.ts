import { InsufficientStockError } from "../domain/errors.js";
import type { Id } from "../domain/models.js";
import type { OrderRepository, OutboxRepository, StockReservationPort } from "./ports.js";

export interface StockHoldLine {
  readonly productId: Id;
  readonly productName: string;
  readonly quantity: number;
}

/** Sales' use of Inventory reservations. If Inventory is unreachable the sale continues without a hold, as the design requires. */
export class StockHold {
  constructor(
    private readonly reservations?: StockReservationPort,
    private readonly outbox?: Pick<OutboxRepository, "listUndelivered">,
    private readonly orders?: Pick<OrderRepository, "findAwaitingCard">,
  ) {}

  async hold(orderId: Id, lines: readonly StockHoldLine[]): Promise<void> {
    const request = lines.map(({ productId, quantity }) => ({ productId, quantity }));
    const shortages = await this.reserve(orderId, request).catch(() => undefined);
    if (!shortages?.length) return;
    throw new InsufficientStockError(shortages.map(({ productId, available }) => ({
      productName: lines.find((line) => line.productId === productId)?.productName ?? productId,
      available,
    })));
  }

  private async reserve(orderId: Id, request: ReadonlyArray<{ productId: Id; quantity: number }>) {
    if (!this.reservations) return undefined;
    // Others come first if their hold may have run out: orders whose card may still be charged, and paid
    // sales Inventory has not deducted yet. Read in this order, an order paid in between is not missed.
    const awaitingCard = (await this.orders?.findAwaitingCard(request.map(({ productId }) => productId), 100)) ?? [];
    const undelivered = (await this.outbox?.listUndelivered(100)) ?? [];
    for (const sale of undelivered) await this.reservations.reserve(sale.saleId, sale.items);
    for (const order of awaitingCard) await this.reservations.reserve(order.orderId, order.items);
    return this.reservations.reserve(orderId, request);
  }

  /** Best effort: a hold that cannot be released expires by itself. */
  async release(orderId: Id): Promise<void> {
    await this.reservations?.release(orderId).catch(() => undefined);
  }
}
