export interface SessionRecord {
  /** HMAC digest of the cookie token; the raw token is never persisted. */
  readonly sessionKey: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface SessionStore {
  create(record: SessionRecord): Promise<void>;
  find(sessionKey: string): Promise<SessionRecord | null>;
  rotate(oldSessionKey: string, next: SessionRecord): Promise<void>;
  destroy(sessionKey: string): Promise<void>;
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  async create(record: SessionRecord): Promise<void> {
    this.sessions.set(record.sessionKey, record);
  }

  async find(sessionKey: string): Promise<SessionRecord | null> {
    const record = this.sessions.get(sessionKey);
    if (!record) return null;
    if (record.expiresAt.getTime() <= Date.now()) {
      this.sessions.delete(sessionKey);
      return null;
    }
    return record;
  }

  async rotate(oldSessionKey: string, next: SessionRecord): Promise<void> {
    this.sessions.delete(oldSessionKey);
    this.sessions.set(next.sessionKey, next);
  }

  async destroy(sessionKey: string): Promise<void> {
    this.sessions.delete(sessionKey);
  }
}
