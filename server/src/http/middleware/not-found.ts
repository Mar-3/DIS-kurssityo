import type { RequestHandler } from "express";
import { NotFoundError } from "../../shared/errors/app-error.js";

export const notFound: RequestHandler = (request, _response, next) => {
  next(new NotFoundError(`No route matches ${request.method} ${request.path}.`));
};
