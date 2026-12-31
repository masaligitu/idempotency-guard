import { createHash } from "node:crypto";
import {
  IdempotencyConflictError,
  IdempotencyMismatchError,
  InvalidIdempotencyKeyError,
} from "./errors.js";
import { MemoryIdempotencyStore } from "./store.js";
import type {
  GuardExecutionOutcome,
  IdempotencyGuardOptions,
  IdempotencyStore,
} from "./types.js";

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const DEFAULT_LOCK_TTL_MS = 30 * 1000; // 30 seconds
const MAX_KEY_LENGTH = 255;

function stableSerialize(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerialize(v)}`).join(",")}}`;
}

/**
 * Produce a deterministic SHA-256 fingerprint for a request payload.
 * Object key order does not change the resulting digest.
 */
export function createFingerprint(payload: unknown): string {
  const normalized = typeof payload === "string" ? payload : stableSerialize(payload);
  return createHash("sha256").update(normalized).digest("hex");
}

export function validateIdempotencyKey(rawKey: string): string {
  const key = rawKey.trim();
  if (key.length === 0 || key.length > MAX_KEY_LENGTH) {
    throw new InvalidIdempotencyKeyError();
  }
  return key;
}

export class IdempotencyGuard<T = unknown> {
  private readonly store: IdempotencyStore<T>;
  private readonly ttlMs: number;
  private readonly lockTtlMs: number;

  constructor(options: IdempotencyGuardOptions<T> = {}) {
    this.store = options.store ?? new MemoryIdempotencyStore<T>();
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.lockTtlMs = options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS;
  }

  /**
   * Execute `handler` at most once for a given `(key, payload)` pair within `ttlMs`.
   * Replays return the cached response; conflicting payloads throw `IdempotencyMismatchError`;
   * concurrent in-flight calls throw `IdempotencyConflictError`.
   */
  public async execute(
    rawKey: string,
    payload: unknown,
    handler: () => Promise<T>,
  ): Promise<GuardExecutionOutcome<T>> {
    const key = validateIdempotencyKey(rawKey);
    const fingerprint = createFingerprint(payload);
    const acquired = await this.store.acquire(key, fingerprint, this.lockTtlMs);

    if (acquired.state === "mismatch") {
      throw new IdempotencyMismatchError(key);
    }
    if (acquired.state === "in_progress") {
      throw new IdempotencyConflictError(key);
    }
    if (acquired.state === "completed") {
      return {
        status: "replayed",
        key,
        result: acquired.record.response as T,
        replayed: true,
      };
    }

    try {
      const result = await handler();
      await this.store.complete(key, result, this.ttlMs);
      return {
        status: "executed",
        key,
        result,
        replayed: false,
      };
    } catch (error) {
      await this.store.release(key);
      throw error;
    }
  }
}
