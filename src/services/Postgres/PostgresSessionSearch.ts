/**
 * PostgresSessionSearch — tsquery-based full-text search.
 *
 * Uses the tsvector GENERATED columns on observations, session_summaries,
 * and user_prompts (defined in migrations/001_init.sql). GIN indexes make
 * `@@` lookups fast; `ts_rank` provides the equivalent of FTS5's BM25.
 */

import type { PostgresClient } from './PostgresClient.js';

type SqlHandle = any;

export interface SearchFilters {
  project?: string;
  type?: string | string[];
  dateRange?: { start?: number; end?: number };
}

export interface SearchOptions {
  filters?: SearchFilters;
  limit?: number;
  offset?: number;
  orderBy?: 'recency' | 'relevance';
}

export class PostgresSessionSearch {
  constructor(private readonly client: PostgresClient) {}

  private get sql(): SqlHandle {
    if (!this.client.sql) throw new Error('PostgresSessionSearch: client not connected');
    return this.client.sql;
  }

  async searchObservations(
    query: string | undefined,
    options: SearchOptions = {},
  ): Promise<any[]> {
    const sql = this.sql;
    const f = options.filters ?? {};
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    const typeArray =
      Array.isArray(f.type) ? f.type : f.type ? [f.type] : null;

    if (!query) {
      return await sql`
        SELECT o.*, 0::float AS rank
        FROM observations o
        WHERE TRUE
          ${f.project ? sql`AND o.project = ${f.project}` : sql``}
          ${typeArray ? sql`AND o.type = ANY(${typeArray})` : sql``}
          ${f.dateRange?.start ? sql`AND o.created_at_epoch >= ${f.dateRange.start}` : sql``}
          ${f.dateRange?.end ? sql`AND o.created_at_epoch <= ${f.dateRange.end}` : sql``}
        ORDER BY o.created_at_epoch DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    }

    const useRecency = options.orderBy === 'recency';
    return await sql`
      SELECT o.*, ts_rank(o.fts_document, plainto_tsquery('english', ${query})) AS rank
      FROM observations o
      WHERE o.fts_document @@ plainto_tsquery('english', ${query})
        ${f.project ? sql`AND o.project = ${f.project}` : sql``}
        ${typeArray ? sql`AND o.type = ANY(${typeArray})` : sql``}
        ${f.dateRange?.start ? sql`AND o.created_at_epoch >= ${f.dateRange.start}` : sql``}
        ${f.dateRange?.end ? sql`AND o.created_at_epoch <= ${f.dateRange.end}` : sql``}
      ${useRecency
        ? sql`ORDER BY o.created_at_epoch DESC`
        : sql`ORDER BY rank DESC, o.created_at_epoch DESC`}
      LIMIT ${limit} OFFSET ${offset}
    `;
  }

  async searchSessions(
    query: string | undefined,
    options: SearchOptions = {},
  ): Promise<any[]> {
    const sql = this.sql;
    const f = options.filters ?? {};
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    if (!query) {
      return await sql`
        SELECT ss.*, 0::float AS rank
        FROM session_summaries ss
        WHERE TRUE
          ${f.project ? sql`AND ss.project = ${f.project}` : sql``}
          ${f.dateRange?.start ? sql`AND ss.created_at_epoch >= ${f.dateRange.start}` : sql``}
          ${f.dateRange?.end ? sql`AND ss.created_at_epoch <= ${f.dateRange.end}` : sql``}
        ORDER BY ss.created_at_epoch DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    }

    return await sql`
      SELECT ss.*, ts_rank(ss.fts_document, plainto_tsquery('english', ${query})) AS rank
      FROM session_summaries ss
      WHERE ss.fts_document @@ plainto_tsquery('english', ${query})
        ${f.project ? sql`AND ss.project = ${f.project}` : sql``}
        ${f.dateRange?.start ? sql`AND ss.created_at_epoch >= ${f.dateRange.start}` : sql``}
        ${f.dateRange?.end ? sql`AND ss.created_at_epoch <= ${f.dateRange.end}` : sql``}
      ORDER BY rank DESC, ss.created_at_epoch DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
  }

  async searchUserPrompts(
    query: string | undefined,
    options: SearchOptions = {},
  ): Promise<any[]> {
    const sql = this.sql;
    const f = options.filters ?? {};
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    if (!query) {
      return await sql`
        SELECT up.*, 0::float AS rank
        FROM user_prompts up
        WHERE TRUE
          ${f.dateRange?.start ? sql`AND up.created_at_epoch >= ${f.dateRange.start}` : sql``}
          ${f.dateRange?.end ? sql`AND up.created_at_epoch <= ${f.dateRange.end}` : sql``}
        ORDER BY up.created_at_epoch DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    }

    return await sql`
      SELECT up.*, ts_rank(up.fts_document, plainto_tsquery('english', ${query})) AS rank
      FROM user_prompts up
      WHERE up.fts_document @@ plainto_tsquery('english', ${query})
        ${f.dateRange?.start ? sql`AND up.created_at_epoch >= ${f.dateRange.start}` : sql``}
        ${f.dateRange?.end ? sql`AND up.created_at_epoch <= ${f.dateRange.end}` : sql``}
      ORDER BY rank DESC, up.created_at_epoch DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
  }

  close(): void {
    // Connection is owned by PostgresClient; nothing to do here.
  }
}
