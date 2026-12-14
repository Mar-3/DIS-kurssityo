import type { PublicErrorDetail } from "../../shared/errors/app-error.js";

export interface ApiErrorResponse {
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: readonly PublicErrorDetail[];
  };
}
