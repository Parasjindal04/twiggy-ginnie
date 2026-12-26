export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'DIET_VIOLATION'
  | 'ALLERGEN_BLOCKED'
  | 'ALLERGEN_DATA_MISSING'
  | 'RESTAURANT_CLOSED'
  | 'CART_EMPTY'
  | 'CART_RESTAURANT_CONFLICT'
  | 'CONFIRMATION_INVALID'
  | 'CONFIRMATION_EXPIRED'
  | 'CONFIRMATION_USED'
  | 'CONFIRMATION_STALE'
  | 'CONFIRMATION_MISMATCH'
  | 'HIGH_VALUE_CONFIRM_REQUIRED'
  | 'ORDER_NOT_CANCELLABLE'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    status: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
