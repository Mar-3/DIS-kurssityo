import { ValidationError } from "../../../shared/errors/app-error.js";
import type { ProductPricing } from "./models.js";

function assertMinorUnits(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new ValidationError([{ field, issue: "Must be a non-negative safe integer in currency minor units." }]);
  }
}

export function calculatePricing(
  buyInPriceMinor: number,
  salePriceMinor: number,
  currency: string,
  updatedAt: string,
): ProductPricing {
  assertMinorUnits(buyInPriceMinor, "buyInPriceMinor");
  assertMinorUnits(salePriceMinor, "salePriceMinor");
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new ValidationError([{ field: "currency", issue: "Must be an uppercase three-letter currency code." }]);
  }

  const grossProfitMinor = salePriceMinor - buyInPriceMinor;
  return {
    buyInPriceMinor,
    salePriceMinor,
    currency,
    grossProfitMinor,
    grossMarginPercent: salePriceMinor === 0 ? null : (grossProfitMinor / salePriceMinor) * 100,
    updatedAt,
  };
}
