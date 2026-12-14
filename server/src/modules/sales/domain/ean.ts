import { InvalidEanError } from "./errors.js";

export function isValidEan(ean: string): boolean {
  if (!/^\d+$/.test(ean) || (ean.length !== 8 && ean.length !== 13)) return false;

  const digits = [...ean].map(Number);
  const checkDigit = digits.pop()!;
  const weightedSum = digits.reduce((sum, digit, index) => {
    const positionFromRight = digits.length - index;
    return sum + digit * (positionFromRight % 2 === 1 ? 3 : 1);
  }, 0);

  return (10 - (weightedSum % 10)) % 10 === checkDigit;
}

export function assertValidEan(ean: string): void {
  if (!isValidEan(ean)) throw new InvalidEanError(ean);
}
