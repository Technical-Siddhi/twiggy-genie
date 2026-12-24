export type ErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "EMAIL_ALREADY_EXISTS"
  | "INVALID_CREDENTIALS"
  | "RESTAURANT_CLOSED"
  | "RESTAURANT_MISMATCH"
  | "CART_EMPTY"
  | "ALLERGEN_VIOLATION"
  | "DIET_VIOLATION"
  | "BUDGET_EXCEEDED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_ALREADY_USED"
  | "CART_CHANGED_SINCE_PREVIEW"
  | "HIGH_VALUE_RECONFIRM_REQUIRED"
  | "GROUP_ALLERGEN_VIOLATION"
  | "GROUP_DIET_VIOLATION"
  | "GROUP_BUDGET_EXCEEDED"
  | "GROUP_JAIN_OPTION_REQUIRED"
  | "INVALID_ORDER_TRANSITION"
  | "DELIVERY_ADDRESS_REQUIRED"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: ErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
