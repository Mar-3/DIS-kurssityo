import { OrderNotFoundError, PaymentNotFoundError, SaleNotCompletedError } from "../domain/errors.js";
import type { CustomerOrder, Id, Payment, Receipt, SaleCompletedEvent } from "../domain/models.js";
import type {
  Clock,
  IdGenerator,
  OrderRepository,
  OutboxRepository,
  PaymentRepository,
  ReceiptRepository,
} from "./ports.js";

export class SaleCompletionService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly receipts: ReceiptRepository,
    private readonly outbox: OutboxRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
  ) {}

  async complete(orderId: Id, paymentId: Id): Promise<Receipt> {
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    const payment = await this.payments.findById(paymentId);
    if (!payment || payment.orderId !== orderId) throw new PaymentNotFoundError(paymentId);
    if (payment.status !== "succeeded") throw new SaleNotCompletedError(orderId);

    const existing = await this.receipts.findByOrderId(orderId);
    const now = this.clock.now().toISOString();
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
      completedAt: now,
    };
    const event: SaleCompletedEvent = {
      id: `sale-completed-${order.id}`,
      type: "sales.sale-completed",
      version: 1,
      occurredAt: now,
      orderId,
      lines: order.items.map((item) => ({ ean: item.productEan, quantity: item.quantity })),
    };

    if (!existing) await this.receipts.create(receipt);
    await this.outbox.append(event);
    await this.orders.save(completedOrder);
    return cloneReceipt(receipt);
  }
}

function cloneReceipt(receipt: Receipt): Receipt {
  return { ...receipt, items: receipt.items.map((item) => ({ ...item })) };
}
