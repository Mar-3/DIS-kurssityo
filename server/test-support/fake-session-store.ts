import { InMemorySessionStore } from "../src/shared/auth/session-store.js";

/** Test alias emphasizes that this adapter is not persistent or production-safe. */
export class FakeSessionStore extends InMemorySessionStore {}
