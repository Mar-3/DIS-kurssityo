export type RuntimeEnvironment = "development" | "test" | "production";
export type SameSitePolicy = "lax" | "strict" | "none";

export interface DatabaseConfig {
  readonly connectionString?: string;
  readonly host?: string;
  readonly port?: number;
  readonly database?: string;
  readonly username?: string;
  readonly password?: string;
}

export interface AppConfig {
  readonly environment: RuntimeEnvironment;
  readonly port: number;
  readonly host: string;
  readonly jsonBodyLimit: string;
  readonly trustProxy: boolean;
  readonly session: {
    readonly cookieName: string;
    readonly secret: string;
    readonly maxAgeMs: number;
    readonly secureCookie: boolean;
    readonly sameSite: SameSitePolicy;
  };
  readonly databases: {
    readonly employees?: DatabaseConfig;
    readonly inventory?: DatabaseConfig;
    readonly sales?: DatabaseConfig;
  };
}
