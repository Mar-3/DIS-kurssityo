import {
  IdempotencyConflictError,
  InsufficientCashError,
  OrderNotFoundError,
  OrderNotPayableError,
  PaymentProviderUnavailableError,
  PaymentAlreadyFinalError,
  PaymentInProgressError,
  PaymentNotFoundError,
} from "../domain/errors.js";
import { assertValidPrice } from "../domain/money.js";
import type { Id, Payment, PaymentStatus, Receipt } from "../domain/models.js";
import type { CardPaymentProvider, Clock, IdGenerator, OrderRepository, PaymentRepository } from "./ports.js";
import { SaleCompletionService } from "./sale-completion.service.js";
import { StockHold } from "./stock-hold.js";

export class PaymentService {
  constructor(
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly ids: IdGenerator,
    private readonly clock: Clock,
    private readonly completion: SaleCompletionService,
    private readonly cardProvider?: CardPaymentProvider,
    private readonly stock: StockHold = new StockHold(),
  ) {}

  async confirmCash(
    orderId: Id,
    amountReceivedMinor: number,
    idempotencyKey: string,
  ): Promise<{ payment: Payment; receipt: Receipt }> {
    assertValidPrice(amountReceivedMinor);
    await this.renewStockHold(orderId, idempotencyKey);
    const { payment, sale } = await this.completion.atomically(orderId, async (repositories) => {
      const order = await repositories.orders.findById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      const fingerprint = JSON.stringify({ orderId, method: "cash", amountReceivedMinor });
      const prior = await repositories.payments.findByIdempotencyKey(order.employeeId, idempotencyKey);
      if (prior) {
        if (prior.requestFingerprint !== fingerprint) throw new IdempotencyConflictError(idempotencyKey);
        if (prior.status !== "succeeded") throw new OrderNotPayableError(orderId);
        return { payment: prior, sale: await this.completion.record(repositories, order, prior) };
      }
      if (order.status !== "pending_payment") throw new OrderNotPayableError(orderId);
      if (amountReceivedMinor < order.totalMinor) {
        throw new InsufficientCashError(amountReceivedMinor, order.totalMinor);
      }
      await requireNoOtherPayment(repositories.payments, orderId);

      const now = this.clock.now().toISOString();
      // TODO(S-21): Record drawer cash-in/cash-out, shift closeout, and discrepancies
      // separately from the net sale amount.
      const created: Payment = {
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
      await repositories.payments.create(created);
      return { payment: created, sale: await this.completion.record(repositories, order, created) };
    });
    await this.completion.deliver(sale.event);
    return { payment: { ...payment }, receipt: sale.receipt };
  }

  /**
   * The attempt is saved before the provider is called, so no other payment can start for the
   * order meanwhile. If the provider call fails, a retry with the same key resumes the attempt.
   */
  async beginCard(orderId: Id, idempotencyKey: string): Promise<Payment> {
    const provider = this.cardProvider;
    if (!provider) throw new PaymentProviderUnavailableError();
    await this.renewStockHold(orderId, idempotencyKey);
    const attempt = await this.completion.atomically(orderId, async (repositories) => {
      const order = await repositories.orders.findById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      const fingerprint = JSON.stringify({ orderId, method: "card" });
      const prior = await repositories.payments.findByIdempotencyKey(order.employeeId, idempotencyKey);
      if (prior) {
        if (prior.requestFingerprint !== fingerprint) throw new IdempotencyConflictError(idempotencyKey);
        const sale = prior.status === "succeeded" ? await this.completion.record(repositories, order, prior) : undefined;
        return { payment: prior, sale };
      }
      if (order.status !== "pending_payment") throw new OrderNotPayableError(orderId);
      await requireNoOtherPayment(repositories.payments, orderId);

      const now = this.clock.now().toISOString();
      const created: Payment = {
        id: this.ids.nextId(),
        orderId,
        method: "card",
        status: "pending",
        amountMinor: order.totalMinor,
        currency: order.currency,
        idempotencyScope: order.employeeId,
        idempotencyKey,
        requestFingerprint: fingerprint,
        createdAt: now,
        updatedAt: now,
      };
      await repositories.payments.create(created);
      return { payment: created, sale: undefined };
    });
    if (attempt.sale) await this.completion.deliver(attempt.sale.event);
    if (attempt.payment.providerReference || isFinal(attempt.payment.status)) return { ...attempt.payment };

    const result = await provider.initiate({
      orderId,
      amountMinor: attempt.payment.amountMinor,
      currency: attempt.payment.currency,
      idempotencyKey,
    });
    return this.updateCardPayment(orderId, attempt.payment.id, (current) => {
      // A concurrent retry or an early provider outcome may already have updated the attempt.
      if (current.providerReference) return current;
      return {
        ...current,
        providerReference: result.providerReference,
        ...(isFinal(current.status) ? {} : { status: result.status, updatedAt: this.clock.now().toISOString() }),
      };
    });
  }

  async applyCardOutcome(paymentId: Id, status: Extract<PaymentStatus, "processing" | "succeeded" | "failed" | "cancelled">): Promise<Payment> {
    const payment = await this.payments.findById(paymentId);
    if (!payment) throw new PaymentNotFoundError(paymentId);
    if (payment.method !== "card") throw new Error("Only card payments accept provider outcomes.");
    return this.updateCardPayment(payment.orderId, paymentId, (current) => {
      if (current.status === status) return current;
      if (isFinal(current.status)) throw new PaymentAlreadyFinalError(current.orderId);
      return { ...current, status, updatedAt: this.clock.now().toISOString() };
    });
  }

  /** A hold may have expired since checkout, so a new payment needs its stock again. Retries of a recorded payment do not. */
  private async renewStockHold(orderId: Id, idempotencyKey: string): Promise<void> {
    const order = await this.orders.findById(orderId);
    if (order?.status !== "pending_payment") return;
    if (await this.payments.findByIdempotencyKey(order.employeeId, idempotencyKey)) return;
    await this.stock.hold(orderId, order.items);
  }

  /** Applies a change to the latest payment under the order lock, and completes the sale if it succeeded. */
  private async updateCardPayment(orderId: Id, paymentId: Id, change: (current: Payment) => Payment): Promise<Payment> {
    const { payment, sale } = await this.completion.atomically(orderId, async (repositories) => {
      const current = await repositories.payments.findById(paymentId);
      if (!current) throw new PaymentNotFoundError(paymentId);
      const updated = change(current);
      if (updated.status !== "succeeded") {
        if (updated !== current) await repositories.payments.save(updated);
        return { payment: updated, sale: undefined };
      }
      const others = (await repositories.payments.findByOrderId(orderId)).filter((other) => other.id !== paymentId);
      if (others.some((other) => other.status === "succeeded")) throw new PaymentAlreadyFinalError(orderId);
      if (updated !== current) await repositories.payments.save(updated);
      const order = await repositories.orders.findById(orderId);
      if (!order) throw new OrderNotFoundError(orderId);
      return { payment: updated, sale: await this.completion.record(repositories, order, updated) };
    });
    if (sale) await this.completion.deliver(sale.event);
    return { ...payment };
  }
}

function isFinal(status: PaymentStatus): boolean {
  return status !== "pending" && status !== "processing";
}

/** An order takes one payment: a finished one blocks others, and so does a card payment still in progress. */
async function requireNoOtherPayment(payments: PaymentRepository, orderId: Id): Promise<void> {
  const existing = await payments.findByOrderId(orderId);
  if (existing.some((payment) => payment.status === "succeeded")) throw new PaymentAlreadyFinalError(orderId);
  if (existing.some((payment) => !isFinal(payment.status))) throw new PaymentInProgressError(orderId);
}
