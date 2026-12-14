import type { UserAuthorization } from "../types/identifiers.js";

export interface AuthContextResolver {
  /** Reads current role and permission assignments for a trusted user identifier. */
  resolveUser(userId: string): Promise<UserAuthorization | null>;
}

export interface SessionCredentials {
  readonly cookieToken: string;
  readonly expiresAt: Date;
}
