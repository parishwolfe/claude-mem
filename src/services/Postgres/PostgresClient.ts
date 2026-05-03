/**
 * PostgresClient — thin wrapper around the `postgres` lib.
 *
 * Responsibilities:
 *   * Build a DSN from individual env parts (USER, PASSWORD, HOST, PORT, DATABASE)
 *     OR accept a full override URL (_URL).
 *   * Lazy-import the driver so SQLite-only users don't need the optional dep.
 *   * Expose a single `sql` tagged-template handle to the rest of the Postgres module.
 *
 * The SQLite path in src/services/sqlite/** is NOT touched.
 */

import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

// postgres v3 default export is a factory function.
// The import is typed loosely so the SQLite path can skip the optional dep.
type SqlHandle = any;

export interface PostgresConfig {
  url?: string;
  user: string;
  password: string;
  host: string;
  port: number;
  database: string;
  ssl: 'disable' | 'prefer' | 'require' | 'verify-full';
  poolMax: number;
  appName: string;
}

export function loadPostgresConfigFromSettings(): PostgresConfig {
  const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
  return {
    url: settings.CLAUDE_MEM_POSTGRES_URL || undefined,
    user: settings.CLAUDE_MEM_POSTGRES_USER,
    password: settings.CLAUDE_MEM_POSTGRES_PASSWORD,
    host: settings.CLAUDE_MEM_POSTGRES_HOST,
    port: parseInt(settings.CLAUDE_MEM_POSTGRES_PORT, 10),
    database: settings.CLAUDE_MEM_POSTGRES_DATABASE,
    ssl: (settings.CLAUDE_MEM_POSTGRES_SSL as PostgresConfig['ssl']) || 'prefer',
    poolMax: parseInt(settings.CLAUDE_MEM_POSTGRES_POOL_MAX, 10) || 10,
    appName: 'claude-mem',
  };
}

export function buildDsn(config: PostgresConfig): string {
  if (config.url && config.url.trim().length > 0) {
    return config.url;
  }
  const user = encodeURIComponent(config.user);
  const pass = encodeURIComponent(config.password);
  const auth = config.password ? `${user}:${pass}` : user;
  return `postgres://${auth}@${config.host}:${config.port}/${config.database}`;
}

/**
 * The `postgres` lib is async-only; there is no sync wrapper.
 * All call sites in src/services/Postgres/** use `await` on the handle.
 */
export class PostgresClient {
  private readonly config: PostgresConfig;
  public sql: SqlHandle | null = null;

  constructor(config?: Partial<PostgresConfig>) {
    this.config = { ...loadPostgresConfigFromSettings(), ...(config || {}) };
  }

  async connect(): Promise<SqlHandle> {
    if (this.sql) return this.sql;

    let factory: any;
    try {
      // Lazy-import so non-Postgres users aren't forced to install the optional dep.
      factory = (await import('postgres')).default;
    } catch (err) {
      throw new Error(
        "Postgres mode enabled (CLAUDE_MEM_POSTGRES_ENABLED=true) but the 'postgres' package is not installed. " +
        "Run `npm install postgres` (or `bun add postgres`) to use the Postgres backend.",
      );
    }

    const dsn = buildDsn(this.config);
    this.sql = factory(dsn, {
      max: this.config.poolMax,
      ssl: this.config.ssl === 'disable' ? false : this.config.ssl,
      connection: {
        application_name: this.config.appName,
      },
      // Keep types loose; we parse JSON from TEXT columns manually to match SQLite shape.
      prepare: true,
    });

    // Smoke check
    try {
      await this.sql`SELECT 1`;
      logger.info(
        'PG',
        `Connected | host=${this.config.host} | port=${this.config.port} | db=${this.config.database} | pool=${this.config.poolMax}`,
      );
    } catch (err: any) {
      const message = err?.message ?? String(err);
      logger.error('PG', `Connection failed | ${message}`);
      throw new Error(`Postgres connection failed: ${message}`);
    }

    return this.sql;
  }

  async close(): Promise<void> {
    if (this.sql) {
      try {
        await this.sql.end({ timeout: 5 });
      } catch (err) {
        logger.warn('PG', `Error during close: ${err}`);
      }
      this.sql = null;
    }
  }
}
