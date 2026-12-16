import { Router } from "express";
import type { ModuleContext } from "../module-context.js";
import { createSalesModule } from "./composition.js";
import { registerSalesRoutes, salesRequestErrorHandler } from "./http/sales.routes.js";
import type { SalesRouteGuards } from "./http/sales.routes.js";
import { salesPermissions } from "./permissions.js";
import { getCookieToken } from "../../http/sessions/cookies.js";
import { establishVerifiedSession } from "../../shared/auth/session-controller.js";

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
export function createSalesRouter(context: ModuleContext): Router {
  const router = Router();
  if (context.config.environment === "development" && process.env.SALES_DEMO_MODE === "true") {
    router.post("/demo-session", async (request, response, next) => {
      const remoteAddress = request.socket.remoteAddress;
      if (remoteAddress !== "127.0.0.1" && remoteAddress !== "::1" && remoteAddress !== "::ffff:127.0.0.1") {
        response.status(403).json({ error: { code: "DEMO_SESSION_LOCAL_ONLY", message: "The demo session is available only from this computer." } });
        return;
      }
      try {
        await establishVerifiedSession(
          "sales-demo-cashier",
          getCookieToken(request, context.config.session.cookieName) ?? undefined,
          response,
          context.config,
          context.sessions,
        );
        response.json({ data: { userId: "sales-demo-cashier", mode: "development-demo" } });
      } catch (error) {
        next(error);
      }
    });
  }
  const sales = createSalesModule();
  const guards: SalesRouteGuards = {
    productRead: [context.authenticate, context.requirePermissions([salesPermissions.productRead])],
    cartManage: [context.authenticate, context.requirePermissions([salesPermissions.cartManage])],
    orderCreate: [context.authenticate, context.requirePermissions([salesPermissions.orderCreate])],
    orderRead: [context.authenticate, context.requirePermissions([salesPermissions.orderRead])],
    cashPayment: [context.authenticate, context.requirePermissions([salesPermissions.cashPaymentConfirm])],
    cardPayment: [context.authenticate, context.requirePermissions([salesPermissions.cardPaymentInitiate])],
    receiptRead: [context.authenticate, context.requirePermissions([salesPermissions.receiptRead])],
  };

  registerSalesRoutes(router, sales, (request) => request.auth?.userId ?? null, guards);
  router.use(salesRequestErrorHandler);
  return router;
}
