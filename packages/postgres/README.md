# `@agent-diaries/postgres`

PostgreSQL persistence and expiring lease-lock providers for `@agent-diaries/core`.

Pass a `pg` Pool (recommended when your application manages connections) or a connection string:

```ts
import { Pool } from "pg";
import { PostgresPersistenceProvider, PostgresLockProvider } from "@agent-diaries/core/postgres";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const persistence = new PostgresPersistenceProvider({ pool });
const lock = new PostgresLockProvider({ pool });
```

The persistence provider creates indexed tables for workflows, traces, timeline events, and metrics. The lock provider atomically claims expiring leases and only renews or releases a matching ownership token. Tables are created on first use. Install `pg` as an optional peer dependency.
