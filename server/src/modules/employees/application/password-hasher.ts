import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { PasswordHasher } from "./ports.js";

const saltBytes = 16;
const keyBytes = 64;

function encodeHash(password: string): string {
  const salt = randomBytes(saltBytes);
  const digest = scryptSync(password, salt, keyBytes);
  return `scrypt-v1$${salt.toString("base64url")}$${digest.toString("base64url")}`;
}

function compareHash(password: string, passwordHash: string): boolean {
  const [scheme, saltText, digestText, extra] = passwordHash.split("$");
  if (scheme !== "scrypt-v1" || !saltText || !digestText || extra !== undefined) return false;
  try {
    const salt = Buffer.from(saltText, "base64url");
    const expected = Buffer.from(digestText, "base64url");
    if (salt.length !== saltBytes || expected.length !== keyBytes) return false;
    const actual = scryptSync(password, salt, keyBytes);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export class ScryptPasswordHasher implements PasswordHasher {
  async hash(password: string): Promise<string> {
    return encodeHash(password);
  }

  async verify(password: string, passwordHash: string): Promise<boolean> {
    return compareHash(password, passwordHash);
  }
}

/** Used only to create deterministic-shape demo fixtures; each call still gets a random salt. */
export function hashDemoPassword(password: string): string {
  return encodeHash(password);
}
