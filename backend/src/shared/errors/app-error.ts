export interface PublicErrorDetail {
  readonly field?: string;
  readonly issue: string;
}

export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: readonly PublicErrorDetail[],
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ValidationError extends AppError {
  constructor(details: readonly PublicErrorDetail[]) {
    super(422, "VALIDATION_FAILED", "The request contains invalid fields.", details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message = "Authentication is required.") {
    super(401, "UNAUTHENTICATED", message);
  }
}

export class AuthorizationError extends AppError {
  constructor(message = "You do not have permission to perform this action.") {
    super(403, "FORBIDDEN", message);
  }
}

export class NotFoundError extends AppError {
  constructor(message = "The requested resource was not found.") {
    super(404, "NOT_FOUND", message);
  }
}

export class ConflictError extends AppError {
  constructor(message = "The request conflicts with the current resource state.") {
    super(409, "CONFLICT", message);
  }
}

export class DependencyUnavailableError extends AppError {
  constructor(message = "A required dependency is unavailable.") {
    super(503, "DEPENDENCY_UNAVAILABLE", message);
  }
}
