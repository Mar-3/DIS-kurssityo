import { SalesError } from "../domain/errors.js";
import type { createSalesModule } from "../composition.js";

type SalesModule = ReturnType<typeof createSalesModule>;
type RequestLike = {
  body?: unknown;
  params: Record<string, string>;
  get(name: string): string | undefined;
  [key: string]: unknown;
};
type ResponseLike = {
  status(code: number): ResponseLike;
  json(body: unknown): ResponseLike;
};
type Handler = (request: RequestLike, response: ResponseLike, next: (error?: unknown) => void) => unknown;

// Express Router is accepted structurally, keeping the domain package independent of HTTP.
export interface RouterLike {
  get(path: string, ...handlers: Handler[]): unknown;
  post(path: string, ...handlers: Handler[]): unknown;
  put(path: string, ...handlers: Handler[]): unknown;
  delete(path: string, ...handlers: Handler[]): unknown;
}

export type EmployeeResolver = (request: RequestLike) => string | null;

export function registerSalesRoutes(
  router: RouterLike,
  sales: SalesModule,
  resolveEmployee: EmployeeResolver = () => null,
): RouterLike {
  router.get("/products/:ean", asyncRoute(async (req, res) => {
    res.json({ product: await sales.productLookup.findByEan(requiredParam(req, "ean")) });
  }));

  router.post("/carts", asyncRoute(async (req, res) => {
    const body = optionalObject(req.body);
    const customerId = body.customerId === undefined ? undefined : requiredString(body.customerId, "customerId");
    res.status(201).json({ cart: await sales.carts.create(customerId) });
  }));

  router.get("/carts/:cartId", asyncRoute(async (req, res) => {
    res.json({ cart: await sales.carts.get(requiredParam(req, "cartId")) });
  }));

  router.post("/carts/:cartId/items", asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    const ean = requiredString(body.ean, "ean");
    const quantity = requiredNumber(body.quantity, "quantity");
    res.json({ cart: await sales.carts.addItem(requiredParam(req, "cartId"), ean, quantity) });
  }));

  router.put("/carts/:cartId/items/:ean", asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    res.json({ cart: await sales.carts.setQuantity(requiredParam(req, "cartId"), requiredParam(req, "ean"), requiredNumber(body.quantity, "quantity")) });
  }));

  router.delete("/carts/:cartId/items/:ean", asyncRoute(async (req, res) => {
    res.json({ cart: await sales.carts.removeItem(requiredParam(req, "cartId"), requiredParam(req, "ean")) });
  }));

  router.post("/orders", asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    const employeeId = resolveEmployee(req);
    if (!employeeId) return sendError(res, 503, "EMPLOYEE_IDENTITY_UNAVAILABLE", "Trusted employee identity is not configured.");
    const order = await sales.checkout.checkout({
      cartId: requiredString(body.cartId, "cartId"),
      customerId: requiredString(body.customerId, "customerId"),
      employeeId,
      idempotencyKey: requiredIdempotencyKey(req),
    });
    res.status(201).json({ order });
  }));

  router.get("/orders/:orderId", asyncRoute(async (req, res) => {
    const orderId = requiredParam(req, "orderId");
    const order = await sales.checkout.get(orderId);
    if (!order) return sendError(res, 404, "ORDER_NOT_FOUND", `Order '${orderId}' was not found.`);
    res.json({ order });
  }));

  router.post("/orders/:orderId/payments/cash/confirm", asyncRoute(async (req, res) => {
    const body = requiredObject(req.body);
    if (!resolveEmployee(req)) return sendError(res, 503, "EMPLOYEE_IDENTITY_UNAVAILABLE", "Trusted employee identity is not configured.");
    const result = await sales.payments.confirmCash(
      requiredParam(req, "orderId"),
      requiredNumber(body.amountReceivedMinor, "amountReceivedMinor"),
      requiredIdempotencyKey(req),
    );
    res.status(201).json({ payment: result.payment, receipt: result.receipt, orderStatus: "completed" });
  }));

  router.post("/orders/:orderId/payments/card", asyncRoute(async (req, res) => {
    if (!resolveEmployee(req)) return sendError(res, 503, "EMPLOYEE_IDENTITY_UNAVAILABLE", "Trusted employee identity is not configured.");
    const payment = await sales.payments.beginCard(requiredParam(req, "orderId"), requiredIdempotencyKey(req));
    res.status(payment.status === "succeeded" ? 201 : 202).json({ payment });
  }));

  router.get("/orders/:orderId/receipt", asyncRoute(async (req, res) => {
    res.json({ receipt: await sales.receipts.getByOrderId(requiredParam(req, "orderId")) });
  }));

  return router;
}

export function salesErrorHandler(error: unknown, _request: unknown, response: ResponseLike, next: (error?: unknown) => void): unknown {
  if (!(error instanceof SalesError)) return next(error);
  const status = statusFor(error.code);
  return sendError(response, status, error.code, error.message, error.details);
}

function asyncRoute(action: (request: RequestLike, response: ResponseLike) => Promise<unknown>): Handler {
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

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new RequestValidationError(`${field} must be a non-empty string.`);
  }
  return value;
}

function requiredParam(request: RequestLike, name: string): string {
  return requiredString(request.params[name], name);
}

function requiredNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RequestValidationError(`${field} must be a number.`);
  }
  return value;
}

function requiredIdempotencyKey(request: RequestLike): string {
  return requiredString(request.get("Idempotency-Key"), "Idempotency-Key");
}

function statusFor(code: string): number {
  if (code === "PAYMENT_PROVIDER_UNAVAILABLE") return 503;
  if (["INVALID_EAN", "INVALID_QUANTITY", "INVALID_PRICE", "INSUFFICIENT_CASH"].includes(code)) return 422;
  if (["PRODUCT_NOT_FOUND", "CART_NOT_FOUND", "CART_ITEM_NOT_FOUND", "ORDER_NOT_FOUND", "PAYMENT_NOT_FOUND", "RECEIPT_NOT_FOUND"].includes(code)) return 404;
  if (["CART_EXPIRED", "CART_NOT_EDITABLE", "EMPTY_CART", "PRICE_CHANGED", "PRODUCT_INACTIVE", "ORDER_NOT_PAYABLE", "IDEMPOTENCY_CONFLICT", "PAYMENT_ALREADY_FINAL", "SALE_NOT_COMPLETED", "CURRENCY_MISMATCH"].includes(code)) return 409;
  return 400;
}

function sendError(response: ResponseLike, status: number, code: string, message: string, details?: Record<string, unknown>): ResponseLike {
  return response.status(status).json({ error: { code, message, ...(details ? { details } : {}) } });
}

class RequestValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestValidationError";
  }
}

export function salesRequestErrorHandler(error: unknown, _request: unknown, response: ResponseLike, next: (error?: unknown) => void): unknown {
  if (error instanceof RequestValidationError) {
    return sendError(response, 400, "INVALID_REQUEST", error.message);
  }
  if (error instanceof SalesError) return salesErrorHandler(error, _request, response, next);
  if (error instanceof Error && error.name === "TypeError") {
    return sendError(response, 400, "INVALID_REQUEST", error.message);
  }
  return sendError(response, 500, "INTERNAL_ERROR", "An unexpected error occurred.");
}
