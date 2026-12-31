import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { IdempotencyGuard, withIdempotency } from "../src/index.js";
import type { CachedHttpResponse } from "../src/index.js";

function makePost(url: string, body: unknown, key?: string): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== undefined) {
    headers["idempotency-key"] = key;
  }
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("withIdempotency", () => {
  it("replays identical POST response with x-idempotency-replayed header", async () => {
    let executions = 0;
    const handler = withIdempotency(async () => {
      executions += 1;
      return new Response(JSON.stringify({ orderId: "ord_123", executions }), {
        status: 201,
        headers: { "content-type": "application/json" },
      });
    });

    const first = await handler(makePost("https://api.example.com/orders", { sku: "A1" }, "req-1"));
    const second = await handler(makePost("https://api.example.com/orders", { sku: "A1" }, "req-1"));

    assert.equal(executions, 1);
    assert.equal(first.status, 201);
    assert.equal(first.headers.get("x-idempotency-replayed"), null);
    assert.equal(second.status, 201);
    assert.equal(second.headers.get("x-idempotency-replayed"), "true");
    assert.deepEqual(await second.json(), { orderId: "ord_123", executions: 1 });
  });

  it("returns 422 when the same key is reused with a different body", async () => {
    const handler = withIdempotency(async () => new Response("ok", { status: 200 }));

    await handler(makePost("https://api.example.com/charges", { amount: 10 }, "key-mismatch"));
    const conflict = await handler(
      makePost("https://api.example.com/charges", { amount: 99 }, "key-mismatch"),
    );

    assert.equal(conflict.status, 422);
    const body = (await conflict.json()) as { error: { code: string } };
    assert.equal(body.error.code, "IDEMPOTENCY_PAYLOAD_MISMATCH");
  });

  it("returns 409 when duplicate request arrives while original is in flight", async () => {
    let unlock!: () => void;
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const guard = new IdempotencyGuard<CachedHttpResponse>();
    const handler = withIdempotency(
      async () => {
        await gate;
        return new Response("created", { status: 201 });
      },
      { guard },
    );

    const p1 = handler(makePost("https://api.example.com/webhooks", { evt: "paid" }, "evt-99"));
    const p2 = handler(makePost("https://api.example.com/webhooks", { evt: "paid" }, "evt-99"));

    const r2 = await p2;
    assert.equal(r2.status, 409);

    unlock();
    const r1 = await p1;
    assert.equal(r1.status, 201);
  });

  it("passes through requests without a key when requireKey is false", async () => {
    let calls = 0;
    const handler = withIdempotency(async () => {
      calls += 1;
      return new Response(String(calls), { status: 200 });
    });

    await handler(makePost("https://api.example.com/ping", {}));
    await handler(makePost("https://api.example.com/ping", {}));
    assert.equal(calls, 2);
  });

  it("returns 400 when requireKey is true and header is missing", async () => {
    const handler = withIdempotency(async () => new Response("ok", { status: 200 }), {
      requireKey: true,
    });

    const res = await handler(makePost("https://api.example.com/orders", { sku: "B2" }));
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string } };
    assert.equal(body.error.code, "IDEMPOTENCY_KEY_REQUIRED");
  });
});
