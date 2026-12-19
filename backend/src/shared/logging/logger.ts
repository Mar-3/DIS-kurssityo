export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  debug(fields: LogFields, message: string): void;
  info(fields: LogFields, message: string): void;
  warn(fields: LogFields, message: string): void;
  error(fields: LogFields, message: string): void;
  security(fields: LogFields, message: string): void;
}

const sensitiveKey = /(password|passwd|secret|authorization|cookie|session|token|payment|card|cvv|pan|pin|body|stack|error)/i;

function redact(value: unknown, key = ""): unknown {
  if (sensitiveKey.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((entry) => redact(entry));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([childKey, childValue]) => [childKey, redact(childValue, childKey)]),
    );
  }
  return value;
}

export function createConsoleLogger(environment: string): Logger {
  const write = (level: string, fields: LogFields, message: string): void => {
    const record = {
      timestamp: new Date().toISOString(),
      level,
      environment,
      message,
      ...(redact(fields) as Record<string, unknown>),
    };
    const line = JSON.stringify(record);
    if (level === "error") console.error(line);
    else if (level === "warn" || level === "security") console.warn(line);
    else console.log(line);
  };

  return {
    debug: (fields, message) => write("debug", fields, message),
    info: (fields, message) => write("info", fields, message),
    warn: (fields, message) => write("warn", fields, message),
    error: (fields, message) => write("error", fields, message),
    security: (fields, message) => write("security", fields, message),
  };
}
