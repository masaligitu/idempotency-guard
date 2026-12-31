import type { AcquireResult, IdempotencyRecord, IdempotencyStore } from "./types.js";

export interface MemoryStoreOptions {
  /** Custom clock function (useful for deterministic tests). */
  now?: () => number;
}

/**
 * Single-process in-memory store with TTL expiry.
 * Safe for concurrent async calls within a single Node.js event loop.
 */
export class MemoryIdempotencyStore<T = unknown> implements IdempotencyStore<T> {
  private readonly records = new Map<string, IdempotencyRecord<T>>();
  private readonly now: () => number;

  constructor(options: MemoryStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  public async acquire(
    key: string,
    fingerprint: string,
    ttlMs: number,
  ): Promise<AcquireResult<T>> {
    const timestamp = this.now();
    const existing = this.records.get(key);

    if (existing && existing.expiresAt <= timestamp) {
      this.records.delete(key);
    } else if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return { state: "mismatch", record: { ...existing } };
      }
      if (existing.status === "completed") {
        return { state: "completed", record: { ...existing } };
      }
      return { state: "in_progress", record: { ...existing } };
    }

    const record: IdempotencyRecord<T> = {
      key,
      fingerprint,
      status: "in_progress",
      createdAt: timestamp,
      expiresAt: timestamp + ttlMs,
    };

    this.records.set(key, record);
    return { state: "acquired", record: { ...record } };
  }

  public async complete(key: string, response: T, ttlMs: number): Promise<void> {
    const existing = this.records.get(key);
    if (!existing) {
      return;
    }
    const timestamp = this.now();
    this.records.set(key, {
      ...existing,
      status: "completed",
      response,
      expiresAt: timestamp + ttlMs,
    });
  }

  public async release(key: string): Promise<void> {
    this.records.delete(key);
  }

  public async prune(): Promise<number> {
    const timestamp = this.now();
    let removed = 0;
    for (const [key, record] of this.records.entries()) {
      if (record.expiresAt <= timestamp) {
        this.records.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  public get size(): number {
    return this.records.size;
  }
}
