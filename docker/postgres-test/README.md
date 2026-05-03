# Postgres dev harness for claude-mem

Opt-in local Postgres instance used to smoke-test the team-shared-memory
backend. The default SQLite path is untouched — this harness is only used
when you set `CLAUDE_MEM_POSTGRES_ENABLED=true`.

## 1. Start Postgres

```bash
cd docker/postgres-test
cp .env.example .env   # optional; edit if you want different creds/port
docker compose up -d
```

The container exposes Postgres on `localhost:54329` (non-default so it does
not clash with a system Postgres). Data persists in the named volume
`claude_mem_pgdata`.

## 2. Point the claude-mem worker at it

Export the following env vars before starting the worker (these match the
compose defaults):

```bash
export CLAUDE_MEM_POSTGRES_ENABLED=true
export CLAUDE_MEM_POSTGRES_USER=claude_mem
export CLAUDE_MEM_POSTGRES_PASSWORD=claude_mem
export CLAUDE_MEM_POSTGRES_HOST=127.0.0.1
export CLAUDE_MEM_POSTGRES_PORT=54329
export CLAUDE_MEM_POSTGRES_DATABASE=claude_mem
export CLAUDE_MEM_POSTGRES_SSL=disable
```

Alternatively set `CLAUDE_MEM_POSTGRES_URL` to a full DSN; it wins over the
individual parts.

Then install the optional dependency and start the worker:

```bash
npm install postgres
npm run build-and-sync
```

On first boot the migration runner applies `001_init.sql`. You can inspect
schema state directly:

```bash
docker compose exec postgres psql -U claude_mem -d claude_mem -c '\dt'
docker compose exec postgres psql -U claude_mem -d claude_mem \
  -c 'SELECT version, applied_at FROM schema_versions ORDER BY version;'
```

## 3. Smoke-test writes

Run a short claude-mem session in any agent client, then verify rows land:

```bash
docker compose exec postgres psql -U claude_mem -d claude_mem \
  -c 'SELECT count(*) FROM observations;'
```

## 4. Stop + clean up

```bash
docker compose down           # keep data volume
docker compose down -v        # also drop the volume (wipes all data)
```

## Notes

- The SQLite tree under `src/services/sqlite/**` is not modified by Postgres
  mode. Switching `CLAUDE_MEM_POSTGRES_ENABLED` back to `false` (or unsetting
  it) returns the worker to its normal local-only SQLite behavior.
- All Postgres-specific code lives under `src/services/Postgres/`.
- Concurrency across multiple workers pointed at the same DB is safe because
  every insert uses `ON CONFLICT` and the pending-messages queue uses
  `SELECT ... FOR UPDATE SKIP LOCKED`.
