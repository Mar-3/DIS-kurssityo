import type { NextFunction, Request, RequestHandler, Response } from "express";
import { ValidationError, type PublicErrorDetail } from "../../shared/errors/app-error.js";

export type ValidationResult<T> =
  | { readonly success: true; readonly data: T }
  | { readonly success: false; readonly issues: readonly PublicErrorDetail[] };

export interface Validator<T> {
  parse(input: unknown): ValidationResult<T>;
}

export interface RequestValidators {
  readonly body?: Validator<unknown>;
  readonly params?: Validator<unknown>;
  readonly query?: Validator<unknown>;
}

export interface ValidatedInput<TBody, TParams, TQuery> {
  readonly body: TBody;
  readonly params: TParams;
  readonly query: TQuery;
}

export interface TypedRequestValidators<TBody, TParams, TQuery> {
  readonly body?: Validator<TBody>;
  readonly params?: Validator<TParams>;
  readonly query?: Validator<TQuery>;
}

/**
 * Combines validation with a handler so the handler receives schema-inferred
 * values instead of reading untrusted Express body/query values directly.
 */
export function validatedHandler<TBody = undefined, TParams = undefined, TQuery = undefined>(
  validators: TypedRequestValidators<TBody, TParams, TQuery>,
  handler: (
    request: Request,
    response: Response,
    input: ValidatedInput<TBody, TParams, TQuery>,
    next: NextFunction,
  ) => void | Promise<void>,
): RequestHandler {
  return async (request, response, next) => {
    const body = validators.body ? validators.body.parse(request.body) : { success: true as const, data: undefined as TBody };
    const params = validators.params ? validators.params.parse(request.params) : { success: true as const, data: undefined as TParams };
    const query = validators.query ? validators.query.parse(request.query) : { success: true as const, data: undefined as TQuery };
    const results = [body, params, query];
    const issues = results.flatMap((result) => result.success ? [] : result.issues);
    if (!body.success || !params.success || !query.success) {
      next(new ValidationError(issues));
      return;
    }
    try {
      await handler(request, response, { body: body.data, params: params.data, query: query.data }, next);
    } catch (error) {
      next(error);
    }
  };
}

export function validateRequest(validators: RequestValidators): RequestHandler {
  return (request, _response, next) => {
    const validated: { body?: unknown; params?: unknown; query?: unknown } = {};
    const issues: PublicErrorDetail[] = [];
    for (const part of ["params", "query", "body"] as const) {
      const validator = validators[part];
      if (!validator) continue;
      const result = validator.parse(request[part]);
      if (result.success) validated[part] = result.data;
      else issues.push(...result.issues);
    }
    if (issues.length) {
      next(new ValidationError(issues));
      return;
    }
    request.validated = validated;
    next();
  };
}
