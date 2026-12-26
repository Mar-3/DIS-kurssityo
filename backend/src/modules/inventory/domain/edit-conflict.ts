import { ConflictError } from "../../../shared/errors/app-error.js";
import type { Product, UpdatePricingInput, UpdateProductInput } from "./models.js";

const MESSAGE = "The product was changed by someone else. Reload it and try again.";

/** Refuses an edit based on product details that have changed since the editor loaded them. */
export function assertDetailsUnchanged(current: Pick<Product, "name" | "ean" | "active">, expected: UpdateProductInput["expected"]): void {
  if (!expected) return;
  if ((expected.name !== undefined && expected.name !== current.name)
    || (expected.ean !== undefined && expected.ean !== current.ean)
    || (expected.active !== undefined && expected.active !== current.active)) throw new ConflictError(MESSAGE);
}

/** Refuses a price change based on prices that have changed since the editor loaded them. */
export function assertPricingUnchanged(current: Product["pricing"], expected: UpdatePricingInput["expected"]): void {
  if (!expected) return;
  if (expected.buyInPriceMinor !== current.buyInPriceMinor
    || expected.salePriceMinor !== current.salePriceMinor
    || expected.currency !== current.currency) throw new ConflictError(MESSAGE);
}
