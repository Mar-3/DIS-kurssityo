import { randomBytes } from "node:crypto";
import type { AppConfig, DatabaseConfig, RuntimeEnvironment, SameSitePolicy } from "./types.js";

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

function positiveInteger(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new ConfigurationError(`${name} must be a positive integer.`);
  }
  return parsed;
}

function parseBoolean(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new ConfigurationError(`${name} must be either true or false.`);
}

function databaseConfig(prefix: string, env: NodeJS.ProcessEnv): DatabaseConfig | undefined {
  const connectionString = env[`${prefix}_DATABASE_URL`];
  const host = env[`${prefix}_DB_HOST`];
  const database = env[`${prefix}_DB_NAME`];
  const username = env[`${prefix}_DB_USER`];
  const password = env[`${prefix}_DB_PASSWORD`];
  const port = env[`${prefix}_DB_PORT`];
  if (![connectionString, host, database, username, password, port].some(Boolean)) return undefined;
  return {
    ...(connectionString ? { connectionString } : {}),
    ...(host ? { host } : {}),
    ...(database ? { database } : {}),
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
    ...(port ? { port: positiveInteger(`${prefix}_DB_PORT`, port, 5432) } : {}),
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const rawEnvironment = env.NODE_ENV ?? "development";
  if (!["development", "test", "production"].includes(rawEnvironment)) {
    throw new ConfigurationError("NODE_ENV must be development, test, or production.");
  }
  const environment = rawEnvironment as RuntimeEnvironment;
  const sameSiteValue = (env.SESSION_COOKIE_SAME_SITE ?? "lax").toLowerCase();
  if (!["lax", "strict", "none"].includes(sameSiteValue)) {
    throw new ConfigurationError("SESSION_COOKIE_SAME_SITE must be lax, strict, or none.");
  }

  const secureCookie = parseBoolean("SESSION_COOKIE_SECURE", env.SESSION_COOKIE_SECURE, environment === "production");
  if (environment === "production" && !secureCookie) {
    throw new ConfigurationError("SESSION_COOKIE_SECURE must be true in production.");
  }
  if (sameSiteValue === "none" && !secureCookie) {
    throw new ConfigurationError("SameSite=None requires SESSION_COOKIE_SECURE=true.");
  }
  const cookieName = env.SESSION_COOKIE_NAME ?? "bean_counter_session";
  if (!/^[A-Za-z0-9_-]+$/.test(cookieName)) {
    throw new ConfigurationError("SESSION_COOKIE_NAME may contain only letters, numbers, underscores, and hyphens.");
  }
  const jsonBodyLimit = env.JSON_BODY_LIMIT ?? "100kb";
  if (!/^\d+(?:b|kb|mb)?$/i.test(jsonBodyLimit)) {
    throw new ConfigurationError("JSON_BODY_LIMIT must be a byte size such as 100kb or 1mb.");
  }

  const suppliedSecret = env.SESSION_SECRET;
  if (environment === "production" && (!suppliedSecret || suppliedSecret.length < 32)) {
    throw new ConfigurationError("SESSION_SECRET must contain at least 32 characters in production.");
  }
  const secret = suppliedSecret ?? (environment === "test" ? "test-only-session-secret-not-for-production" : randomBytes(32).toString("base64url"));

  const employees = databaseConfig("EMPLOYEES", env);
  const inventory = databaseConfig("INVENTORY", env);
  const sales = databaseConfig("SALES", env);
  return {
    environment,
    port: positiveInteger("PORT", env.PORT, 3001),
    host: env.HOST ?? "127.0.0.1",
    jsonBodyLimit,
    trustProxy: parseBoolean("TRUST_PROXY", env.TRUST_PROXY, false),
    session: {
      cookieName,
      secret,
      maxAgeMs: positiveInteger("SESSION_MAX_AGE_MS", env.SESSION_MAX_AGE_MS, 8 * 60 * 60 * 1000),
      secureCookie,
      sameSite: sameSiteValue as SameSitePolicy,
    },
    databases: {
      ...(employees ? { employees } : {}),
      ...(inventory ? { inventory } : {}),
      ...(sales ? { sales } : {}),
    },
  };
}
