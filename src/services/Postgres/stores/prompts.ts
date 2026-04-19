/**
 * User prompts — Postgres writes.
 *
 * Conflict target: UNIQUE (content_session_id, prompt_number).
 * Action: DO NOTHING (replay from hook delivery is idempotent).
 */

type SqlHandle = any;

export async function storeUserPrompt(
  sql: SqlHandle,
  contentSessionId: string,
  promptNumber: number,
  promptText: string,
): Promise<number | null> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  const inserted = await sql`
    INSERT INTO user_prompts (
      content_session_id, prompt_number, prompt_text, created_at, created_at_epoch
    )
    VALUES (${contentSessionId}, ${promptNumber}, ${promptText}, ${nowIso}, ${now})
    ON CONFLICT (content_session_id, prompt_number) DO NOTHING
    RETURNING id
  `;

  if (inserted.length > 0) return Number(inserted[0].id);

  const existing = await sql`
    SELECT id FROM user_prompts
    WHERE content_session_id = ${contentSessionId} AND prompt_number = ${promptNumber}
    LIMIT 1
  `;
  return existing.length > 0 ? Number(existing[0].id) : null;
}

export async function getUserPromptsBySession(
  sql: SqlHandle,
  contentSessionId: string,
): Promise<any[]> {
  return await sql`
    SELECT * FROM user_prompts
    WHERE content_session_id = ${contentSessionId}
    ORDER BY prompt_number ASC
  `;
}

export async function getAllRecentUserPrompts(
  sql: SqlHandle,
  limit: number = 100,
): Promise<any[]> {
  return await sql`
    SELECT up.*, s.project, COALESCE(s.platform_source, 'claude') AS platform_source
    FROM user_prompts up
    LEFT JOIN sdk_sessions s ON s.content_session_id = up.content_session_id
    ORDER BY up.created_at_epoch DESC
    LIMIT ${limit}
  `;
}
