import { Redis } from "ioredis";
import { env } from "../config/env.js";

const FIXED_WINDOW_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
if ttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { current, ttl }
`;

let client: Redis | null = null;
let warnedUnavailable = false;

export type RedisStatus = "disabled" | "connected" | "disconnected";

function warnOnce(message: string, error?: unknown) {
  if (warnedUnavailable) {
    return;
  }
  warnedUnavailable = true;
  console.warn(message, error instanceof Error ? error.message : "");
}

export function getRedisClient(): Redis | null {
  if (!env.REDIS_URL) {
    return null;
  }

  if (client) {
    return client;
  }

  client = new Redis(env.REDIS_URL, {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    retryStrategy(times) {
      if (times > 5) {
        return null;
      }
      return Math.min(times * 250, 2000);
    },
  });

  client.on("ready", () => {
    warnedUnavailable = false;
  });

  client.on("error", (error) => {
    warnOnce("Redis unavailable; falling back to in-memory limiter and uncached reads.", error);
  });

  return client;
}

export async function connectRedis(): Promise<boolean> {
  const redis = getRedisClient();
  if (!redis) {
    return false;
  }

  if (redis.status === "ready") {
    return true;
  }

  try {
    await redis.connect();
    return getRedisStatus() === "connected";
  } catch (error) {
    warnOnce("Unable to connect to Redis on startup; continuing with fallback mode.", error);
    return false;
  }
}

export function getRedisStatus(): RedisStatus {
  if (!env.REDIS_URL) {
    return "disabled";
  }

  if (!client || client.status !== "ready") {
    return "disconnected";
  }

  return "connected";
}

function getReadyClient(): Redis | null {
  if (!client || client.status !== "ready") {
    return null;
  }
  return client;
}

export async function getJsonCache<T>(key: string): Promise<T | null> {
  const redis = getReadyClient();
  if (!redis) {
    return null;
  }

  try {
    const raw = await redis.get(key);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function setJsonCache(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const redis = getReadyClient();
  if (!redis) {
    return;
  }

  try {
    await redis.set(key, JSON.stringify(value), "EX", ttlSeconds);
  } catch {
    // Cache writes are best-effort and must never fail the API request.
  }
}

export async function deleteCacheByPattern(pattern: string): Promise<void> {
  const redis = getReadyClient();
  if (!redis) {
    return;
  }

  try {
    let cursor = "0";
    do {
      const [nextCursor, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 100);
      cursor = nextCursor;
      if (keys.length > 0) {
        await redis.del(...keys);
      }
    } while (cursor !== "0");
  } catch {
    // Cache invalidation is best-effort; TTL bounds staleness if Redis drops transiently.
  }
}

export async function incrementFixedWindow(
  key: string,
  windowMs: number,
): Promise<{ count: number; ttlMs: number } | null> {
  const redis = getReadyClient();
  if (!redis) {
    return null;
  }

  try {
    const result = (await redis.eval(FIXED_WINDOW_LUA, 1, key, String(windowMs))) as [number, number];
    const count = Number(result[0]);
    const ttlMs = Number(result[1]);
    if (!Number.isFinite(count) || !Number.isFinite(ttlMs)) {
      return null;
    }
    return { count, ttlMs };
  } catch {
    return null;
  }
}

export async function disconnectRedis(): Promise<void> {
  if (!client) {
    return;
  }

  const activeClient = client;
  client = null;

  try {
    await activeClient.quit();
  } catch {
    activeClient.disconnect();
  }
}

export function buildPropertyListCacheKey(params: {
  city?: string;
  minRent?: number;
  maxRent?: number;
  type?: string;
  limit: number;
}) {
  return [
    "cache:properties:list",
    `city=${params.city ?? "all"}`,
    `min=${params.minRent ?? "none"}`,
    `max=${params.maxRent ?? "none"}`,
    `type=${params.type ?? "all"}`,
    `limit=${params.limit}`,
  ].join(":");
}

export const CACHE_KEYS = {
  citiesList: "cache:cities:list",
  cityOverview: (slug: string) => `cache:cities:overview:${slug}`,
  citiesPattern: "cache:cities:*",
  propertiesPattern: "cache:properties:*",
} as const;
