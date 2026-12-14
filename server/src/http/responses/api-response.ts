export interface ApiSuccessResponse<T> {
  readonly data: T;
  readonly meta?: Readonly<Record<string, unknown>>;
}
