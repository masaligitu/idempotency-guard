import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createExpressMiddleware } from "../src/index.js";
import type { ExpressLikeRequest, ExpressLikeResponse } from "../src/index.js";

function createMockResponse() {
  const headers = new Map<string, string>();
  let sentBody: unknown;
  const res: ExpressLikeResponse = {
    statusCode: 200,
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(body: unknown) {
      headers.set("content-type", "application/json");
      sentBody = body;
      return res;
    },
    send(body: unknown) {
      sentBody = body;
      return res;
    },
  };
  return {
    res,
    headers,
    getBody: () => sentBody,
  };
}

describe("createExpressMiddleware", () => {
  it("replays JSON responses with x-idempotency-replayed header", async () => {
    const middleware = createExpressMiddleware();
    let calls = 0;

    const req: ExpressLikeRequest = {
      method: "POST",
      originalUrl: "/api/orders",
      headers: { "idempotency-key": "exp-1" },
      body: { sku: "PRO-1" },
    };

    const first = createMockResponse();
    await middleware(req, first.res, () => {
      calls += 1;
      first.res.status(201).json({ orderId: "ord_1", calls });
    });

    const second = createMockResponse();
    await middleware(req, second.res, () => {
      calls += 1;
      second.res.status(201).json({ orderId: "ord_2", calls });
    });

    assert.equal(calls, 1);
    assert.equal(first.res.statusCode, 201);
    assert.equal(second.res.statusCode, 201);
    assert.equal(second.headers.get("x-idempotency-replayed"), "true");
    assert.equal(second.getBody(), JSON.stringify({ orderId: "ord_1", calls: 1 }));
  });

  it("returns 422 when reusing key with different body", async () => {
    const middleware = createExpressMiddleware();
    const baseReq: ExpressLikeRequest = {
      method: "POST",
      originalUrl: "/api/charges",
      headers: { "idempotency-key": "exp-2" },
      body: { amount: 10 },
    };

    const first = createMockResponse();
    await middleware(baseReq, first.res, () => {
      first.res.status(200).json({ ok: true });
    });

    const second = createMockResponse();
    await middleware(
      { ...baseReq, body: { amount: 500 } },
      second.res,
      () => {
        second.res.status(200).json({ ok: false });
      },
    );

    assert.equal(second.res.statusCode, 422);
    assert.deepEqual(second.getBody(), {
      error: {
        code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
        message: 'Idempotency key "exp-2" was already used with a different request payload.',
      },
    });
  });

  it("returns 400 when requireKey is true and header is absent", async () => {
    const middleware = createExpressMiddleware({ requireKey: true });
    const req: ExpressLikeRequest = {
      method: "POST",
      url: "/api/orders",
      headers: {},
    };
    const res = createMockResponse();
    let nextCalled = false;

    await middleware(req, res.res, () => {
      nextCalled = true;
    });

    assert.equal(nextCalled, false);
    assert.equal(res.res.statusCode, 400);
  });
});
