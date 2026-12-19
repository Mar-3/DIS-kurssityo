import { createHmac, randomBytes } from "node:crypto";
import type { AppConfig } from "../../config/types.js";
import type { UserAuthorization } from "../types/identifiers.js";
import type { SessionCredentials, AuthContextResolver } from "./auth-context.js";
import type { SessionRecord, SessionStore } from "./session-store.js";

export interface SessionWithUser {
  readonly session: SessionRecord;
  readonly user: UserAuthorization;
}

export class SessionService {
  constructor(
    private readonly store: SessionStore,
    private readonly resolver: AuthContextResolver,
    private readonly config: AppConfig,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private keyFor(cookieToken: string): string {
    return createHmac("sha256", this.config.session.secret).update(cookieToken).digest("base64url");
  }

  async createForVerifiedUser(userId: string, previousCookieToken?: string): Promise<SessionCredentials> {
    const cookieToken = randomBytes(32).toString("base64url");
    const createdAt = this.now();
    const record: SessionRecord = {
      sessionKey: this.keyFor(cookieToken),
      userId,
      createdAt,
      expiresAt: new Date(createdAt.getTime() + this.config.session.maxAgeMs),
    };
    if (previousCookieToken) await this.store.rotate(this.keyFor(previousCookieToken), record);
    else await this.store.create(record);
    return { cookieToken, expiresAt: record.expiresAt };
  }

  async resolve(cookieToken: string): Promise<SessionWithUser | null> {
    const session = await this.store.find(this.keyFor(cookieToken));
    if (!session || session.expiresAt.getTime() <= this.now().getTime()) return null;
    const user = await this.resolver.resolveUser(session.userId);
    if (!user) {
      await this.store.destroy(session.sessionKey);
      return null;
    }
    return { session, user };
  }

  async destroy(cookieToken: string): Promise<void> {
    await this.store.destroy(this.keyFor(cookieToken));
  }
}
