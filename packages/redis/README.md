# `@agent-diaries/redis`

Redis cache and lease-lock providers for `@agent-diaries/core`.

The providers live in the core package and accept an ioredis-compatible client:

```ts
import Redis from "ioredis";
import { RedisCacheProvider, RedisLockProvider } from "@agent-diaries/core/redis";

const client = new Redis(process.env.REDIS_URL);
const cache = new RedisCacheProvider({ client, prefix: "my-app:cache:" });
const lock = new RedisLockProvider({ client, prefix: "my-app:lock:" });
```

Cache values use JSON serialization. Cache TTLs are in milliseconds. Locks use expiring ownership tokens and renew the lease while `withLock()` is running. Install `ioredis` as an optional peer dependency.
