# idempotency-guard

[![CI](https://github.com/masaligitu/idempotency-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/masaligitu/idempotency-guard/actions/workflows/ci.yml)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen?style=flat-square)](package.json)

A lightweight, **zero-dependency** TypeScript guard that prevents **duplicate webhooks, double orders, and concurrent replay requests**.

---

## Why This Exists

Payment providers, shipping APIs, and impatient clients retry requests whenever a network timeout occurs. Without idempotency protection, a single retry can:
- Charge a customer twice.
- Create duplicate orders or ledger entries.
- Execute side effects concurrently when two retries hit the same endpoint at once.

`idempotency-guard` solves this with deterministic SHA-256 request fingerprinting, atomic in-flight locking, TTL-backed response replay, and clean rollback when a handler throws.

---

## Request Lifecycle

```mermaid
flowchart TD
    A["Incoming Request + Idempotency-Key"] --> B{"Valid key?"}
    B -- No --> C["400 InvalidIdempotencyKeyError"]
    B -- Yes --> D["SHA-256 Fingerprint"]
    D --> E{"Store lookup"}
    E -- "Not found / Expired" --> F["Lock (in_progress)"]
    F --> G["Execute handler()"]
    G -- Success --> H["Persist result + TTL"]
    H --> I["Return result (replayed: false)"]
    G -- Error --> J["Release lock for safe retry"]
    E -- "Completed & same hash" --> K["Return cached result (replayed: true)"]
    E -- "In progress & same hash" --> L["409 IdempotencyConflictError"]
    E -- "Different hash" --> M["422 IdempotencyMismatchError"]
```

---

## Usage

### 1. Core Guard (Any Async Side Effect)

```ts
import { IdempotencyGuard } from "idempotency-guard";

const guard = new IdempotencyGuard<{ chargeId: string }>({
  ttlMs: 24 * 60 * 60 * 1000, // 24 hours
  lockTtlMs: 30 * 1000,       // 30 seconds
});

const outcome = await guard.execute(
  "order-1042",
  { amount: 5000, currency: "USD" },
  async () => createPaymentCharge(5000, "USD"),
);

console.log(outcome.replayed); // false on first call, true on replay
console.log(outcome.result);   // { chargeId: "ch_..." }
```

### 2. Web Fetch API Adapter (`Request` -> `Response`)

Works with Next.js Route Handlers, Cloudflare Workers, Hono, Bun, and Node.js `fetch` servers:

```ts
import { withIdempotency } from "idempotency-guard";

export const POST = withIdempotency(
  async (request) => {
    const payload = await request.json();
    const order = await createOrder(payload);
    return Response.json(order, { status: 201 });
  },
  {
    headerName: "idempotency-key",
    requireKey: false, // set true to reject requests without the header (400)
  },
);
```

- Replayed responses automatically include `x-idempotency-replayed: true`.
- Concurrent duplicate requests while the first call is still running return **`409 Conflict`**.
- Reusing a key with a different method, path, or body returns **`422 Unprocessable Entity`**.

### 3. Custom Backing Store (Redis / PostgreSQL / MySQL)

Implement the `IdempotencyStore` interface (`acquire`, `complete`, `release`, optional `prune`) to share locks and cached responses across multiple instances.

---

## Development & Tests

```bash
npm ci
npm run typecheck
npm test
```

Tests run directly on Node.js built-in `node:test` (`13` tests covering deterministic fingerprinting, replay, concurrent conflict, payload mismatch, failure rollback, TTL expiry/pruning, and Fetch API HTTP responses).

---

## Known Limitations

- The built-in `MemoryIdempotencyStore` is single-process only. For multi-instance deployments, plug in a distributed store (e.g., Redis `SET NX PX` or a PostgreSQL unique constraint).
- Request body fingerprinting reads the cloned body as text; large streaming uploads should be fingerprinted upstream before calling `withIdempotency`.

---

## Author & Contact

- **Author:** Ali Furqon (`@masaligitu`)
- **Verified AI & Cloud Credentials:** [certificate.masali.dev](https://certificate.masali.dev)
- **Email:** `masali.dev91@gmail.com`

## License

MIT (c) Ali Furqon (`@masaligitu`)
