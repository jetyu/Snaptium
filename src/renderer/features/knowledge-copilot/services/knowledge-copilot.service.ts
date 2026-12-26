import {
  electronApi,
  type KnowledgeCopilotWriteMode,
  type KnowledgeCopilotTaskResult,
  type KnowledgeCopilotDecision,
  type KnowledgeAnswerResult,
  type KnowledgeAnswerStreamEvent,
  type KnowledgeCopilotStatusResult,
} from '@renderer/core/bridge/electronApi';
import { createLogger } from '@renderer/features/logger';
import { getErrorMessage } from '@shared/utils/error.utils';
import { KNOWLEDGE_COPILOT_ERROR_MESSAGES } from '../constants/knowledge-copilot.constants';
import type { KnowledgeCopilotConversationContext } from '@shared/knowledge-copilot.constants';

const knowledgeCopilotLogger = createLogger('Renderer:KnowledgeCopilot Service');

interface KnowledgeCopilotConfig {
  enabled?: boolean;
  embeddingSourceId?: string;
}

interface AppConfig {
  knowledgeCopilot?: KnowledgeCopilotConfig;
  noteStorage?: {
    path?: string;
  };
}

export interface IndexNoteRequest {
  rebuildId?: string;
  noteId: string;
  noteTitle: string;
  content: string;
  chunkSize?: number;
  chunkOverlap?: number;
}

/**
 * KnowledgeCopilot Service - Orchestration Layer
 * Handles complex business logic, initialization, and cross-service coordination.
 */
export const knowledgeCopilotService = {
  beginRebuild: electronApi.knowledgeCopilot.beginRebuild,
  commitRebuild: electronApi.knowledgeCopilot.commitRebuild,
  isAvailable(): boolean {
    return electronApi.knowledgeCopilot.isAvailable();
  },

  /**
   * Orchestrate initialization using app settings (Business Logic)
   */
  async initialize(): Promise<{ success: boolean; error?: string }> {
    try {
      const config = await electronApi.settings.getConfig() as unknown as AppConfig;
      if (!config.knowledgeCopilot?.enabled) {
        return { success: false, error: KNOWLEDGE_COPILOT_ERROR_MESSAGES.DISABLED };
      }

      const workspaceRoot = config.noteStorage?.path;
      if (!workspaceRoot) {
        return { success: false, error: KNOWLEDGE_COPILOT_ERROR_MESSAGES.NO_WORKSPACE };
      }

      const result = await electronApi.knowledgeCopilot.initialize();

      return result;
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      knowledgeCopilotLogger.error('KnowledgeCopilot initialization failed', { error: message });
      return { success: false, error: message };
    }
  },

  /**
   * Index a single note (Batch-Atomic call to Main)
   */
  async indexNote(request: IndexNoteRequest): Promise<{ success: boolean; chunksIndexed?: number; error?: string }> {
    return await electronApi.knowledgeCopilot.indexNote({
      ...request,
      chunkSize: request.chunkSize || 500,
      chunkOverlap: request.chunkOverlap ?? 50,
    });
  },

  async answerQuestionStream(
    requestId: string,
    query: string,
    conversationId: string | undefined,
    context: KnowledgeCopilotConversationContext,
    callbacks: {
      onEvent?: (event: KnowledgeAnswerStreamEvent) => void;
      onDelta?: (text: string) => void;
    } = {},
  ): Promise<KnowledgeAnswerResult> {
    let unsubscribe: (() => void) | null = null;

    try {
      unsubscribe = electronApi.knowledgeCopilot.onAnswerQuestionStreamEvent((event) => {
        if (event.requestId !== requestId) {
          return;
        }

        callbacks.onEvent?.(event);
        if (event.type === 'delta') {
          callbacks.onDelta?.(event.text);
        }
      });

      return await electronApi.knowledgeCopilot.answerQuestionStream({ query, requestId, conversationId, context });
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      knowledgeCopilotLogger.error('KnowledgeCopilot streaming question failed', { error: message });
      return {
        success: false,
        error: message,
        answer: undefined,
        sources: [],
        usedSearchFallback: false,
        insufficientEvidence: false,
      };
    } finally {
      unsubscribe?.();
    }
  },

  async cancelAnswerQuestion(requestId: string): Promise<boolean> {
    const normalizedRequestId = requestId.trim();
    if (!normalizedRequestId) {
      return false;
    }

    const result = await electronApi.knowledgeCopilot.cancelAnswerQuestion(normalizedRequestId);
    if (!result.success) {
      throw new Error(result.error || 'Failed to cancel Knowledge Assistant request');
    }
    return result.cancelled;
  },

  async runTask(
    requestId: string,
    task: string,
    writeMode: KnowledgeCopilotWriteMode = 'confirm',
    conversationId?: string,
    context: KnowledgeCopilotConversationContext = { turns: [] },
    decisions?: KnowledgeCopilotDecision[],
  ): Promise<KnowledgeCopilotTaskResult> {
    try {
      return await electronApi.knowledgeCopilot.runTask({ requestId, task, writeMode, conversationId, context, decisions });
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      knowledgeCopilotLogger.error('KnowledgeCopilot agent task failed', { error: message });
      return {
        success: false,
        error: message,
        finalAnswer: undefined,
        steps: [],
        traceEvents: [],
        sources: [],
        writeMode,
        pendingWrites: [],
        executedWrites: [],
        stopReason: undefined,
        conversationId: conversationId ?? '',
        pendingActions: [],
      };
    }
  },

  async cancelTask(requestId: string): Promise<boolean> {
    const normalizedRequestId = requestId.trim();
    if (!normalizedRequestId) {
      return false;
    }

    const result = await electronApi.knowledgeCopilot.cancelTask(normalizedRequestId);
    if (!result.success) {
      throw new Error(result.error || 'Failed to cancel Knowledge Assistant task');
    }
    return result.cancelled;
  },

  async getStatus(): Promise<KnowledgeCopilotStatusResult> {
    return await electronApi.knowledgeCopilot.getStatus();
  },

  async deleteNoteIndex(noteId: string): Promise<{ success: boolean; error?: string }> {
    return await electronApi.knowledgeCopilot.deleteNoteIndex(noteId);
  },

  /**
   * Clear all index data from the vector store
   */
  async clearIndex(): Promise<{ success: boolean; error?: string }> {
    return await electronApi.knowledgeCopilot.clearIndex();
  },
};

