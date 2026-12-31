import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  IdempotencyConflictError,
  IdempotencyGuard,
  IdempotencyMismatchError,
  InvalidIdempotencyKeyError,
  MemoryIdempotencyStore,
  createFingerprint,
} from "../src/index.js";

describe("createFingerprint", () => {
  it("produces identical hashes regardless of object key order", () => {
    const a = createFingerprint({ amount: 5000, currency: "USD", nested: { b: 2, a: 1 } });
    const b = createFingerprint({ nested: { a: 1, b: 2 }, currency: "USD", amount: 5000 });
    assert.equal(a, b);
  });

  it("changes hash when payload value differs", () => {
    const a = createFingerprint({ amount: 5000 });
    const b = createFingerprint({ amount: 5001 });
    assert.notEqual(a, b);
  });
});

describe("IdempotencyGuard", () => {
  it("executes handler once and replays cached result on retry", async () => {
    const guard = new IdempotencyGuard<{ chargeId: string }>();
    let calls = 0;

    const first = await guard.execute("order-101", { total: 100 }, async () => {
      calls += 1;
      return { chargeId: "ch_001" };
    });

    const second = await guard.execute("order-101", { total: 100 }, async () => {
      calls += 1;
      return { chargeId: "ch_999" };
    });

    assert.equal(calls, 1);
    assert.deepEqual(first, {
      status: "executed",
      key: "order-101",
      result: { chargeId: "ch_001" },
      replayed: false,
    });
    assert.deepEqual(second, {
      status: "replayed",
      key: "order-101",
      result: { chargeId: "ch_001" },
      replayed: true,
    });
  });

  it("throws IdempotencyMismatchError when same key is reused with different payload", async () => {
    const guard = new IdempotencyGuard<{ ok: boolean }>();

    await guard.execute("order-202", { total: 50 }, async () => ({ ok: true }));

    await assert.rejects(
      () => guard.execute("order-202", { total: 99 }, async () => ({ ok: false })),
      IdempotencyMismatchError,
    );
  });

  it("throws IdempotencyConflictError for concurrent in-flight duplicate calls", async () => {
    const guard = new IdempotencyGuard<string>();
    let releaseHandler!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHandler = resolve;
    });

    const firstPromise = guard.execute("order-303", { total: 10 }, async () => {
      await gate;
      return "done";
    });

    await assert.rejects(
      () => guard.execute("order-303", { total: 10 }, async () => "duplicate"),
      IdempotencyConflictError,
    );

    releaseHandler();
    const first = await firstPromise;
    assert.equal(first.result, "done");
  });

  it("releases lock when handler throws so retries can succeed", async () => {
    const guard = new IdempotencyGuard<string>();
    let attempt = 0;

    await assert.rejects(
      () =>
        guard.execute("order-404", { item: "plan-pro" }, async () => {
          attempt += 1;
          throw new Error("Upstream timeout");
        }),
      /Upstream timeout/,
    );

    const retry = await guard.execute("order-404", { item: "plan-pro" }, async () => {
      attempt += 1;
      return "recovered";
    });

    assert.equal(attempt, 2);
    assert.equal(retry.status, "executed");
    assert.equal(retry.result, "recovered");
  });

  it("rejects empty or overly long keys", async () => {
    const guard = new IdempotencyGuard<string>();
    await assert.rejects(() => guard.execute("   ", {}, async () => "x"), InvalidIdempotencyKeyError);
    await assert.rejects(
      () => guard.execute("k".repeat(256), {}, async () => "x"),
      InvalidIdempotencyKeyError,
    );
  });

  it("expires completed records after ttlMs and prunes them", async () => {
    let clock = 1_000;
    const store = new MemoryIdempotencyStore<string>({ now: () => clock });
    const guard = new IdempotencyGuard<string>({ store, ttlMs: 5_000, lockTtlMs: 1_000 });

    const first = await guard.execute("ttl-key", { n: 1 }, async () => "v1");
    assert.equal(first.result, "v1");

    clock += 6_000;
    const pruned = await store.prune();
    assert.equal(pruned, 1);

    const afterExpiry = await guard.execute("ttl-key", { n: 1 }, async () => "v2");
    assert.equal(afterExpiry.status, "executed");
    assert.equal(afterExpiry.result, "v2");
  });
});
