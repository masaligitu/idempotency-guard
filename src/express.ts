import { IdempotencyError } from "./errors.js";
import { IdempotencyGuard } from "./guard.js";
import type { CachedHttpResponse } from "./http.js";

export interface ExpressLikeRequest {
  method: string;
  originalUrl?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ExpressLikeResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  status(code: number): ExpressLikeResponse;
  send(body: unknown): ExpressLikeResponse;
  json(body: unknown): ExpressLikeResponse;
}

export type ExpressNextFn = (error?: unknown) => void;

export interface ExpressIdempotencyOptions {
  /** Header name holding the client-supplied idempotency key. Defaults to `idempotency-key`. */
  headerName?: string;
  /** When true, requests without the header return 400. Defaults to false. */
  requireKey?: boolean;
  /** Custom guard instance. */
  guard?: IdempotencyGuard<CachedHttpResponse>;
}

function readHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const value = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(value)) {
    return value[0];
  }
  return value;
}

/**
 * Create a lightweight Express / Connect compatible middleware without depending on Express.
 */
export function createExpressMiddleware(options: ExpressIdempotencyOptions = {}) {
  const headerName = (options.headerName ?? "idempotency-key").toLowerCase();
  const requireKey = options.requireKey ?? false;
  const guard = options.guard ?? new IdempotencyGuard<CachedHttpResponse>();

  return async (
    req: ExpressLikeRequest,
    res: ExpressLikeResponse,
    next: ExpressNextFn,
  ): Promise<void> => {
    const key = readHeader(req.headers, headerName);
    if (!key) {
      if (requireKey) {
        res.status(400).json({
          error: {
            code: "IDEMPOTENCY_KEY_REQUIRED",
            message: `Missing required "${headerName}" header.`,
          },
        });
        return;
      }
      next();
      return;
    }

    const fingerprintPayload = {
      method: req.method.toUpperCase(),
      path: req.originalUrl ?? req.url ?? "/",
      body: req.body ?? null,
    };

    try {
      const outcome = await guard.execute(
        key,
        fingerprintPayload,
        () =>
          new Promise<CachedHttpResponse>((resolve) => {
            const origSend = res.send.bind(res);
            const origJson = res.json.bind(res);
            let captured = false;

            const finalize = (body: string, contentType: string): void => {
              if (captured) {
                return;
              }
              captured = true;
              resolve({
                status: res.statusCode,
                headers: { "content-type": contentType },
                body,
              });
            };

            res.json = (payload: unknown): ExpressLikeResponse => {
              finalize(JSON.stringify(payload), "application/json");
              return origJson(payload);
            };

            res.send = (payload: unknown): ExpressLikeResponse => {
              const isString = typeof payload === "string";
              finalize(
                isString ? payload : JSON.stringify(payload),
                isString ? "text/plain; charset=utf-8" : "application/json",
              );
              return origSend(payload);
            };

            next();
          }),
      );

      if (outcome.replayed) {
        res.setHeader("x-idempotency-replayed", "true");
        const contentType = outcome.result.headers["content-type"] ?? "application/json";
        res.setHeader("content-type", contentType);
        res.status(outcome.result.status).send(outcome.result.body);
      }
    } catch (error) {
      if (error instanceof IdempotencyError) {
        res.status(error.statusCode).json({
          error: { code: error.code, message: error.message },
        });
        return;
      }
      next(error);
    }
  };
}
