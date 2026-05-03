# `src/services/Postgres/` — opt-in team-shared memory backend

This directory contains a self-contained Postgres backend for claude-mem.
**Nothing under `src/services/sqlite/**` was modified to add it.** The SQLite
path remains the default and is the only path exercised when
`CLAUDE_MEM_POSTGRES_ENABLED` is unset or `false`.

## When is it active?

`src/services/worker/DatabaseManager.ts` checks `CLAUDE_MEM_POSTGRES_ENABLED`
during `initialize()`. When `true`, it constructs a `PostgresDatabaseManager`
(from this directory) and every subsequent operation delegates to it via
`getPostgresManager()`. The existing `SessionStore` / `SessionSearch` are
never constructed in Postgres mode.

## Why `ON CONFLICT` everywhere?

Team-shared memory means multiple workers write to the same DB simultaneously.
Every insert in this module uses a conflict clause:

| Table              | Conflict target                         | Action            |
|--------------------|-----------------------------------------|-------------------|
| `observations`     | `UNIQUE (content_hash)`                 | `DO UPDATE` (accumulates `discovery_tokens`) |
| `session_summaries`| `UNIQUE (memory_session_id, prompt_number)` | `DO NOTHING`   |
| `sdk_sessions`     | `UNIQUE (content_session_id)`           | `DO NOTHING`      |
| `user_prompts`     | `UNIQUE (content_session_id, prompt_number)` | `DO NOTHING` |
| `schema_versions`  | `UNIQUE (version)`                      | `DO NOTHING`      |
| `pending_messages` | `SELECT ... FOR UPDATE SKIP LOCKED`     | claim-and-delete  |

The SQLite path dedups in application code (SELECT-then-INSERT). The Postgres
path delegates the dedup to the DB, which is the only correct answer for
concurrent writers.

## Full-text search

Replaces SQLite FTS5 virtual tables with `tsvector GENERATED ALWAYS AS ...
STORED` columns + GIN indexes. See `migrations/001_init.sql`. Search goes
through `@@ plainto_tsquery('english', ?)` and ranks with `ts_rank(...)`.

## Layout

```
PostgresClient.ts              # connection — DSN from env parts, lazy-imports `postgres`
PostgresDatabaseManager.ts     # entrypoint — parallels worker/DatabaseManager
PostgresSessionStore.ts        # write + read API used by the worker
PostgresSessionSearch.ts       # tsquery-based search
migrations/
  runner.ts                    # per-file .sql runner, records schema_versions
  001_init.sql                 # full schema at final shape
stores/
  observations.ts              # storeObservation, storeObservationsBatch, getRecent*
  summaries.ts
  sessions.ts
  prompts.ts
  pending-messages.ts          # FOR UPDATE SKIP LOCKED claim pattern
  transactions.ts              # storeObservationsAndMarkComplete, storeObservations
```

## Dev harness

See `../../../docker/postgres-test/README.md` for a ready-to-run Postgres 16
container, credentials, and the env vars to set.

## Extending

Reviewer comments welcome. Methods used by the worker hot path are
implemented; the long tail of SessionStore helper methods (dozens of
viewer-UI accessors) can be ported incrementally by adding async methods
to `PostgresSessionStore` that follow the same primitive-store pattern.
No SQLite file needs to change.
