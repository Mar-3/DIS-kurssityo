import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import { createSalesModule, type SalesModuleOptions } from "./composition.js";
import { auditAs, recordSalesAudit } from "./http/audit.js";
import { registerSalesRoutes, salesRequestErrorHandler } from "./http/sales.routes.js";
import type { SalesRouteGuards } from "./http/sales.routes.js";
import { salesPermissions } from "./permissions.js";

export * from "./application/cart.service.js";
export * from "./application/checkout.service.js";
export * from "./application/order-cancellation.service.js";
export * from "./application/payment.service.js";
export * from "./application/ports.js";
export * from "./application/product-lookup.service.js";
export * from "./application/receipt.service.js";
export * from "./application/sale-completion.service.js";
export * from "./application/sales-outbox.dispatcher.js";
export * from "./composition.js";
export * from "./domain/ean.js";
export * from "./domain/errors.js";
export * from "./domain/models.js";
export * from "./domain/money.js";
export * from "./http/sales.routes.js";
export * from "./infrastructure/memory/fixtures.js";
export * from "./infrastructure/memory/memory-repositories.js";
export * from "./infrastructure/postgres/index.js";
export * from "./permissions.js";

/** Composes Sales-owned services and routes with shared app middleware contracts. */
export function createSalesRouter(
  context: ModuleContext,
  options: SalesModuleOptions = {},
  sales: ReturnType<typeof createSalesModule> = createSalesModule(options),
): Router {
  const router = Router();
  const guards: SalesRouteGuards = {
    productRead: [context.authenticate, context.requirePermissions([salesPermissions.productRead])],
    cartManage: [context.authenticate, context.requirePermissions([salesPermissions.cartManage])],
    orderCreate: [context.authenticate, context.requirePermissions([salesPermissions.orderCreate])],
    orderRead: [context.authenticate, context.requirePermissions([salesPermissions.orderRead])],
    cashPayment: [context.authenticate, context.requirePermissions([salesPermissions.cashPaymentConfirm])],
    cardPayment: [context.authenticate, context.requirePermissions([salesPermissions.cardPaymentInitiate])],
    receiptRead: [context.authenticate, context.requirePermissions([salesPermissions.receiptRead])],
  };

  if (options.auditRecorder) router.use(recordSalesAudit(context, options.auditRecorder));
  registerSalesRoutes(router, sales, (request) => request.auth?.employeeId ?? null, guards);
  if (context.config.environment === "development") {
    // Development only: stands in for the card provider's callback, so a pending card
    // payment can be settled from the test UI. Never mounted in production.
    router.post("/dev/card-payments/:paymentId/outcome", ...guards.cardPayment!, async (request, response, next) => {
      try {
        const status = (request.body as { status?: unknown } | undefined)?.status;
        if (status !== "succeeded" && status !== "failed" && status !== "cancelled") {
          response.status(400).json({ error: { code: "VALIDATION_ERROR", message: "status must be succeeded, failed, or cancelled." } });
          return;
        }
        const payment = await sales.payments.applyCardOutcome(String(request.params.paymentId), status);
        auditAs(response, {
          action: `CARD_PAYMENT_${status.toUpperCase()}`,
          resourceType: "payment",
          resourceId: payment.id,
          outcome: status === "succeeded" ? "success" : "failure",
          summary: { orderId: payment.orderId, amountMinor: payment.amountMinor, currency: payment.currency },
        });
        const receipt = status === "succeeded" ? await sales.receipts.getByOrderId(payment.orderId) : null;
        response.json({ data: { payment, receipt } });
      } catch (error) {
        next(error);
      }
    });
  }
  router.use(salesRequestErrorHandler);
  return router;
}
