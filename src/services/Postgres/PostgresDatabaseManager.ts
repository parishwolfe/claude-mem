/**
 * PostgresDatabaseManager — parallel to src/services/worker/DatabaseManager.ts.
 *
 * Constructed by the worker's DatabaseManager when CLAUDE_MEM_POSTGRES_ENABLED=true.
 * Holds a single shared PostgresClient + its SessionStore / SessionSearch wrappers.
 *
 * The SQLite DatabaseManager is NOT modified apart from a small upstream dispatch
 * that delegates to an instance of this class when Postgres mode is active.
 */

import { PostgresClient } from './PostgresClient.js';
import { PostgresSessionStore } from './PostgresSessionStore.js';
import { PostgresSessionSearch } from './PostgresSessionSearch.js';
import { runAllMigrations } from './migrations/runner.js';
import { ChromaSync } from '../sync/ChromaSync.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';

export class PostgresDatabaseManager {
  private client: PostgresClient | null = null;
  private sessionStore: PostgresSessionStore | null = null;
  private sessionSearch: PostgresSessionSearch | null = null;
  private chromaSync: ChromaSync | null = null;

  async initialize(): Promise<void> {
    this.client = new PostgresClient();
    await this.client.connect();
    await runAllMigrations(this.client.sql);

    this.sessionStore = new PostgresSessionStore(this.client);
    this.sessionSearch = new PostgresSessionSearch(this.client);

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    const chromaEnabled = settings.CLAUDE_MEM_CHROMA_ENABLED !== 'false';
    if (chromaEnabled) {
      this.chromaSync = new ChromaSync('claude-mem');
    } else {
      logger.info('PG_DB', 'Chroma disabled via CLAUDE_MEM_CHROMA_ENABLED=false');
    }

    logger.info('PG_DB', 'Postgres backend initialized');
  }

  async close(): Promise<void> {
    if (this.chromaSync) {
      try {
        await this.chromaSync.close();
      } catch (err) {
        logger.warn('PG_DB', `Chroma close error: ${err}`);
      }
      this.chromaSync = null;
    }
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    this.sessionStore = null;
    this.sessionSearch = null;
    logger.info('PG_DB', 'Postgres backend closed');
  }

  getSessionStore(): PostgresSessionStore {
    if (!this.sessionStore) throw new Error('PostgresDatabaseManager not initialized');
    return this.sessionStore;
  }

  getSessionSearch(): PostgresSessionSearch {
    if (!this.sessionSearch) throw new Error('PostgresDatabaseManager not initialized');
    return this.sessionSearch;
  }

  getChromaSync(): ChromaSync | null {
    return this.chromaSync;
  }
}
