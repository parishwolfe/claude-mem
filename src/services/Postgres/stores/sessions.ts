/**
 * SDK sessions — Postgres writes.
 *
 * Conflict target: UNIQUE (content_session_id).
 * Action: DO NOTHING (first hook to create the session wins). This collapses
 * the select-then-insert dance from the SQLite path into a single round-trip
 * that is also safe under team-wide concurrent hook fire.
 */

import { normalizePlatformSource } from '../../../shared/platform-source.js';

type SqlHandle = any;

export interface SdkSessionRow {
  id: number;
  content_session_id: string;
  memory_session_id: string | null;
  project: string;
  platform_source: string;
  custom_title: string | null;
  user_prompt: string | null;
  worker_port: number | null;
  prompt_counter: number;
  started_at: string;
  started_at_epoch: number;
  completed_at: string | null;
  completed_at_epoch: number | null;
  failed_at_epoch: number | null;
  status: 'active' | 'completed' | 'failed';
}

export interface CreateSessionArgs {
  contentSessionId: string;
  project: string;
  userPrompt?: string;
  memorySessionId?: string;
  customTitle?: string;
  platformSource?: string;
  workerPort?: number;
}

export async function createSDKSession(
  sql: SqlHandle,
  args: CreateSessionArgs,
): Promise<SdkSessionRow> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const platform = args.platformSource
    ? normalizePlatformSource(args.platformSource)
    : 'claude';

  const inserted = await sql`
    INSERT INTO sdk_sessions (
      content_session_id, memory_session_id, project, platform_source,
      custom_title, user_prompt, worker_port, prompt_counter,
      started_at, started_at_epoch, status
    )
    VALUES (
      ${args.contentSessionId}, ${args.memorySessionId ?? null}, ${args.project},
      ${platform}, ${args.customTitle ?? null}, ${args.userPrompt ?? null},
      ${args.workerPort ?? null}, 0, ${nowIso}, ${now}, 'active'
    )
    ON CONFLICT (content_session_id) DO NOTHING
    RETURNING *
  `;

  if (inserted.length > 0) return inserted[0];

  const existing = await sql`
    SELECT * FROM sdk_sessions WHERE content_session_id = ${args.contentSessionId} LIMIT 1
  `;
  if (existing.length === 0) {
    throw new Error(`Session creation failed: ${args.contentSessionId}`);
  }
  return existing[0];
}

export async function updateMemorySessionId(
  sql: SqlHandle,
  sessionDbId: number,
  memorySessionId: string | null,
): Promise<void> {
  await sql`
    UPDATE sdk_sessions SET memory_session_id = ${memorySessionId} WHERE id = ${sessionDbId}
  `;
}

export async function markSessionCompleted(sql: SqlHandle, sessionDbId: number): Promise<void> {
  const now = Date.now();
  await sql`
    UPDATE sdk_sessions
    SET status = 'completed', completed_at = ${new Date(now).toISOString()}, completed_at_epoch = ${now}
    WHERE id = ${sessionDbId}
  `;
}

export async function markSessionFailed(sql: SqlHandle, sessionDbId: number): Promise<void> {
  const now = Date.now();
  await sql`
    UPDATE sdk_sessions SET status = 'failed', failed_at_epoch = ${now} WHERE id = ${sessionDbId}
  `;
}

export async function getSessionById(
  sql: SqlHandle,
  sessionDbId: number,
): Promise<SdkSessionRow | null> {
  const rows = await sql`SELECT * FROM sdk_sessions WHERE id = ${sessionDbId} LIMIT 1`;
  return rows.length > 0 ? rows[0] : null;
}

export async function getSessionByContentSessionId(
  sql: SqlHandle,
  contentSessionId: string,
): Promise<SdkSessionRow | null> {
  const rows = await sql`
    SELECT * FROM sdk_sessions WHERE content_session_id = ${contentSessionId} LIMIT 1
  `;
  return rows.length > 0 ? rows[0] : null;
}

export async function getAllProjects(
  sql: SqlHandle,
  platformSource?: string,
): Promise<string[]> {
  const rows = platformSource
    ? await sql`
        SELECT DISTINCT project FROM sdk_sessions
        WHERE platform_source = ${normalizePlatformSource(platformSource)}
        ORDER BY project
      `
    : await sql`SELECT DISTINCT project FROM sdk_sessions ORDER BY project`;
  return rows.map((r: any) => r.project);
}
