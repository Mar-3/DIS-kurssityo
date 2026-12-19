import { InvalidPriceError, InvalidQuantityError, TotalOverflowError } from "./errors.js";
import type { CartItem, MinorUnits } from "./models.js";

export const MAX_CART_QUANTITY = 10_000;

export function assertValidQuantity(quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > MAX_CART_QUANTITY) {
    throw new InvalidQuantityError(quantity, MAX_CART_QUANTITY);
  }
}

export function assertValidPrice(priceMinor: MinorUnits): void {
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    throw new InvalidPriceError(priceMinor);
  }
}

export function calculateLineTotal(quantity: number, unitPriceMinor: MinorUnits): MinorUnits {
  assertValidQuantity(quantity);
  assertValidPrice(unitPriceMinor);
  const total = quantity * unitPriceMinor;
  if (!Number.isSafeInteger(total)) throw new TotalOverflowError();
  return total;
}

export function calculateCartTotal(items: readonly CartItem[]): MinorUnits {
  const total = items.reduce((sum, item) => sum + item.lineTotalMinor, 0);
  if (!Number.isSafeInteger(total)) throw new TotalOverflowError();
  return total;
}
