export class IdempotencyError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode: number) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class InvalidIdempotencyKeyError extends IdempotencyError {
  constructor(message = "Idempotency key must be a non-empty string up to 255 characters.") {
    super(message, "IDEMPOTENCY_INVALID_KEY", 400);
  }
}

export class IdempotencyConflictError extends IdempotencyError {
  public readonly key: string;

  constructor(key: string) {
    super(
      `A request with idempotency key "${key}" is currently in progress.`,
      "IDEMPOTENCY_IN_PROGRESS",
      409,
    );
    this.key = key;
  }
}

export class IdempotencyMismatchError extends IdempotencyError {
  public readonly key: string;

  constructor(key: string) {
    super(
      `Idempotency key "${key}" was already used with a different request payload.`,
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
      422,
    );
    this.key = key;
  }
}
