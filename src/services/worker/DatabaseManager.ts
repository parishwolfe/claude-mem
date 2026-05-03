/**
 * DatabaseManager: Single long-lived database connection
 *
 * Responsibility:
 * - Manage single database connection for worker lifetime
 * - Provide centralized access to SessionStore and SessionSearch
 * - High-level database operations
 * - ChromaSync integration
 */

import { SessionStore } from '../sqlite/SessionStore.js';
import { SessionSearch } from '../sqlite/SessionSearch.js';
import { ChromaSync } from '../sync/ChromaSync.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { logger } from '../../utils/logger.js';
import type { DBSession } from '../worker-types.js';
import type { PostgresDatabaseManager } from '../Postgres/PostgresDatabaseManager.js';

export class DatabaseManager {
  private sessionStore: SessionStore | null = null;
  private sessionSearch: SessionSearch | null = null;
  private chromaSync: ChromaSync | null = null;
  // Optional Postgres delegate. Non-null ⇒ Postgres mode is active and all
  // getters return the Postgres-backed equivalents. SQLite code above remains
  // untouched; the dispatch is handled entirely here.
  private pg: PostgresDatabaseManager | null = null;

  /**
   * Initialize database connection (once, stays open)
   */
  async initialize(): Promise<void> {
    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);

    // Upstream dispatch: when Postgres is enabled we delegate entirely,
    // never touching the SQLite constructors below.
    if (settings.CLAUDE_MEM_POSTGRES_ENABLED === 'true') {
      const { PostgresDatabaseManager } = await import('../Postgres/PostgresDatabaseManager.js');
      this.pg = new PostgresDatabaseManager();
      await this.pg.initialize();
      logger.info('DB', 'Database initialized (Postgres backend)');
      return;
    }

    // Open database connection (ONCE)
    this.sessionStore = new SessionStore();
    this.sessionSearch = new SessionSearch();

    // Initialize ChromaSync only if Chroma is enabled (SQLite-only fallback when disabled)
    const chromaEnabled = settings.CLAUDE_MEM_CHROMA_ENABLED !== 'false';
    if (chromaEnabled) {
      this.chromaSync = new ChromaSync('claude-mem');
    } else {
      logger.info('DB', 'Chroma disabled via CLAUDE_MEM_CHROMA_ENABLED=false, using SQLite-only search');
    }

    logger.info('DB', 'Database initialized');
  }

  /**
   * Close database connection and cleanup all resources
   */
  async close(): Promise<void> {
    if (this.pg) {
      await this.pg.close();
      this.pg = null;
      logger.info('DB', 'Database closed (Postgres backend)');
      return;
    }

    // Close ChromaSync first (MCP connection lifecycle managed by ChromaMcpManager)
    if (this.chromaSync) {
      await this.chromaSync.close();
      this.chromaSync = null;
    }

    if (this.sessionStore) {
      this.sessionStore.close();
      this.sessionStore = null;
    }
    if (this.sessionSearch) {
      this.sessionSearch.close();
      this.sessionSearch = null;
    }
    logger.info('DB', 'Database closed');
  }

  /**
   * Indicates whether the Postgres backend is active for this process.
   * Callers that need to branch on the backend can use this instead of
   * re-reading settings.
   */
  isPostgresBackend(): boolean {
    return this.pg !== null;
  }

  /**
   * When Postgres mode is active, returns the Postgres delegate so callers
   * that want to opt in to the new backend can access its async APIs.
   * Returns null in SQLite mode — callers should fall back to the sync
   * SessionStore/SessionSearch getters.
   */
  getPostgresManager(): PostgresDatabaseManager | null {
    return this.pg;
  }

  /**
   * Get SessionStore instance (throws if not initialized)
   */
  getSessionStore(): SessionStore {
    if (this.pg) {
      throw new Error(
        'DatabaseManager is in Postgres mode — use getPostgresManager().getSessionStore() instead of getSessionStore().',
      );
    }
    if (!this.sessionStore) {
      throw new Error('Database not initialized');
    }
    return this.sessionStore;
  }

  /**
   * Get SessionSearch instance (throws if not initialized)
   */
  getSessionSearch(): SessionSearch {
    if (this.pg) {
      throw new Error(
        'DatabaseManager is in Postgres mode — use getPostgresManager().getSessionSearch() instead of getSessionSearch().',
      );
    }
    if (!this.sessionSearch) {
      throw new Error('Database not initialized');
    }
    return this.sessionSearch;
  }

  /**
   * Get ChromaSync instance (returns null if Chroma is disabled)
   */
  getChromaSync(): ChromaSync | null {
    if (this.pg) return this.pg.getChromaSync();
    return this.chromaSync;
  }

  // REMOVED: cleanupOrphanedSessions - violates "EVERYTHING SHOULD SAVE ALWAYS"
  // Worker restarts don't make sessions orphaned. Sessions are managed by hooks
  // and exist independently of worker state.

  /**
   * Get session by ID (throws if not found)
   *
   * Note: SQLite-only signature. In Postgres mode callers should use
   * getPostgresManager().getSessionStore().getSessionById(...) which is async.
   */
  getSessionById(sessionDbId: number): {
    id: number;
    content_session_id: string;
    memory_session_id: string | null;
    project: string;
    user_prompt: string;
  } {
    if (this.pg) {
      throw new Error(
        'DatabaseManager.getSessionById is sync and SQLite-only. ' +
          'Use getPostgresManager().getSessionStore().getSessionById(...) in Postgres mode.',
      );
    }
    const session = this.getSessionStore().getSessionById(sessionDbId);
    if (!session) {
      throw new Error(`Session ${sessionDbId} not found`);
    }
    return session;
  }

}
