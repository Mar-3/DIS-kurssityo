import {
  IdempotencyConflictError,
  InsufficientCashError,
  OrderNotFoundError,
  OrderNotPayableError,
  PaymentProviderUnavailableError,
  PaymentAlreadyFinalError,
  PaymentNotFoundError,
} from "../domain/errors.js";
import { assertValidPrice } from "../domain/money.js";
import type { CustomerOrder, Id, Payment, PaymentStatus, Receipt } from "../domain/models.js";
import type { CardPaymentProvider, Clock, IdGenerator, OrderRepository, PaymentRepository } from "./ports.js";
import { SaleCompletionService } from "./sale-completion.service.js";

export class PaymentService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly completion: SaleCompletionService,
    private readonly cardProvider?: CardPaymentProvider,
  ) {}

  async confirmCash(
    orderId: Id,
    amountReceivedMinor: number,
    idempotencyKey: string,
  ): Promise<{ payment: Payment; receipt: Receipt }> {
    assertValidPrice(amountReceivedMinor);
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    const fingerprint = JSON.stringify({ orderId, method: "cash", amountReceivedMinor });
    const prior = await this.payments.findByIdempotencyKey(order.employeeId, idempotencyKey);
    if (prior) {
      if (prior.requestFingerprint !== fingerprint) throw new IdempotencyConflictError(idempotencyKey);
      if (prior.status !== "succeeded") throw new OrderNotPayableError(orderId);
      const receipt = await this.completion.complete(orderId, prior.id);
      return { payment: prior, receipt };
    }
    if (order.status !== "pending_payment") throw new OrderNotPayableError(orderId);
    if (amountReceivedMinor < order.totalMinor) {
      throw new InsufficientCashError(amountReceivedMinor, order.totalMinor);
    }
    if (await this.hasSuccessfulPayment(orderId)) throw new PaymentAlreadyFinalError(orderId);

    const now = this.clock.now().toISOString();
    // TODO(S-21): Persist tender and change in the Sales schema and record drawer cash-in/cash-out,
    // shift closeout, and discrepancies separately from the net sale amount.
    const payment: Payment = {
      id: this.ids.nextId(),
      orderId,
      method: "cash",
      status: "succeeded",
      amountMinor: order.totalMinor,
      currency: order.currency,
      amountReceivedMinor,
      changeMinor: amountReceivedMinor - order.totalMinor,
      idempotencyScope: order.employeeId,
      idempotencyKey,
      requestFingerprint: fingerprint,
      createdAt: now,
      updatedAt: now,
    };
    await this.payments.create(payment);
    await this.orders.save({ ...order, status: "paid", paidAt: now });
    const receipt = await this.completion.complete(orderId, payment.id);
    return { payment: { ...payment }, receipt };
  }

  async beginCard(orderId: Id, idempotencyKey: string): Promise<Payment> {
    if (!this.cardProvider) throw new PaymentProviderUnavailableError();
    const order = await this.orders.findById(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    const fingerprint = JSON.stringify({ orderId, method: "card" });
    const prior = await this.payments.findByIdempotencyKey(order.employeeId, idempotencyKey);
    if (prior) {
      if (prior.requestFingerprint !== fingerprint) throw new IdempotencyConflictError(idempotencyKey);
      return prior;
    }
    if (order.status !== "pending_payment") throw new OrderNotPayableError(orderId);
    if (await this.hasSuccessfulPayment(orderId)) throw new PaymentAlreadyFinalError(orderId);

    const result = await this.cardProvider.initiate({
      orderId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      idempotencyKey,
    });
    const now = this.clock.now().toISOString();
    const payment: Payment = {
      id: this.ids.nextId(),
      orderId,
      method: "card",
      status: result.status,
      amountMinor: order.totalMinor,
      currency: order.currency,
      providerReference: result.providerReference,
      idempotencyScope: order.employeeId,
      idempotencyKey,
      requestFingerprint: fingerprint,
      createdAt: now,
      updatedAt: now,
    };
    await this.payments.create(payment);
    if (result.status === "succeeded") {
      await this.orders.save({ ...order, status: "paid", paidAt: now });
      await this.completion.complete(orderId, payment.id);
    }
    return { ...payment };
  }

  async applyCardOutcome(paymentId: Id, status: Extract<PaymentStatus, "processing" | "succeeded" | "failed" | "cancelled">): Promise<Payment> {
    const payment = await this.payments.findById(paymentId);
    if (!payment) throw new PaymentNotFoundError(paymentId);
    if (payment.method !== "card") throw new Error("Only card payments accept provider outcomes.");
    if (payment.status === "succeeded" || payment.status === "failed" || payment.status === "cancelled") {
      if (payment.status === status) {
        if (status === "succeeded") await this.completion.complete(payment.orderId, payment.id);
        return payment;
      }
      throw new PaymentAlreadyFinalError(payment.orderId);
    }
    const updated: Payment = { ...payment, status, updatedAt: this.clock.now().toISOString() };
    await this.payments.save(updated);
    if (status === "succeeded") {
      const order = await this.orders.findById(payment.orderId);
      if (!order) throw new OrderNotFoundError(payment.orderId);
      await this.orders.save({ ...order, status: "paid", paidAt: updated.updatedAt });
      await this.completion.complete(order.id, payment.id);
    }
    return updated;
  }

  private async hasSuccessfulPayment(orderId: Id): Promise<boolean> {
    const payments = await this.payments.findByOrderId(orderId);
    return payments.some((payment) => payment.status === "succeeded");
  }
}
