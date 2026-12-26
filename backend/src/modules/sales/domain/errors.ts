export type SalesErrorCode =
  | "INVALID_EAN"
  | "PRODUCT_NOT_FOUND"
  | "PRODUCT_INACTIVE"
  | "CART_NOT_FOUND"
  | "CART_EXPIRED"
  | "CART_NOT_EDITABLE"
  | "CART_ITEM_NOT_FOUND"
  | "INVALID_QUANTITY"
  | "INVALID_PRICE"
  | "CURRENCY_MISMATCH"
  | "TOTAL_OVERFLOW"
  | "EMPTY_CART"
  | "PRICE_CHANGED"
  | "INSUFFICIENT_STOCK"
  | "ORDER_NOT_FOUND"
  | "ORDER_NOT_PAYABLE"
  | "ORDER_NOT_CANCELLABLE"
  | "IDEMPOTENCY_CONFLICT"
  | "INSUFFICIENT_CASH"
  | "PAYMENT_NOT_FOUND"
  | "PAYMENT_ALREADY_FINAL"
  | "PAYMENT_IN_PROGRESS"
  | "RECEIPT_NOT_FOUND"
  | "SALE_NOT_COMPLETED"
  | "PAYMENT_PROVIDER_UNAVAILABLE";

export class SalesError extends Error {
  constructor(
    public readonly code: SalesErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

export class InvalidEanError extends SalesError {
  constructor(ean: string) {
    super("INVALID_EAN", `EAN '${ean}' is malformed or has an invalid check digit.`, { ean });
  }
}

export class ProductNotFoundError extends SalesError {
  constructor(ean: string) {
    super("PRODUCT_NOT_FOUND", `No product was found for EAN '${ean}'.`, { ean });
  }
}

export class ProductInactiveError extends SalesError {
  constructor(ean: string) {
    super("PRODUCT_INACTIVE", `Product '${ean}' is not available for sale.`, { ean });
  }
}

export class CartNotFoundError extends SalesError {
  constructor(cartId: string) {
    super("CART_NOT_FOUND", `Cart '${cartId}' was not found.`, { cartId });
  }
}

export class CartExpiredError extends SalesError {
  constructor(cartId: string) {
    super("CART_EXPIRED", `Cart '${cartId}' has expired.`, { cartId });
  }
}

export class CartNotEditableError extends SalesError {
  constructor(cartId: string) {
    super("CART_NOT_EDITABLE", `Cart '${cartId}' is not open for changes.`, { cartId });
  }
}

export class CartItemNotFoundError extends SalesError {
  constructor(ean: string) {
    super("CART_ITEM_NOT_FOUND", `EAN '${ean}' is not in the cart.`, { ean });
  }
}

export class InvalidQuantityError extends SalesError {
  constructor(quantity: unknown, maximum: number) {
    super("INVALID_QUANTITY", `Quantity must be a positive whole number no greater than ${maximum}.`, {
      quantity,
      maximum,
    });
  }
}

export class InvalidPriceError extends SalesError {
  constructor(price: number) {
    super("INVALID_PRICE", "Unit price must be a non-negative safe integer in minor units.", { price });
  }
}

export class CurrencyMismatchError extends SalesError {
  constructor(expected: string, actual: string) {
    super("CURRENCY_MISMATCH", `Cart currency '${expected}' does not match product currency '${actual}'.`, {
      expected,
      actual,
    });
  }
}

export class TotalOverflowError extends SalesError {
  constructor() {
    super("TOTAL_OVERFLOW", "The calculated amount is outside the supported safe integer range.");
  }
}

export class EmptyCartError extends SalesError {
  constructor(cartId: string) {
    super("EMPTY_CART", "An empty cart cannot be checked out.", { cartId });
  }
}

export class PriceChangedError extends SalesError {
  constructor(changes: Array<{ ean: string; previousMinor: number; currentMinor: number }>) {
    super("PRICE_CHANGED", "One or more product prices changed. Review the cart before checkout.", { changes });
  }
}

export class InsufficientStockError extends SalesError {
  constructor(shortages: Array<{ productName: string; available: number }>) {
    const list = shortages.map(({ productName, available }) => `${productName} (${available} available)`).join(", ");
    super("INSUFFICIENT_STOCK", `Not enough stock for: ${list}.`, { shortages });
  }
}

export class OrderNotFoundError extends SalesError {
  constructor(orderId: string) {
    super("ORDER_NOT_FOUND", `Order '${orderId}' was not found.`, { orderId });
  }
}

export class OrderNotPayableError extends SalesError {
  constructor(orderId: string) {
    super("ORDER_NOT_PAYABLE", `Order '${orderId}' is not awaiting payment.`, { orderId });
  }
}

export class OrderNotCancellableError extends SalesError {
  constructor(orderId: string) {
    super("ORDER_NOT_CANCELLABLE", `Order '${orderId}' is already paid and cannot be cancelled.`, { orderId });
  }
}

export class IdempotencyConflictError extends SalesError {
  constructor(key: string) {
    super("IDEMPOTENCY_CONFLICT", "The idempotency key was already used with a different request.", { key });
  }
}

export class InsufficientCashError extends SalesError {
  constructor(amountReceivedMinor: number, amountDueMinor: number) {
    super("INSUFFICIENT_CASH", "Cash tender must be at least the amount due.", {
      amountReceivedMinor,
      amountDueMinor,
    });
  }
}

export class PaymentNotFoundError extends SalesError {
  constructor(paymentId: string) {
    super("PAYMENT_NOT_FOUND", `Payment '${paymentId}' was not found.`, { paymentId });
  }
}

export class PaymentAlreadyFinalError extends SalesError {
  constructor(orderId: string) {
    super("PAYMENT_ALREADY_FINAL", `Order '${orderId}' already has a successful payment.`, { orderId });
  }
}

export class PaymentInProgressError extends SalesError {
  constructor(orderId: string) {
    super("PAYMENT_IN_PROGRESS", `Order '${orderId}' has a card payment in progress. Finish or cancel it first.`, { orderId });
  }
}

export class ReceiptNotFoundError extends SalesError {
  constructor(orderId: string) {
    super("RECEIPT_NOT_FOUND", `No completed receipt was found for order '${orderId}'.`, { orderId });
  }
}

export class SaleNotCompletedError extends SalesError {
  constructor(orderId: string) {
    super("SALE_NOT_COMPLETED", `Order '${orderId}' has not completed payment.`, { orderId });
  }
}

export class PaymentProviderUnavailableError extends SalesError {
  constructor() {
    super("PAYMENT_PROVIDER_UNAVAILABLE", "Card payment is not available right now.");
  }
}
