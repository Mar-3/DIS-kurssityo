import { OrderNotFoundError, ReceiptNotFoundError, SaleNotCompletedError } from "../domain/errors.js";
import type { Id, Receipt } from "../domain/models.js";
import type { OrderRepository, ReceiptRepository } from "./ports.js";

export class ReceiptService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly receipts: ReceiptRepository,
  ) {}

  async list(): Promise<Receipt[]> {
    return (await this.receipts.list?.()) ?? [];
  }

  async getByOrderId(orderId: Id): Promise<Receipt> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    if (order.status !== "completed") throw new SaleNotCompletedError(orderId);
    const receipt = await this.receipts.findByOrderId(orderId);
    if (!receipt) throw new ReceiptNotFoundError(orderId);
    return { ...receipt, items: receipt.items.map((item) => ({ ...item })) };
  }
}
