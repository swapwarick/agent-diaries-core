import { AgentDiariesPlugin } from "../core/plugins/PluginRegistry";
import { createRequire } from "node:module";
import { PostgresPersistenceProvider } from "./PostgresPersistenceProvider";
import { PostgresLockProvider } from "./PostgresLockProvider";
import { PostgresPersistenceProviderOptions } from "./PostgresPersistenceProvider";
import { PostgresLockProviderOptions } from "./PostgresLockProvider";
import { PostgresQueryable } from "./PostgresPersistenceProvider";

const requireOptional = createRequire(
  typeof __filename !== "undefined"
    ? __filename
    : `${process.cwd()}/package.json`,
);

export function createPostgresPlugin(
  options: PostgresPersistenceProviderOptions &
    PostgresLockProviderOptions = {},
): AgentDiariesPlugin {
  let providerOptions = options;
  let ownedPool: (PostgresQueryable & { end: () => Promise<void> }) | undefined;
  if (!options.pool && options.connectionString) {
    try {
      const { Pool } = requireOptional("pg");
      ownedPool = new Pool({ connectionString: options.connectionString });
      providerOptions = { ...options, pool: ownedPool };
    } catch (error) {
      throw new Error(
        "[PostgresPlugin] Install the optional `pg` peer dependency or pass a pool.",
        { cause: error },
      );
    }
  }
  return {
    name: "@agent-diaries/postgres",
    version: "2.0.0",
    storage: {
      persistence: new PostgresPersistenceProvider(providerOptions),
      lock: new PostgresLockProvider(providerOptions),
    },
    shutdown: async () => {
      await ownedPool?.end();
    },
  };
}
