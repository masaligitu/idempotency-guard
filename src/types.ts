export type IdempotencyStatus = "in_progress" | "completed";

export interface IdempotencyRecord<T = unknown> {
  key: string;
  fingerprint: string;
  status: IdempotencyStatus;
  createdAt: number;
  expiresAt: number;
  response?: T;
}

export type AcquireResult<T = unknown> =
  | { state: "acquired"; record: IdempotencyRecord<T> }
  | { state: "completed"; record: IdempotencyRecord<T> }
  | { state: "in_progress"; record: IdempotencyRecord<T> }
  | { state: "mismatch"; record: IdempotencyRecord<T> };

export interface IdempotencyStore<T = unknown> {
  /**
   * Atomically claim an idempotency key for execution.
   * Must be safe under concurrent calls within the backing store.
   */
  acquire(key: string, fingerprint: string, ttlMs: number): Promise<AcquireResult<T>>;

  /**
   * Persist the final result for an in-progress key.
   */
  complete(key: string, response: T, ttlMs: number): Promise<void>;

  /**
   * Release an in-progress key after an unhandled failure so retries can proceed.
   */
  release(key: string): Promise<void>;

  /**
   * Remove expired records. Optional for stores with native TTL (e.g. Redis).
   */
  prune?(): Promise<number>;
}

export interface IdempotencyGuardOptions<T = unknown> {
  store?: IdempotencyStore<T>;
  /** How long completed results are retained. Defaults to 24 hours. */
  ttlMs?: number;
  /** How long an in-flight lock is held before expiring. Defaults to 30 seconds. */
  lockTtlMs?: number;
}

export type GuardExecutionOutcome<T> =
  | { status: "executed"; key: string; result: T; replayed: false }
  | { status: "replayed"; key: string; result: T; replayed: true };
