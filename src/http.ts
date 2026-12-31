import {
  IdempotencyConflictError,
  IdempotencyError,
  IdempotencyMismatchError,
} from "./errors.js";
import { IdempotencyGuard } from "./guard.js";

export interface CachedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HttpIdempotencyOptions {
  /** Header name holding the client-supplied idempotency key. Defaults to `idempotency-key`. */
  headerName?: string;
  /** When true, requests missing the header fail with 400. Defaults to false (pass-through). */
  requireKey?: boolean;
  /** Custom guard instance storing cached HTTP responses. */
  guard?: IdempotencyGuard<CachedHttpResponse>;
}

const DEFAULT_HEADER = "idempotency-key";

function extractHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower !== "content-length" && lower !== "date") {
      out[lower] = value;
    }
  });
  return out;
}

function jsonError(error: IdempotencyError): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: error.code,
        message: error.message,
      },
    }),
    {
      status: error.statusCode,
      headers: { "content-type": "application/json" },
    },
  );
}

/**
 * Wrap any Web Fetch API `Request -> Response` handler (Cloudflare Workers, Next.js Route Handlers,
 * Hono, Bun, Node.js fetch servers) with idempotency protection.
 *
 * Replayed responses include `x-idempotency-replayed: true`.
 * Conflicting in-flight duplicates return `409 Conflict`.
 * Reused keys with a different request method, path, or body return `422 Unprocessable Entity`.
 */
export function withIdempotency(
  handler: (request: Request) => Promise<Response>,
  options: HttpIdempotencyOptions = {},
): (request: Request) => Promise<Response> {
  const headerName = (options.headerName ?? DEFAULT_HEADER).toLowerCase();
  const requireKey = options.requireKey ?? false;
  const guard = options.guard ?? new IdempotencyGuard<CachedHttpResponse>();

  return async (request: Request): Promise<Response> => {
    const key = request.headers.get(headerName);
    if (!key) {
      if (requireKey) {
        return new Response(
          JSON.stringify({
            error: {
              code: "IDEMPOTENCY_KEY_REQUIRED",
              message: `Missing required "${headerName}" header.`,
            },
          }),
          {
            status: 400,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return handler(request);
    }

    const url = new URL(request.url);
    const bodyText = await request.clone().text();
    const fingerprintPayload = {
      method: request.method.toUpperCase(),
      path: `${url.pathname}${url.search}`,
      body: bodyText,
    };

    try {
      const outcome = await guard.execute(key, fingerprintPayload, async () => {
        const res = await handler(request);
        const body = await res.text();
        return {
          status: res.status,
          headers: extractHeaders(res.headers),
          body,
        };
      });

      const responseHeaders = new Headers(outcome.result.headers);
      if (outcome.replayed) {
        responseHeaders.set("x-idempotency-replayed", "true");
      }

      return new Response(outcome.result.body, {
        status: outcome.result.status,
        headers: responseHeaders,
      });
    } catch (error) {
      if (error instanceof IdempotencyMismatchError || error instanceof IdempotencyConflictError) {
        return jsonError(error);
      }
      if (error instanceof IdempotencyError) {
        return jsonError(error);
      }
      throw error;
    }
  };
}
