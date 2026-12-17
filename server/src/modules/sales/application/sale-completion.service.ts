import { OrderNotFoundError, PaymentNotFoundError, SaleNotCompletedError } from "../domain/errors.js";
import type { CustomerOrder, Id, Payment, Receipt, SaleCompletedEvent } from "../domain/models.js";
import type {
  Clock,
  IdGenerator,
  OrderRepository,
  OutboxRepository,
  PaymentRepository,
  ReceiptRepository,
  InventorySalesPort,
} from "./ports.js";

export class SaleCompletionService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly receipts: ReceiptRepository,
    private readonly outbox: OutboxRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly inventory?: InventorySalesPort,
  ) {}

  async complete(orderId: Id, paymentId: Id): Promise<Receipt> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    const payment = await this.payments.findById(paymentId);
    if (!payment || payment.orderId !== orderId) throw new PaymentNotFoundError(paymentId);
    if (payment.status !== "succeeded") throw new SaleNotCompletedError(orderId);

    const existing = await this.receipts.findByOrderId(orderId);
    const now = this.clock.now().toISOString();
    const completedAt = order.completedAt ?? now;
    const receipt: Receipt = existing ?? {
      id: this.ids.nextId(),
      orderId,
      paymentId,
      receiptNumber: `R-${this.ids.nextId()}`,
      issuedAt: now,
      customerId: order.customerId,
      employeeId: order.employeeId,
      currency: order.currency,
      items: order.items.map((item) => ({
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

    if (!existing) await this.receipts.create(receipt);
    await this.outbox.append(event);
    await this.orders.save(completedOrder);
    // TODO: Inventory can fail after payment and completion are saved. Add durable outbox retries and a pending/reconciliation path for undeducted stock.
    await this.inventory?.publish(event);
    return cloneReceipt(receipt);
  }
}

function cloneReceipt(receipt: Receipt): Receipt {
  return { ...receipt, items: receipt.items.map((item) => ({ ...item })) };
}
