/**
 * Cross-boundary transactions (Postgres).
 *
 * Mirrors src/services/sqlite/transactions.ts:
 *   * storeObservationsAndMarkComplete — observations + summary + mark pending msg processed.
 *   * storeObservations                — observations + summary (no message tracking).
 *
 * Atomicity is provided by `postgres` lib's `sql.begin(async tx => ...)`.
 * Inside the txn, we rely on ON CONFLICT clauses so concurrent writers are safe.
 */

import type { ObservationInput } from '../../sqlite/observations/types.js';
import type { SummaryInput } from '../../sqlite/summaries/types.js';
import { storeObservationsBatch } from './observations.js';

type SqlHandle = any;

export interface StoreObservationsResult {
  observationIds: number[];
  summaryId: number | null;
  createdAtEpoch: number;
}

export async function storeObservations(
  sql: SqlHandle,
  memorySessionId: string,
  project: string,
  observations: ObservationInput[],
  summary: SummaryInput | null,
  promptNumber?: number,
  discoveryTokens: number = 0,
  overrideTimestampEpoch?: number,
): Promise<StoreObservationsResult> {
  const timestampEpoch = overrideTimestampEpoch ?? Date.now();
  const timestampIso = new Date(timestampEpoch).toISOString();

  return await sql.begin(async (tx: SqlHandle) => {
    const obs = await storeObservationsBatch(
      tx,
      memorySessionId,
      project,
      observations,
      promptNumber,
      discoveryTokens,
      timestampEpoch,
    );

    let summaryId: number | null = null;
    if (summary) {
      const inserted = await tx`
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
      if (inserted.length > 0) {
        summaryId = Number(inserted[0].id);
      } else {
        const existing = await tx`
          SELECT id FROM session_summaries
          WHERE memory_session_id = ${memorySessionId}
            AND prompt_number IS NOT DISTINCT FROM ${promptNumber ?? null}
          LIMIT 1
        `;
        summaryId = existing.length > 0 ? Number(existing[0].id) : null;
      }
    }

    return {
      observationIds: obs.map((o) => o.id),
      summaryId,
      createdAtEpoch: timestampEpoch,
    };
  });
}

export async function storeObservationsAndMarkComplete(
  sql: SqlHandle,
  memorySessionId: string,
  project: string,
  observations: ObservationInput[],
  summary: SummaryInput | null,
  messageId: number,
  promptNumber?: number,
  discoveryTokens: number = 0,
  overrideTimestampEpoch?: number,
): Promise<StoreObservationsResult> {
  const timestampEpoch = overrideTimestampEpoch ?? Date.now();
  const timestampIso = new Date(timestampEpoch).toISOString();

  return await sql.begin(async (tx: SqlHandle) => {
    const obs = await storeObservationsBatch(
      tx,
      memorySessionId,
      project,
      observations,
      promptNumber,
      discoveryTokens,
      timestampEpoch,
    );

    let summaryId: number | null = null;
    if (summary) {
      const inserted = await tx`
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
      if (inserted.length > 0) {
        summaryId = Number(inserted[0].id);
      } else {
        const existing = await tx`
          SELECT id FROM session_summaries
          WHERE memory_session_id = ${memorySessionId}
            AND prompt_number IS NOT DISTINCT FROM ${promptNumber ?? null}
          LIMIT 1
        `;
        summaryId = existing.length > 0 ? Number(existing[0].id) : null;
      }
    }

    await tx`
      UPDATE pending_messages
      SET status = 'processed',
          completed_at_epoch = ${timestampEpoch},
          tool_input = NULL,
          tool_response = NULL
      WHERE id = ${messageId} AND status = 'processing'
    `;

    return {
      observationIds: obs.map((o) => o.id),
      summaryId,
      createdAtEpoch: timestampEpoch,
    };
  });
}
