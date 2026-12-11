import { CacheProvider } from "../core/storage/contracts";
import { RedisClientLike } from "./client";

export interface RedisCacheProviderOptions {
  /** An ioredis-compatible client. */
  client?: RedisClientLike;
  prefix?: string;
  globalTtlMs?: number;
}

/** Redis-backed cache provider. Values are stored as JSON and TTLs use milliseconds. */
export class RedisCacheProvider implements CacheProvider {
  private readonly client: RedisClientLike;
  private readonly prefix: string;
  private readonly globalTtlMs?: number;

  constructor(options: RedisCacheProviderOptions | RedisClientLike = {}) {
    const normalized =
      "get" in options && "set" in options
        ? { client: options as RedisClientLike }
        : (options as RedisCacheProviderOptions);
    if (!normalized.client) {
      throw new Error(
        "[RedisCacheProvider] An ioredis-compatible client is required.",
      );
    }
    this.client = normalized.client;
    this.prefix = normalized.prefix ?? "agent-diaries:cache:";
    this.globalTtlMs = normalized.globalTtlMs;
  }

  private key(key: string): string {
    return `${this.prefix}${key}`;
  }

  async get<T>(key: string): Promise<T | null> {
    const value = await this.client.get(this.key(key));
    if (value == null) return null;
    try {
      return JSON.parse(value) as T;
    } catch (error) {
      throw new Error(
        `[RedisCacheProvider] Invalid JSON stored for key "${key}".`,
        { cause: error },
      );
    }
  }

  async set<T>(key: string, value: T, ttlMs?: number): Promise<void> {
    const ttl = ttlMs ?? this.globalTtlMs;
    const redisKey = this.key(key);
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new TypeError(
        "[RedisCacheProvider] Cache values must be JSON-serializable.",
      );
    }
    if (ttl !== undefined) {
      if (!Number.isFinite(ttl) || ttl <= 0)
        throw new RangeError(
          "[RedisCacheProvider] ttlMs must be a positive number.",
        );
      await this.client.set(redisKey, serialized, "PX", Math.ceil(ttl));
    } else {
      await this.client.set(redisKey, serialized);
    }
  }

  async delete(key: string): Promise<boolean> {
    return (await this.client.del(this.key(key))) > 0;
  }

  async searchKeys(pattern: string): Promise<string[]> {
    const match = this.key(pattern);
    const keys: string[] = [];
    if (typeof this.client.scanIterator === "function") {
      for await (const key of this.client.scanIterator({
        MATCH: match,
        COUNT: 100,
      }))
        keys.push(key);
    } else {
      let cursor = "0";
      do {
        const [next, page] = await this.client.scan(
          cursor,
          "MATCH",
          match,
          "COUNT",
          100,
        );
        cursor = next;
        keys.push(...page);
      } while (cursor !== "0");
    }
    return keys
      .filter((key) => key.startsWith(this.prefix))
      .map((key) => key.slice(this.prefix.length));
  }

  async clear(): Promise<void> {
    const keys = await this.searchKeys("*");
    if (keys.length) await this.client.del(...keys.map((key) => this.key(key)));
  }
}
