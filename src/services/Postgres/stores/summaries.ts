/**
 * Session summaries — Postgres writes.
 *
 * Conflict target: UNIQUE (memory_session_id, prompt_number).
 * Action: DO NOTHING (first summary wins; duplicates are idempotent no-ops).
 * Returns the id of the row (new or existing) via a fallback SELECT when
 * ON CONFLICT DO NOTHING does not return the existing row.
 */

import type { SummaryInput } from '../../sqlite/summaries/types.js';

type SqlHandle = any;

export async function storeSummary(
  sql: SqlHandle,
  memorySessionId: string,
  project: string,
  summary: SummaryInput,
  promptNumber: number | undefined,
  discoveryTokens: number,
  timestampEpoch: number,
): Promise<number | null> {
  const timestampIso = new Date(timestampEpoch).toISOString();

  const inserted = await sql`
    INSERT INTO session_summaries (
      memory_session_id, project, request, investigated, learned, completed,
      next_steps, notes, prompt_number, discovery_tokens, created_at, created_at_epoch
    )
    VALUES (
      ${memorySessionId}, ${project}, ${summary.request}, ${summary.investigated},
      ${summary.learned}, ${summary.completed}, ${summary.next_steps}, ${summary.notes},
      ${promptNumber ?? null}, ${discoveryTokens}, ${timestampIso}, ${timestampEpoch}
    )
    ON CONFLICT (memory_session_id, prompt_number) DO NOTHING
    RETURNING id
  `;

  if (inserted.length > 0) return Number(inserted[0].id);

  // Conflict hit — fetch the existing row's id so callers get a stable handle.
  const existing = await sql`
    SELECT id FROM session_summaries
    WHERE memory_session_id = ${memorySessionId}
      AND prompt_number IS NOT DISTINCT FROM ${promptNumber ?? null}
    LIMIT 1
  `;
  return existing.length > 0 ? Number(existing[0].id) : null;
}

export async function getRecentSummaries(
  sql: SqlHandle,
  project: string,
  limit: number = 10,
): Promise<any[]> {
  return await sql`
    SELECT * FROM session_summaries
    WHERE project = ${project}
    ORDER BY created_at_epoch DESC
    LIMIT ${limit}
  `;
}

export async function getAllRecentSummaries(
  sql: SqlHandle,
  limit: number = 50,
): Promise<any[]> {
  return await sql`
    SELECT ss.*, COALESCE(s.platform_source, 'claude') AS platform_source
    FROM session_summaries ss
    LEFT JOIN sdk_sessions s ON s.memory_session_id = ss.memory_session_id
    ORDER BY ss.created_at_epoch DESC
    LIMIT ${limit}
  `;
}
