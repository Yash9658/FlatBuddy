import type { NextFunction, Request, Response } from "express";
import { incrementFixedWindow } from "../lib/redis.js";

type RateLimitOptions = {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
};

const requestStore = new Map<string, { count: number; resetAt: number }>();
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of requestStore) {
    if (entry.resetAt <= now) {
      requestStore.delete(key);
    }
  }
}, 5 * 60 * 1000);
cleanupTimer.unref();

function applyInMemoryLimit(key: string, windowMs: number) {
  const now = Date.now();
  const entry = requestStore.get(key);

  if (!entry || entry.resetAt <= now) {
    const resetAt = now + windowMs;
    requestStore.set(key, { count: 1, resetAt });
    return { count: 1, ttlMs: windowMs };
  }

  entry.count += 1;
  requestStore.set(key, entry);
  return { count: entry.count, ttlMs: Math.max(entry.resetAt - now, 0) };
}

export function createRateLimit({ windowMs, maxRequests, keyPrefix }: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const key = `rl:${keyPrefix}:${ip}`;

    // Prefer atomic Redis fixed-window counter across instances; fall back to local Map if Redis is unavailable.
    const result = (await incrementFixedWindow(key, windowMs)) ?? applyInMemoryLimit(key, windowMs);
    const remaining = Math.max(maxRequests - result.count, 0);

    res.setHeader("RateLimit-Limit", String(maxRequests));
    res.setHeader("RateLimit-Remaining", String(remaining));

    if (result.count > maxRequests) {
      const retryAfterSeconds = Math.max(Math.ceil(result.ttlMs / 1000), 1);
      res.setHeader("Retry-After", retryAfterSeconds.toString());
      return res.status(429).json({
        message: "Too many requests. Please slow down and try again shortly.",
      });
    }

    return next();
  };
}
