import { InsufficientStockError } from "../domain/errors.js";
import type { Id } from "../domain/models.js";
import type { OutboxRepository, StockReservationPort } from "./ports.js";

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
    // Paid sales come first: one that Inventory has not deducted yet may have outlived its own hold.
    for (const sale of (await this.outbox?.listUndelivered(100)) ?? []) {
      await this.reservations.reserve(sale.saleId, sale.items);
    }
    return this.reservations.reserve(orderId, request);
  }

  /** Best effort: a hold that cannot be released expires by itself. */
  async release(orderId: Id): Promise<void> {
    await this.reservations?.release(orderId).catch(() => undefined);
  }
}
