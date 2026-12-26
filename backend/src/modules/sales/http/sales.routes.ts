import type { ErrorRequestHandler, Request, RequestHandler, Response, Router } from "express";
import { AppError, ValidationError, type PublicErrorDetail } from "../../../shared/errors/app-error.js";
import { DependencyUnavailableError } from "../../../shared/errors/app-error.js";
import { auditAs } from "./audit.js";
import { SalesError } from "../domain/errors.js";
import { OrderNotFoundError } from "../domain/errors.js";
import type { createSalesModule } from "../composition.js";

type SalesModule = ReturnType<typeof createSalesModule>;
type Handler = RequestHandler;

export type EmployeeResolver = (request: Request) => string | null;

export interface SalesRouteGuards {
  readonly productRead?: readonly RequestHandler[];
  readonly cartManage?: readonly RequestHandler[];
  readonly orderCreate?: readonly RequestHandler[];
  readonly orderRead?: readonly RequestHandler[];
  readonly cashPayment?: readonly RequestHandler[];
  readonly cardPayment?: readonly RequestHandler[];
  readonly receiptRead?: readonly RequestHandler[];
}

export function registerSalesRoutes(
  router: Router,
  sales: SalesModule,
  resolveEmployee: EmployeeResolver = () => null,
  guards: SalesRouteGuards = {},
): Router {
  router.get("/products", ...(guards.productRead ?? []), asyncRoute(async (_req, res) => {
    const items = (await sales.productCatalog.list?.()) ?? [];
    res.json({ data: { items: items.filter((product) => product.active) } });
  }));

  router.get("/receipts", ...(guards.receiptRead ?? []), asyncRoute(async (_req, res) => {
    res.json({ data: { items: await sales.receipts.list() } });
  }));

  router.get("/products/:ean", ...(guards.productRead ?? []), asyncRoute(async (req, res) => {
    res.json({ data: { product: await sales.productLookup.findByEan(requiredParam(req, "ean")) } });
  }));

  router.post("/carts", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    const body = optionalObject(req.body);
    const customerId = body.customerId === undefined ? undefined : requiredString(body.customerId, "customerId", 200);
    res.status(201).json({ data: { cart: await sales.carts.create(customerId) } });
  }));

  router.get("/carts/:cartId", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    res.json({ data: { cart: await sales.carts.get(requiredParam(req, "cartId")) } });
  }));

  router.post("/carts/:cartId/items", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    const ean = requiredString(body.ean, "ean");
    const quantity = requiredNumber(body.quantity, "quantity");
    res.json({ data: { cart: await sales.carts.addItem(requiredParam(req, "cartId"), ean, quantity) } });
  }));

  router.put("/carts/:cartId/items/:ean", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    res.json({ data: { cart: await sales.carts.setQuantity(requiredParam(req, "cartId"), requiredParam(req, "ean"), requiredNumber(body.quantity, "quantity")) } });
  }));

  router.delete("/carts/:cartId/items/:ean", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    res.json({ data: { cart: await sales.carts.removeItem(requiredParam(req, "cartId"), requiredParam(req, "ean")) } });
  }));

  router.post("/carts/:cartId/refresh-prices", ...(guards.cartManage ?? []), asyncRoute(async (req, res) => {
    res.json({ data: { cart: await sales.carts.refreshPrices(requiredParam(req, "cartId")) } });
  }));

  router.post("/orders", ...(guards.orderCreate ?? []), asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    const employeeId = resolveEmployee(req);
    if (!employeeId) throw new DependencyUnavailableError("Trusted employee identity is not configured.");
    const order = await sales.checkout.checkout({
      cartId: requiredString(body.cartId, "cartId"),
      customerId: requiredString(body.customerId, "customerId", 200),
      employeeId,
      idempotencyKey: requiredIdempotencyKey(req),
    });
    auditAs(res, {
      action: "CREATE_ORDER", resourceType: "order", resourceId: order.id, summary: { totalMinor: order.totalMinor, currency: order.currency },
    });
    res.status(201).json({ data: { order } });
  }));

  router.get("/orders/:orderId", ...(guards.orderRead ?? []), asyncRoute(async (req, res) => {
    const orderId = requiredParam(req, "orderId");
    const order = await sales.checkout.get(orderId);
    if (!order) throw new OrderNotFoundError(orderId);
    res.json({ data: { order } });
  }));

  router.post("/orders/:orderId/cancel", ...(guards.orderCreate ?? []), asyncRoute(async (req, res) => {
    const order = await sales.cancellation.cancel(requiredParam(req, "orderId"));
    auditAs(res, {
      action: "CANCEL_ORDER", resourceType: "order", resourceId: order.id, summary: { totalMinor: order.totalMinor, currency: order.currency },
    });
    res.json({ data: { order } });
  }));

  router.post("/orders/:orderId/payments/cash/confirm", ...(guards.cashPayment ?? []), asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    if (!resolveEmployee(req)) throw new DependencyUnavailableError("Trusted employee identity is not configured.");
    const result = await sales.payments.confirmCash(
      requiredParam(req, "orderId"),
      requiredNumber(body.amountReceivedMinor, "amountReceivedMinor"),
      requiredIdempotencyKey(req),
    );
    auditAs(res, {
      action: "CONFIRM_CASH_PAYMENT", resourceType: "payment", resourceId: result.payment.id,
      summary: { orderId: result.payment.orderId, amountMinor: result.payment.amountMinor, currency: result.payment.currency },
    });
    res.status(201).json({ data: { payment: result.payment, receipt: result.receipt, orderStatus: "completed" } });
  }));

  router.post("/orders/:orderId/payments/card", ...(guards.cardPayment ?? []), asyncRoute(async (req, res) => {
    if (!resolveEmployee(req)) throw new DependencyUnavailableError("Trusted employee identity is not configured.");
    const payment = await sales.payments.beginCard(requiredParam(req, "orderId"), requiredIdempotencyKey(req));
    auditAs(res, {
      action: "START_CARD_PAYMENT", resourceType: "payment", resourceId: payment.id,
      summary: { orderId: payment.orderId, amountMinor: payment.amountMinor, currency: payment.currency },
    });
    res.status(payment.status === "succeeded" ? 201 : 202).json({ data: { payment } });
  }));

  router.post("/orders/:orderId/payments/card/cancel", ...(guards.cardPayment ?? []), asyncRoute(async (req, res) => {
    if (!resolveEmployee(req)) throw new DependencyUnavailableError("Trusted employee identity is not configured.");
    const payment = await sales.payments.cancelUnconfirmedCard(requiredParam(req, "orderId"));
    // Its own action: here the cashier, not the card provider, states that the card was not charged.
    if (payment) auditAs(res, {
      action: "CANCEL_UNCONFIRMED_CARD_PAYMENT", resourceType: "payment", resourceId: payment.id,
      summary: { orderId: payment.orderId, amountMinor: payment.amountMinor, currency: payment.currency },
    });
    res.json({ data: { payment } });
  }));

  router.get("/orders/:orderId/receipt", ...(guards.receiptRead ?? []), asyncRoute(async (req, res) => {
    res.json({ data: { receipt: await sales.receipts.getByOrderId(requiredParam(req, "orderId")) } });
  }));

  return router;
}

