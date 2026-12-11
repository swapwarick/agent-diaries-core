import { AgentDiariesPlugin } from "../core/plugins/PluginRegistry";
import { RedisCacheProvider } from "./RedisCacheProvider";
import { RedisLockProvider } from "./RedisLockProvider";
import { RedisCacheProviderOptions } from "./RedisCacheProvider";
import { RedisLockProviderOptions } from "./RedisLockProvider";

export function createRedisPlugin(
  options: RedisCacheProviderOptions & RedisLockProviderOptions = {},
): AgentDiariesPlugin {
  return {
    name: "@agent-diaries/redis",
    version: "2.0.0",
    storage: {
      cache: new RedisCacheProvider(options),
      lock: new RedisLockProvider(options),
    },
  };
}
