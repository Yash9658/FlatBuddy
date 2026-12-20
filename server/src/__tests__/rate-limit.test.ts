import type { Request, Response } from "express";
import { describe, expect, it } from "vitest";
import { createRateLimit } from "../middleware/rate-limit.js";

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: unknown = null;

  const res = {
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
  };

  return {
    res: res as unknown as Response,
    headers,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
}

describe("createRateLimit (in-memory fallback)", () => {
  it("allows requests up to maxRequests, emits standard headers, then returns 429", async () => {
    const limiter = createRateLimit({
      windowMs: 60_000,
      maxRequests: 2,
      keyPrefix: "vitest-limit-check",
    });
    const req = { ip: "10.0.0.1", socket: { remoteAddress: "10.0.0.1" } } as Request;
    let nextCalls = 0;

    const first = createMockRes();
    await limiter(req, first.res, () => {
      nextCalls += 1;
    });
    expect(first.headers["RateLimit-Limit"]).toBe("2");
    expect(first.headers["RateLimit-Remaining"]).toBe("1");

    const second = createMockRes();
    await limiter(req, second.res, () => {
      nextCalls += 1;
    });
    expect(second.headers["RateLimit-Remaining"]).toBe("0");

    const third = createMockRes();
    await limiter(req, third.res, () => {
      nextCalls += 1;
    });

    expect(nextCalls).toBe(2);
    expect(third.statusCode).toBe(429);
    expect(Number(third.headers["Retry-After"])).toBeGreaterThanOrEqual(1);
  });

  it("isolates limits per client IP", async () => {
    const limiter = createRateLimit({
      windowMs: 60_000,
      maxRequests: 1,
      keyPrefix: "vitest-ip-isolation",
    });
    let nextCalls = 0;

    await limiter({ ip: "10.0.1.1", socket: {} } as Request, createMockRes().res, () => {
      nextCalls += 1;
    });
    await limiter({ ip: "10.0.1.2", socket: {} } as Request, createMockRes().res, () => {
      nextCalls += 1;
    });

    expect(nextCalls).toBe(2);
  });
});
