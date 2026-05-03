/**
 * PostgresSessionStore — the Postgres-backed equivalent of SessionStore.
 *
 * Exposes the subset of methods that worker hot paths actually call:
 *   * Session lifecycle (create / update memory id / mark complete / get by id)
 *   * Observation + summary writes (via ON CONFLICT)
 *   * Recent lists for the viewer UI
 *   * User prompt storage
 *
 * Methods not yet ported throw a clear "not implemented in Postgres mode" error
 * so reviewers can see exactly where to extend next. All parity can be added
 * incrementally without touching the SQLite tree.
 */

import type { PostgresClient } from './PostgresClient.js';
import type { ObservationInput } from '../sqlite/observations/types.js';
import type { SummaryInput } from '../sqlite/summaries/types.js';
import type { PendingMessage } from '../worker-types.js';
import * as sessionsStore from './stores/sessions.js';
import * as observationsStore from './stores/observations.js';
import * as summariesStore from './stores/summaries.js';
import * as promptsStore from './stores/prompts.js';
import * as pendingStore from './stores/pending-messages.js';
import {
  storeObservations as txStoreObservations,
  storeObservationsAndMarkComplete as txStoreAndMark,
  type StoreObservationsResult,
} from './stores/transactions.js';

type SqlHandle = any;

export class PostgresSessionStore {
  constructor(private readonly client: PostgresClient) {}

  private get sql(): SqlHandle {
    if (!this.client.sql) throw new Error('PostgresSessionStore: client not connected');
    return this.client.sql;
  }

  // ----- Session lifecycle -------------------------------------------------

  async createSDKSession(
    contentSessionId: string,
    project: string,
    userPrompt?: string,
    memorySessionId?: string,
    customTitle?: string,
    platformSource?: string,
    workerPort?: number,
  ): Promise<sessionsStore.SdkSessionRow> {
    return await sessionsStore.createSDKSession(this.sql, {
      contentSessionId,
      project,
      userPrompt,
      memorySessionId,
      customTitle,
      platformSource,
      workerPort,
    });
  }

  async updateMemorySessionId(sessionDbId: number, memorySessionId: string | null): Promise<void> {
    await sessionsStore.updateMemorySessionId(this.sql, sessionDbId, memorySessionId);
  }

  async markSessionCompleted(sessionDbId: number): Promise<void> {
    await sessionsStore.markSessionCompleted(this.sql, sessionDbId);
  }

  async markSessionFailed(sessionDbId: number): Promise<void> {
    await sessionsStore.markSessionFailed(this.sql, sessionDbId);
  }

  async getSessionById(sessionDbId: number): Promise<sessionsStore.SdkSessionRow | null> {
    return await sessionsStore.getSessionById(this.sql, sessionDbId);
  }

  async getSessionByContentSessionId(
    contentSessionId: string,
  ): Promise<sessionsStore.SdkSessionRow | null> {
    return await sessionsStore.getSessionByContentSessionId(this.sql, contentSessionId);
  }

  async getAllProjects(platformSource?: string): Promise<string[]> {
    return await sessionsStore.getAllProjects(this.sql, platformSource);
  }

  // ----- Observations + summaries -----------------------------------------

  async storeObservation(
    memorySessionId: string,
    project: string,
    observation: ObservationInput,
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number,
  ) {
    return await observationsStore.storeObservation(
      this.sql,
      memorySessionId,
      project,
      observation,
      promptNumber,
      discoveryTokens,
      overrideTimestampEpoch,
    );
  }

  async storeSummary(
    memorySessionId: string,
    project: string,
    summary: SummaryInput,
    promptNumber: number | undefined,
    discoveryTokens: number,
    timestampEpoch: number,
  ): Promise<number | null> {
    return await summariesStore.storeSummary(
      this.sql,
      memorySessionId,
      project,
      summary,
      promptNumber,
      discoveryTokens,
      timestampEpoch,
    );
  }

  /** Atomic observation + summary + message-complete update (team-safe via ON CONFLICT). */
  async storeObservationsAndMarkComplete(
    memorySessionId: string,
    project: string,
    observations: ObservationInput[],
    summary: SummaryInput | null,
    messageId: number,
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number,
  ): Promise<StoreObservationsResult> {
    return await txStoreAndMark(
      this.sql,
      memorySessionId,
      project,
      observations,
      summary,
      messageId,
      promptNumber,
      discoveryTokens,
      overrideTimestampEpoch,
    );
  }

  async storeObservations(
    memorySessionId: string,
    project: string,
    observations: ObservationInput[],
    summary: SummaryInput | null,
    promptNumber?: number,
    discoveryTokens: number = 0,
    overrideTimestampEpoch?: number,
  ): Promise<StoreObservationsResult> {
    return await txStoreObservations(
      this.sql,
      memorySessionId,
      project,
      observations,
      summary,
      promptNumber,
      discoveryTokens,
      overrideTimestampEpoch,
    );
  }

  // ----- Recent reads for the viewer UI -----------------------------------

  async getRecentObservations(project: string, limit: number = 20): Promise<any[]> {
    return await observationsStore.getRecentObservations(this.sql, project, limit);
  }

  async getAllRecentObservations(limit: number = 100): Promise<any[]> {
    return await observationsStore.getAllRecentObservations(this.sql, limit);
  }

  async getRecentSummaries(project: string, limit: number = 10): Promise<any[]> {
    return await summariesStore.getRecentSummaries(this.sql, project, limit);
  }

  async getAllRecentSummaries(limit: number = 50): Promise<any[]> {
    return await summariesStore.getAllRecentSummaries(this.sql, limit);
  }

  async getAllRecentUserPrompts(limit: number = 100): Promise<any[]> {
    return await promptsStore.getAllRecentUserPrompts(this.sql, limit);
  }

  // ----- User prompts -----------------------------------------------------

  async storeUserPrompt(
    contentSessionId: string,
    promptNumber: number,
    promptText: string,
  ): Promise<number | null> {
    return await promptsStore.storeUserPrompt(
      this.sql,
      contentSessionId,
      promptNumber,
      promptText,
    );
  }

  async getUserPromptsBySession(contentSessionId: string): Promise<any[]> {
    return await promptsStore.getUserPromptsBySession(this.sql, contentSessionId);
  }

  // ----- Pending message queue --------------------------------------------

  async enqueueMessage(
    sessionDbId: number,
    contentSessionId: string,
    message: PendingMessage,
  ): Promise<number> {
    return await pendingStore.enqueue(this.sql, sessionDbId, contentSessionId, message);
  }

  async claimNextMessage(sessionDbId: number) {
    return await pendingStore.claimNextMessage(this.sql, sessionDbId);
  }

  async confirmProcessed(messageId: number): Promise<void> {
    await pendingStore.confirmProcessed(this.sql, messageId);
  }

  async hasAnyPendingWork(): Promise<boolean> {
    return await pendingStore.hasAnyPendingWork(this.sql);
  }

  async getSessionsWithPendingMessages(): Promise<number[]> {
    return await pendingStore.getSessionsWithPendingMessages(this.sql);
  }

  async getPendingCount(sessionDbId: number): Promise<number> {
    return await pendingStore.getPendingCount(this.sql, sessionDbId);
  }

  close(): void {
    // The connection is owned by PostgresClient; close is handled at manager level.
  }
}
