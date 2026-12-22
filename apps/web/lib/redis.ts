import Redis from "ioredis";

let redis: Redis | null = null;

export function getRedis(): Redis | null {
  if (redis) return redis;
  const url = process.env.REDIS_URL;
  if (!url) return null;
  try {
    redis = new Redis(url, {
      maxRetriesPerRequest: 1,
      lazyConnect: true,
      // Commands may wait for the first connection, but never hold up a request.
      commandTimeout: 500,
    });
    redis.on("error", (err) => {
      console.error("[Redis] Connection error:", err.message);
    });
    return redis;
  } catch {
    return null;
  }
}
