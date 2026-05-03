/**
 * Observations — Postgres writes use ON CONFLICT on content_hash.
 *
 * Rationale: the SQLite path (src/services/sqlite/observations/store.ts) does a
 * SELECT-then-INSERT dedup within a 30s window via findDuplicateObservation().
 * For team-shared Postgres, we rely on a UNIQUE (content_hash) constraint +
 * ON CONFLICT DO UPDATE. This makes concurrent writes from multiple workers
 * collapse into a single row naturally; the RETURNING clause gives us the id
 * whether we inserted a new row or matched an existing one.
 */

import { createHash } from 'crypto';
import type { ObservationInput, StoreObservationResult } from '../../sqlite/observations/types.js';

type SqlHandle = any;

export function computeObservationContentHash(
  memorySessionId: string,
  title: string | null,
  narrative: string | null,
): string {
  return createHash('sha256')
    .update([memorySessionId || '', title || '', narrative || ''].join('\x00'))
    .digest('hex')
    .slice(0, 16);
}

export async function storeObservation(
  sql: SqlHandle,
  memorySessionId: string,
  project: string,
  observation: ObservationInput,
  promptNumber?: number,
  discoveryTokens: number = 0,
  overrideTimestampEpoch?: number,
): Promise<StoreObservationResult> {
  const timestampEpoch = overrideTimestampEpoch ?? Date.now();
  const timestampIso = new Date(timestampEpoch).toISOString();
  const contentHash = computeObservationContentHash(
    memorySessionId,
    observation.title,
    observation.narrative,
  );

  const rows = await sql`
    INSERT INTO observations (
      memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
      files_read, files_modified, prompt_number, discovery_tokens, content_hash,
      created_at, created_at_epoch
    )
    VALUES (
      ${memorySessionId}, ${project}, ${observation.type}, ${observation.title},
      ${observation.subtitle}, ${JSON.stringify(observation.facts)}, ${observation.narrative},
      ${JSON.stringify(observation.concepts)}, ${JSON.stringify(observation.files_read)},
      ${JSON.stringify(observation.files_modified)}, ${promptNumber ?? null},
      ${discoveryTokens}, ${contentHash}, ${timestampIso}, ${timestampEpoch}
    )
    ON CONFLICT (content_hash) DO UPDATE
      SET discovery_tokens = observations.discovery_tokens + EXCLUDED.discovery_tokens
    RETURNING id, created_at_epoch
  `;

  const row = rows[0];
  return {
    id: Number(row.id),
    createdAtEpoch: Number(row.created_at_epoch),
  };
}

/**
 * Store many observations in one round-trip; used by the transactions path.
 * Returns the id + timestamp for each (already-existing or newly-inserted) observation,
 * in the same order as the inputs.
 */
export async function storeObservationsBatch(
  sql: SqlHandle,
  memorySessionId: string,
  project: string,
  observations: ObservationInput[],
  promptNumber: number | undefined,
  discoveryTokens: number,
  timestampEpoch: number,
): Promise<StoreObservationResult[]> {
  const timestampIso = new Date(timestampEpoch).toISOString();
  const results: StoreObservationResult[] = [];
  for (const observation of observations) {
    const contentHash = computeObservationContentHash(
      memorySessionId,
      observation.title,
      observation.narrative,
    );
    const rows = await sql`
      INSERT INTO observations (
        memory_session_id, project, type, title, subtitle, facts, narrative, concepts,
        files_read, files_modified, prompt_number, discovery_tokens, content_hash,
        created_at, created_at_epoch
      )
      VALUES (
        ${memorySessionId}, ${project}, ${observation.type}, ${observation.title},
        ${observation.subtitle}, ${JSON.stringify(observation.facts)}, ${observation.narrative},
        ${JSON.stringify(observation.concepts)}, ${JSON.stringify(observation.files_read)},
        ${JSON.stringify(observation.files_modified)}, ${promptNumber ?? null},
        ${discoveryTokens}, ${contentHash}, ${timestampIso}, ${timestampEpoch}
      )
      ON CONFLICT (content_hash) DO UPDATE
        SET discovery_tokens = observations.discovery_tokens + EXCLUDED.discovery_tokens
      RETURNING id, created_at_epoch
    `;
    results.push({
      id: Number(rows[0].id),
      createdAtEpoch: Number(rows[0].created_at_epoch),
    });
  }
  return results;
}

export async function getRecentObservations(
  sql: SqlHandle,
  project: string,
  limit: number = 20,
): Promise<any[]> {
  return await sql`
    SELECT * FROM observations
    WHERE project = ${project}
    ORDER BY created_at_epoch DESC
    LIMIT ${limit}
  `;
}

export async function getAllRecentObservations(
  sql: SqlHandle,
  limit: number = 100,
): Promise<any[]> {
  return await sql`
    SELECT o.*, COALESCE(s.platform_source, 'claude') AS platform_source
    FROM observations o
    LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
    ORDER BY o.created_at_epoch DESC
    LIMIT ${limit}
  `;
}
