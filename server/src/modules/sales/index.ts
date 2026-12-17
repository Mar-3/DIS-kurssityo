import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import { createSalesModule, type SalesModuleOptions } from "./composition.js";
import { registerSalesRoutes, salesRequestErrorHandler } from "./http/sales.routes.js";
import type { SalesRouteGuards } from "./http/sales.routes.js";
import { salesPermissions } from "./permissions.js";

export * from "./application/cart.service.js";
export * from "./application/checkout.service.js";
export * from "./application/payment.service.js";
export * from "./application/ports.js";
export * from "./application/product-lookup.service.js";
export * from "./application/receipt.service.js";
export * from "./application/sale-completion.service.js";
export * from "./composition.js";
export * from "./domain/ean.js";
export * from "./domain/errors.js";
export * from "./domain/models.js";
export * from "./domain/money.js";
export * from "./http/sales.routes.js";
export * from "./infrastructure/memory/fixtures.js";
export * from "./infrastructure/memory/memory-repositories.js";
export * from "./permissions.js";

/** Composes Sales-owned services and routes with shared app middleware contracts. */
export function createSalesRouter(context: ModuleContext, options: SalesModuleOptions = {}): Router {
  const router = Router();
  const sales = createSalesModule(options);
  const guards: SalesRouteGuards = {
    productRead: [context.authenticate, context.requirePermissions([salesPermissions.productRead])],
    cartManage: [context.authenticate, context.requirePermissions([salesPermissions.cartManage])],
    orderCreate: [context.authenticate, context.requirePermissions([salesPermissions.orderCreate])],
    orderRead: [context.authenticate, context.requirePermissions([salesPermissions.orderRead])],
    cashPayment: [context.authenticate, context.requirePermissions([salesPermissions.cashPaymentConfirm])],
    cardPayment: [context.authenticate, context.requirePermissions([salesPermissions.cardPaymentInitiate])],
    receiptRead: [context.authenticate, context.requirePermissions([salesPermissions.receiptRead])],
  };

  registerSalesRoutes(router, sales, (request) => request.auth?.employeeId ?? null, guards);
  router.use(salesRequestErrorHandler);
  return router;
}
