import type { LogFields, Logger } from "../src/shared/logging/logger.js";

export interface LogRecord {
  readonly level: "debug" | "info" | "warn" | "error" | "security";
  readonly fields: LogFields;
  readonly message: string;
}

export class FakeLogger implements Logger {
  readonly records: LogRecord[] = [];

  debug(fields: LogFields, message: string): void { this.records.push({ level: "debug", fields, message }); }
  info(fields: LogFields, message: string): void { this.records.push({ level: "info", fields, message }); }
  warn(fields: LogFields, message: string): void { this.records.push({ level: "warn", fields, message }); }
  error(fields: LogFields, message: string): void { this.records.push({ level: "error", fields, message }); }
  security(fields: LogFields, message: string): void { this.records.push({ level: "security", fields, message }); }

  clear(): void { this.records.length = 0; }
}
