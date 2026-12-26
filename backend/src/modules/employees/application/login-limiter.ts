const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60_000;
const MAX_TRACKED = 10_000;

/**
 * Allows 10 failed sign-ins per username in 15 minutes. Unknown usernames count too, so the limit does
 * not reveal which accounts exist. Kept in memory like the sessions, so a restart clears it.
 */
export class LoginLimiter {
  private readonly attempts = new Map<string, { count: number; readonly resetsAt: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Counts an attempt before the password is checked, so parallel guesses cannot pass the limit. Returns the seconds to wait, or 0. */
  begin(username: string): number {
    const now = this.now();
    const key = keyOf(username);
    const entry = this.attempts.get(key);
    if (!entry || entry.resetsAt <= now) {
      this.attempts.delete(key);
      this.makeRoom(now);
      this.attempts.set(key, { count: 1, resetsAt: now + WINDOW_MS });
      return 0;
    }
    if (entry.count >= MAX_ATTEMPTS) return Math.ceil((entry.resetsAt - now) / 1000);
    entry.count += 1;
    return 0;
  }

  succeeded(username: string): void {
    this.attempts.delete(keyOf(username));
  }

  /** The password could not be checked, for example because the database was down. */
  undo(username: string): void {
    const entry = this.attempts.get(keyOf(username));
    if (entry) entry.count -= 1;
  }

  private makeRoom(now: number): void {
    if (this.attempts.size < MAX_TRACKED) return;
    for (const [key, entry] of this.attempts) if (entry.resetsAt <= now) this.attempts.delete(key);
    const oldest = this.attempts.keys().next().value;
    if (this.attempts.size >= MAX_TRACKED && oldest !== undefined) this.attempts.delete(oldest);
  }
}

function keyOf(username: string): string {
  return username.trim().toLowerCase().slice(0, 200);
}
