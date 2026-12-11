import { randomUUID } from "crypto";
import { LockProvider } from "../core/storage/contracts";
import { RedisClientLike } from "./client";

export interface RedisLockProviderOptions {
  /** An ioredis-compatible client. */
  client?: RedisClientLike;
  prefix?: string;
  defaultTtlMs?: number;
  acquireTimeoutMs?: number;
  retryMinMs?: number;
  retryMaxMs?: number;
}

const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
const RENEW_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end";

/** Redis lease lock. Ownership tokens make release and renewal safe after expiry. */
export class RedisLockProvider implements LockProvider {
  private readonly client: RedisClientLike;
  private readonly prefix: string;
  private readonly defaultTtlMs: number;
  private readonly acquireTimeoutMs: number;
  private readonly retryMinMs: number;
  private readonly retryMaxMs: number;

  constructor(options: RedisLockProviderOptions | RedisClientLike = {}) {
    const normalized =
      "get" in options && "set" in options
        ? { client: options as RedisClientLike }
        : (options as RedisLockProviderOptions);
    if (!normalized.client)
      throw new Error(
        "[RedisLockProvider] An ioredis-compatible client is required.",
      );
    this.client = normalized.client;
    this.prefix = normalized.prefix ?? "agent-diaries:lock:";
    this.defaultTtlMs = normalized.defaultTtlMs ?? 30_000;
    this.acquireTimeoutMs = normalized.acquireTimeoutMs ?? 60_000;
    this.retryMinMs = normalized.retryMinMs ?? 10;
    this.retryMaxMs = normalized.retryMaxMs ?? 500;
  }

  private key(key: string): string {
    return `${this.prefix}${key}`;
  }

  async acquireLock(
    key: string,
    ttlMs = this.defaultTtlMs,
  ): Promise<string | null> {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      throw new RangeError(
        "[RedisLockProvider] ttlMs must be a positive number.",
      );
    const token = randomUUID();
    const acquired = await this.client.set(
      this.key(key),
      token,
      "PX",
      Math.ceil(ttlMs),
      "NX",
    );
    return acquired === "OK" ? token : null;
  }

  async releaseLock(key: string, lockToken: string): Promise<boolean> {
    return (
      Number(
        await this.client.eval(RELEASE_SCRIPT, 1, this.key(key), lockToken),
      ) === 1
    );
  }

  async renewLease(
    key: string,
    lockToken: string,
    ttlMs = this.defaultTtlMs,
  ): Promise<boolean> {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0)
      throw new RangeError(
        "[RedisLockProvider] ttlMs must be a positive number.",
      );
    return (
      Number(
        await this.client.eval(
          RENEW_SCRIPT,
          1,
          this.key(key),
          lockToken,
          Math.ceil(ttlMs),
        ),
      ) === 1
    );
  }

  async withLock<R>(key: string, fn: () => Promise<R>): Promise<R> {
    const startedAt = Date.now();
    let attempt = 0;
    let token: string | null = null;
    while (!(token = await this.acquireLock(key))) {
      if (Date.now() - startedAt >= this.acquireTimeoutMs)
        throw new Error(`[RedisLockProvider] Lock timeout on key: ${key}`);
      const ceiling = Math.min(
        this.retryMaxMs,
        this.retryMinMs * 2 ** Math.min(attempt++, 16),
      );
      await new Promise((resolve) =>
        setTimeout(resolve, Math.random() * ceiling),
      );
    }

    let renewing = false;
    let leaseLost = false;
    const timer = setInterval(
      async () => {
        if (renewing || !token) return;
        renewing = true;
        try {
          if (!(await this.renewLease(key, token))) leaseLost = true;
        } catch {
          leaseLost = true;
        } finally {
          renewing = false;
        }
      },
      Math.max(250, Math.floor(this.defaultTtlMs / 3)),
    );

    try {
      const result = await fn();
      if (leaseLost)
        throw new Error(
          `[RedisLockProvider] Lock lease was lost while executing key: ${key}`,
        );
      return result;
    } finally {
      clearInterval(timer);
      await this.releaseLock(key, token);
    }
  }
}
