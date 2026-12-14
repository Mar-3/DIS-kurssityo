import type { AuthenticatedUserContext, RequestContext } from "./identifiers.js";

declare global {
  namespace Express {
    interface Request extends RequestContext {
      requestId: string;
      auth?: AuthenticatedUserContext;
      validated?: {
        body?: unknown;
        params?: unknown;
        query?: unknown;
      };
    }
  }
}

export {};
