import { ValidationError } from "../../../shared/errors/app-error.js";

const supportedLengths = new Set([8, 13, 14]);

export function isValidEan(value: string): boolean {
  if (!/^\d+$/.test(value) || !supportedLengths.has(value.length)) return false;
  const digits = [...value].map(Number);
  const checkDigit = digits.pop();
  if (checkDigit === undefined) return false;
  const weightedSum = digits.reduce((sum, digit, index) => {
    const distanceFromRight = digits.length - 1 - index;
    return sum + digit * (distanceFromRight % 2 === 0 ? 3 : 1);
  }, 0);
  return (10 - (weightedSum % 10)) % 10 === checkDigit;
}

export function assertValidEan(value: string): void {
  if (!isValidEan(value)) {
    throw new ValidationError([{ field: "ean", issue: "Must be a valid EAN-8, EAN-13, or EAN-14 code." }]);
  }
}
