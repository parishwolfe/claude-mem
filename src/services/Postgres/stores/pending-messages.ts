/**
 * Pending messages queue — Postgres implementation.
 *
 * Uses `SELECT ... FOR UPDATE SKIP LOCKED` to claim one message per worker
 * with no polling collisions across a team-shared database. The SQLite path
 * uses a transaction + narrow SELECT; this swap is the same pattern at DB
 * level with proper concurrent-worker safety.
 */

import type { PendingMessage } from '../../worker-types.js';
import { logger } from '../../../utils/logger.js';

type SqlHandle = any;

const STALE_PROCESSING_THRESHOLD_MS = 60_000;

export interface PersistentPendingMessageRow {
  id: number;
  session_db_id: number;
  content_session_id: string;
  message_type: 'observation' | 'summarize';
  tool_name: string | null;
  tool_input: string | null;
  tool_response: string | null;
  cwd: string | null;
  last_assistant_message: string | null;
  prompt_number: number | null;
  status: 'pending' | 'processing' | 'processed' | 'failed';
  retry_count: number;
  created_at_epoch: number;
  started_processing_at_epoch: number | null;
  completed_at_epoch: number | null;
  failed_at_epoch: number | null;
}

export async function enqueue(
  sql: SqlHandle,
  sessionDbId: number,
  contentSessionId: string,
  message: PendingMessage,
): Promise<number> {
  const now = Date.now();
  const rows = await sql`
    INSERT INTO pending_messages (
      session_db_id, content_session_id, message_type,
      tool_name, tool_input, tool_response, cwd,
      last_assistant_message,
      prompt_number, status, retry_count, created_at_epoch
    )
    VALUES (
      ${sessionDbId}, ${contentSessionId}, ${message.type},
      ${message.tool_name ?? null},
      ${message.tool_input ? JSON.stringify(message.tool_input) : null},
      ${message.tool_response ? JSON.stringify(message.tool_response) : null},
      ${message.cwd ?? null},
      ${message.last_assistant_message ?? null},
      ${message.prompt_number ?? null},
      'pending', 0, ${now}
    )
    RETURNING id
  `;
  return Number(rows[0].id);
}

/**
 * Atomically claim the next pending message for this session.
 * Self-heals stale 'processing' messages (>60s) before claiming.
 * Uses FOR UPDATE SKIP LOCKED so concurrent workers never race on the same row.
 */
export async function claimNextMessage(
  sql: SqlHandle,
  sessionDbId: number,
): Promise<PersistentPendingMessageRow | null> {
  return await sql.begin(async (tx: SqlHandle) => {
    const now = Date.now();
    const staleCutoff = now - STALE_PROCESSING_THRESHOLD_MS;

    const resetResult = await tx`
      UPDATE pending_messages
      SET status = 'pending', started_processing_at_epoch = NULL
      WHERE session_db_id = ${sessionDbId}
        AND status = 'processing'
        AND started_processing_at_epoch < ${staleCutoff}
    `;
    if (resetResult.count > 0) {
      logger.info(
        'QUEUE',
        `SELF_HEAL | sessionDbId=${sessionDbId} | recovered ${resetResult.count} stale message(s)`,
      );
    }

    const candidates = await tx`
      SELECT id FROM pending_messages
      WHERE session_db_id = ${sessionDbId} AND status = 'pending'
      ORDER BY id ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `;
    if (candidates.length === 0) return null;

    const claimId = candidates[0].id;
    const claimed = await tx`
      UPDATE pending_messages
      SET status = 'processing', started_processing_at_epoch = ${now}
      WHERE id = ${claimId}
      RETURNING *
    `;
    if (claimed.length === 0) return null;
    logger.info(
      'QUEUE',
      `CLAIMED | sessionDbId=${sessionDbId} | messageId=${claimed[0].id} | type=${claimed[0].message_type}`,
    );
    return claimed[0];
  });
}

export async function confirmProcessed(sql: SqlHandle, messageId: number): Promise<void> {
  await sql`DELETE FROM pending_messages WHERE id = ${messageId}`;
}

export async function getPendingCount(
  sql: SqlHandle,
  sessionDbId: number,
): Promise<number> {
  const rows = await sql`
    SELECT COUNT(*)::bigint AS count FROM pending_messages
    WHERE session_db_id = ${sessionDbId} AND status IN ('pending', 'processing')
  `;
  return Number(rows[0].count);
}

export async function hasAnyPendingWork(sql: SqlHandle): Promise<boolean> {
  const stuckCutoff = Date.now() - 5 * 60 * 1000;
  const reset = await sql`
    UPDATE pending_messages
    SET status = 'pending', started_processing_at_epoch = NULL
    WHERE status = 'processing' AND started_processing_at_epoch < ${stuckCutoff}
  `;
  if (reset.count > 0) {
    logger.info(
      'QUEUE',
      `STUCK_RESET | reset ${reset.count} stuck message(s) older than 5 minutes`,
    );
  }
  const rows = await sql`
    SELECT COUNT(*)::bigint AS count FROM pending_messages
    WHERE status IN ('pending', 'processing')
  `;
  return Number(rows[0].count) > 0;
}

export async function getSessionsWithPendingMessages(sql: SqlHandle): Promise<number[]> {
  const rows = await sql`
    SELECT DISTINCT session_db_id FROM pending_messages
    WHERE status IN ('pending', 'processing')
  `;
  return rows.map((r: any) => Number(r.session_db_id));
}

export function toPendingMessage(row: PersistentPendingMessageRow): PendingMessage {
  return {
    type: row.message_type,
    tool_name: row.tool_name || undefined,
    tool_input: row.tool_input ? JSON.parse(row.tool_input) : undefined,
    tool_response: row.tool_response ? JSON.parse(row.tool_response) : undefined,
    prompt_number: row.prompt_number || undefined,
    cwd: row.cwd || undefined,
    last_assistant_message: row.last_assistant_message || undefined,
  };
}