function asyncRoute(action: (request: Request, response: Response) => Promise<unknown>): Handler {
  return (request, response, next) => {
    void action(request, response).catch(next);
  };
}

function requiredObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new RequestValidationError("Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

function optionalObject(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  return requiredObject(value);
}

function requiredString(value: unknown, field: string, maxLength?: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new RequestValidationError(`${field} must be a non-empty string.`);
  }
  if (maxLength !== undefined && value.length > maxLength) {
    throw new RequestValidationError(`${field} must not exceed ${maxLength} characters.`);
  }
  return value;
}

function requiredParam(request: Request, name: string): string {
  return requiredString(request.params[name], name);
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RequestValidationError(`${field} must be a number.`);
  }
  return value;
}

function requiredIdempotencyKey(request: Request): string {
  return requiredString(request.get("Idempotency-Key"), "Idempotency-Key", 200);
}

export const salesRequestErrorHandler: ErrorRequestHandler = (error, _request, _response, next) => {
  if (error instanceof RequestValidationError) {
    next(new ValidationError([{ issue: error.message }]));
    return;
  }
  if (error instanceof SalesError) {
    next(new AppError(statusFor(error.code), error.code, error.message, publicDetails(error.details)));
    return;
  }
  next(error);
};

function publicDetails(details: Record<string, unknown> | undefined): readonly PublicErrorDetail[] | undefined {
  if (!details) return undefined;
  const allowedFields = new Set([
    "ean",
    "maximum",
    "quantity",
    "expected",
    "actual",
    "amountReceivedMinor",
    "amountDueMinor",
    "changes",
  ]);
  const safeDetails = Object.entries(details)
    .filter(([field]) => allowedFields.has(field))
    .map(([field, value]) => ({
      field,
      issue: typeof value === "string" ? value : JSON.stringify(value) ?? String(value),
    }));
  return safeDetails.length ? safeDetails : undefined;
}

function statusFor(code: string): number {
  if (code === "PAYMENT_PROVIDER_UNAVAILABLE") return 503;
  if (["INVALID_EAN", "INVALID_QUANTITY", "INVALID_PRICE", "INSUFFICIENT_CASH"].includes(code)) return 422;
  if (["PRODUCT_NOT_FOUND", "CART_NOT_FOUND", "CART_ITEM_NOT_FOUND", "ORDER_NOT_FOUND", "PAYMENT_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code)) return 404;
  if (["CART_EXPIRED", "CART_NOT_EDITABLE", "EMPTY_CART", "PRICE_CHANGED", "INSUFFICIENT_STOCK", "PRODUCT_INACTIVE", "ORDER_NOT_PAYABLE", "ORDER_NOT_CANCELLABLE", "IDEMPOTENCY_CONFLICT", "PAYMENT_ALREADY_FINAL", "PAYMENT_IN_PROGRESS", "SALE_NOT_COMPLETED", "CURRENCY_MISMATCH"].includes(code)) return 409;
  return 400;
}

class RequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestValidationError";
  }
}
