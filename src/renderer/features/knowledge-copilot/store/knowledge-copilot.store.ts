/**
 * KnowledgeCopilot Store
 *
 * Manages KnowledgeCopilot indexing/search state and orchestration-level cache metadata.
 */

import { defineStore } from 'pinia';
import { ref } from 'vue';
import { knowledgeCopilotService } from '../services/knowledge-copilot.service';
import { createLogger } from '@renderer/features/logger';
import { getErrorMessage } from '@shared/utils/error.utils';
import { useSettingsStore } from '../../settings/store/settings.store';
import { normalizeKnowledgeCopilotRebuildConcurrency } from '@shared/knowledge-copilot.constants';

const knowledgeCopilotLogger = createLogger('KnowledgeCopilotStore');

export interface TextChunk {
  id: string;
  noteId: string;
  content: string;
  startPos: number;
  endPos: number;
  metadata?: Record<string, string | number | boolean | null>;
}

export interface IndexStatus {
  isIndexing: boolean;
  indexedNotes: number;
  totalNotes: number;
  totalChunks: number;
  progress: number;
  lastIndexedAt: number | null;
  rebuildStartedAt: number | null;
  lastRebuildDurationMs: number | null;
  error: string | null;
  lastRebuildResult: 'success' | 'partial-failure' | 'failure' | null;
  rebuildReason: 'manual' | 'auto-index' | null;
  skippedNotes: number;
}

interface NoteIndexPayload {
  id: string;
  title: string;
  content: string;
}

interface StatusCachePayload {
  timestamp: number;
  isInitialized: boolean;
  totalChunks: number;
  tableName?: string;
  error?: string;
}

const STATUS_CACHE_TTL_MS = 12_000;

function hashText(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function embeddingIdentity(settings: ReturnType<typeof useSettingsStore>): string {
  const { embeddingSourceId, embeddingModel } = settings.config.knowledgeCopilot;
  const source = settings.config.aiSources.sources.find(item => item.id === embeddingSourceId);
  return JSON.stringify([embeddingSourceId, source?.provider, hashText(source?.baseUrl || ''), embeddingModel]);
}

function buildIndexSignature(
  note: NoteIndexPayload,
  chunkSize: number,
  chunkOverlap: number,
  embeddingModel: string,
): string {
  const contentHash = hashText(`${note.title || ''}\u001E${note.content || ''}`);
  return [embeddingModel, String(chunkSize), String(chunkOverlap), contentHash].join('\u001F');
}

async function runWithConcurrency<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  if (tasks.length === 0) {
    return [];
  }

  const safeConcurrency = Math.min(tasks.length, Math.max(1, Math.trunc(concurrency)));
  const results = new Array<T>(tasks.length);
  let nextIndex = 0;

  const workers = Array.from({ length: safeConcurrency }, async () => {
    while (true) {
      const current = nextIndex;
      nextIndex += 1;
      if (current >= tasks.length) {
        break;
      }
      results[current] = await tasks[current]();
    }
  });

  await Promise.all(workers);
  return results;
}

export const useKnowledgeCopilotStore = defineStore('knowledgeCopilot', () => {
  const indexStatus = ref<IndexStatus>({
    isIndexing: false,
    indexedNotes: 0,
    totalNotes: 0,
    totalChunks: 0,
    progress: 0,
    lastIndexedAt: null,
    rebuildStartedAt: null,
    lastRebuildDurationMs: null,
    error: null,
    lastRebuildResult: null,
    rebuildReason: null,
    skippedNotes: 0,
  });

  const statusCache = ref<StatusCachePayload | null>(null);

  const indexNote = async (
    noteId: string,
    noteTitle: string,
    content: string,
    chunkSize: number,
    chunkOverlap: number,
  ) => {
    try {
      const result = await knowledgeCopilotService.indexNote({
        noteId,
        noteTitle,
        content,
        chunkSize,
        chunkOverlap,
      });

      if (!result.success) {
        throw new Error(result.error || 'Failed to index note');
      }

      knowledgeCopilotLogger.info(`Indexed note: ${noteId}, chunks: ${result.chunksIndexed}`);
      const lastIndexedDate = Date.now();
      indexStatus.value.lastIndexedAt = lastIndexedDate;

      const settingsStore = useSettingsStore();
      const knowledgeCopilotConfig = settingsStore.config.knowledgeCopilot;
      const previousChunkCounts = knowledgeCopilotConfig.indexChunkCounts || {};
      const previousSignatures = knowledgeCopilotConfig.indexSignatures || {};
      const previousCount = Number(previousChunkCounts[noteId] || 0);
      const nextCount = Number(result.chunksIndexed || 0);
      const nextTotalChunks = Math.max(0, Number(knowledgeCopilotConfig.cachedTotalChunks || 0) - previousCount + nextCount);
      const nextSignature = buildIndexSignature(
        { id: noteId, title: noteTitle, content },
        chunkSize,
        chunkOverlap,
        embeddingIdentity(settingsStore),
      );

      await settingsStore.persistence.save({
        knowledgeCopilot: {
          ...knowledgeCopilotConfig,
          lastIndexedAt: lastIndexedDate,
          indexSignatures: {
            ...previousSignatures,
            [noteId]: nextSignature,
          },
          indexChunkCounts: {
            ...previousChunkCounts,
            [noteId]: nextCount,
          },
          cachedTotalChunks: nextTotalChunks,
        },
      });

      indexStatus.value.totalChunks = nextTotalChunks;
      statusCache.value = {
        timestamp: Date.now(),
        isInitialized: true,
        totalChunks: nextTotalChunks,
      };
    } catch (error) {
      knowledgeCopilotLogger.error(`Failed to index note ${noteId}: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  const rebuildIndex = async (
    notes: NoteIndexPayload[],
    chunkSize: number,
    chunkOverlap: number,
    reason: IndexStatus['rebuildReason'] = 'manual',
    fullRebuild = false,
  ) => {
    if (indexStatus.value.isIndexing) return;
    const settingsStore = useSettingsStore();
    const knowledgeCopilotConfig = settingsStore.config.knowledgeCopilot;
    const embeddingModel = embeddingIdentity(settingsStore);
    const embeddingSource = settingsStore.config.aiSources.sources.find(
      source => source.id === knowledgeCopilotConfig.embeddingSourceId,
    );
    const rebuildConcurrency = normalizeKnowledgeCopilotRebuildConcurrency(
      knowledgeCopilotConfig.rebuildConcurrency,
      embeddingSource?.provider,
    );
    const previousSignatures = { ...(knowledgeCopilotConfig.indexSignatures || {}) };
    const previousChunkCounts = { ...(knowledgeCopilotConfig.indexChunkCounts || {}) };
    const rebuildStartedAt = Date.now();

    indexStatus.value.isIndexing = true;
    indexStatus.value.error = null;
    indexStatus.value.totalNotes = notes.length;
    indexStatus.value.indexedNotes = 0;
    indexStatus.value.totalChunks = Number(knowledgeCopilotConfig.cachedTotalChunks || 0);
    indexStatus.value.progress = 0;
    indexStatus.value.rebuildStartedAt = rebuildStartedAt;
    indexStatus.value.lastRebuildDurationMs = null;
    indexStatus.value.lastRebuildResult = null;
    indexStatus.value.rebuildReason = reason;
    indexStatus.value.skippedNotes = 0;
    statusCache.value = null;

    try {
      const initialized = await knowledgeCopilotService.initialize();
      if (!initialized.success) {
        throw new Error(initialized.error || 'Failed to initialize knowledge index');
      }

      let effectiveFullRebuild = fullRebuild;
      if (!fullRebuild) {
        const actualStatus = await knowledgeCopilotService.getStatus();
        const actualTotalChunks = Number(actualStatus.totalChunks);
        const signatureNoteIds = Object.keys(previousSignatures);
        const chunkCountNoteIds = Object.keys(previousChunkCounts);
        const expectedTotalChunks = signatureNoteIds.reduce(
          (total, noteId) => total + Number(previousChunkCounts[noteId] || 0),
          0,
        );
        const signatureNoteIdSet = new Set(signatureNoteIds);
        const hasIncompleteMetadata = signatureNoteIds.some(
          noteId => !Object.prototype.hasOwnProperty.call(previousChunkCounts, noteId),
        ) || chunkCountNoteIds.some(noteId => !signatureNoteIdSet.has(noteId));
        const hasInvalidUnchangedNote = notes.some((note) => {
          if (!note.content.trim()) {
            return false;
          }
          const signature = buildIndexSignature(note, chunkSize, chunkOverlap, embeddingModel);
          return previousSignatures[note.id] === signature
            && Number(previousChunkCounts[note.id] || 0) <= 0;
        });
        const hasInvalidStatus = !actualStatus.success
          || Boolean(actualStatus.error)
          || !Number.isFinite(actualTotalChunks)
          || actualTotalChunks < 0;

        if (hasInvalidStatus) throw new Error(actualStatus.error || 'Failed to verify index status');
        effectiveFullRebuild = Boolean(actualStatus.pendingRebuild)
          || hasIncompleteMetadata
          || hasInvalidUnchangedNote
          || actualTotalChunks !== expectedTotalChunks;

        if (effectiveFullRebuild) {
          knowledgeCopilotLogger.warn(
            `Incremental index metadata is inconsistent; falling back to a full rebuild: actual=${actualTotalChunks}, expected=${expectedTotalChunks}, invalidStatus=${hasInvalidStatus}, incompleteMetadata=${hasIncompleteMetadata}, invalidUnchangedNote=${hasInvalidUnchangedNote}`,
          );
        }
      }

      const currentById = new Map<string, NoteIndexPayload>();
      for (const note of notes) {
        currentById.set(note.id, note);
      }

      const staleNoteIds = effectiveFullRebuild
        ? []
        : Object.keys(previousSignatures).filter((noteId) => !currentById.has(noteId));
      if (staleNoteIds.length > 0) {
        await runWithConcurrency(
          staleNoteIds.map((noteId) => async () => {
            const result = await knowledgeCopilotService.deleteNoteIndex(noteId);
            if (!result.success) throw new Error(result.error || 'Failed to delete note index');
            return noteId;
          }),
          rebuildConcurrency,
        );
      }

      const nextSignatures: Record<string, string> = Object.create(null);
      const nextChunkCounts: Record<string, number> = Object.create(null);
      let cachedTotalChunks = 0;

      for (const note of notes) {
        const signature = buildIndexSignature(note, chunkSize, chunkOverlap, embeddingModel);
        nextSignatures[note.id] = signature;

        const previousSignature = effectiveFullRebuild ? undefined : previousSignatures[note.id];
        const previousCount = effectiveFullRebuild ? 0 : Number(previousChunkCounts[note.id] || 0);
        if (!effectiveFullRebuild && previousSignature === signature) {
          nextChunkCounts[note.id] = previousCount;
          cachedTotalChunks += previousCount;
        }
      }

      let rebuildId: string | undefined;
      if (effectiveFullRebuild) {
        const manifest = Object.fromEntries(notes.filter(note => note.content.trim())
          .map(note => [note.id, nextSignatures[note.id]]));
        const stage = await knowledgeCopilotService.beginRebuild(manifest);
        if (!stage.success || !stage.id || !stage.counts) throw new Error(stage.error || 'Cannot stage index');
        rebuildId = stage.id;
        for (const note of notes) {
          const count = Object.hasOwn(stage.counts, note.id) ? stage.counts[note.id] : 0;
          if (count > 0 || !note.content.trim()) {
            nextChunkCounts[note.id] = count;
            cachedTotalChunks += count;
          }
        }
      }

      const notesToReindex = notes.filter((note) => {
        const signature = nextSignatures[note.id];
        if (effectiveFullRebuild) {
          return nextChunkCounts[note.id] === undefined;
        }
        return previousSignatures[note.id] !== signature;
      });

      const totalWork = notesToReindex.length;
      const processedCounter = { value: 0 };
      const successCounter = { value: 0 };
      const failCounter = { value: 0 };

      const updateProgress = () => {
        indexStatus.value.indexedNotes = successCounter.value;
        indexStatus.value.skippedNotes = notes.length - totalWork;
        indexStatus.value.progress = totalWork === 0
          ? 100
          : Math.round((processedCounter.value / totalWork) * 100);
      };

      updateProgress();

      await runWithConcurrency(
        notesToReindex.map((note) => async () => {
          try {
            const res = await knowledgeCopilotService.indexNote({
              rebuildId,
              noteId: note.id,
              noteTitle: note.title,
              content: note.content,
              chunkSize,
              chunkOverlap,
            });

            if (!res.success) {
              throw new Error(res.error || 'Failed to index note');
            }

            const chunksIndexed = Number(res.chunksIndexed || 0);
            nextChunkCounts[note.id] = chunksIndexed;
            cachedTotalChunks += chunksIndexed;
            successCounter.value += 1;
          } catch (error) {
            failCounter.value += 1;
            nextSignatures[note.id] = 'retry';
            nextChunkCounts[note.id] = previousChunkCounts[note.id] ?? 0;
            cachedTotalChunks += nextChunkCounts[note.id];
            knowledgeCopilotLogger.error(`Failed to index note ${note.id}: ${getErrorMessage(error)}`);
          } finally {
            processedCounter.value += 1;
            updateProgress();
          }
        }),
        rebuildConcurrency,
      );

      if (rebuildId) {
        if (failCounter.value > 0) {
          indexStatus.value.lastRebuildResult = successCounter.value || indexStatus.value.skippedNotes
            ? 'partial-failure' : 'failure';
          indexStatus.value.lastRebuildDurationMs = Date.now() - rebuildStartedAt;
          return;
        }
        const current = settingsStore.config.knowledgeCopilot;
        if (embeddingIdentity(settingsStore) !== embeddingModel
          || current.chunkSize !== chunkSize || current.chunkOverlap !== chunkOverlap) {
          throw new Error('Index configuration changed');
        }
        const committed = await knowledgeCopilotService.commitRebuild(rebuildId, cachedTotalChunks);
        if (!committed.success) throw new Error(committed.error || 'Cannot publish rebuilt index');
      }
      const actualStatus = await knowledgeCopilotService.getStatus();
      const actualTotalChunks = Number(actualStatus.totalChunks);
      if (!actualStatus.success || actualStatus.error) {
        throw new Error(actualStatus.error || 'Failed to verify rebuilt index');
      }
      if (!Number.isFinite(actualTotalChunks) || actualTotalChunks < 0) {
        throw new Error('Knowledge index returned an invalid chunk count');
      }
      if (actualTotalChunks !== cachedTotalChunks) {
        throw new Error(
          `Knowledge index chunk count mismatch: actual=${actualTotalChunks}, expected=${cachedTotalChunks}`,
        );
      }
      if (failCounter.value === 0 && actualTotalChunks === 0 && notes.some(note => note.content.trim())) {
        throw new Error('Knowledge index rebuild produced no chunks for non-empty notes');
      }

      const lastIndexedDate = Date.now();
      const rebuildDurationMs = Math.max(0, lastIndexedDate - rebuildStartedAt);
      indexStatus.value.lastIndexedAt = lastIndexedDate;
      indexStatus.value.lastRebuildDurationMs = rebuildDurationMs;
      indexStatus.value.totalChunks = actualTotalChunks;
      indexStatus.value.progress = 100;

      await settingsStore.persistence.save({
        knowledgeCopilot: {
          ...settingsStore.config.knowledgeCopilot,
          lastIndexedAt: lastIndexedDate,
          lastRebuildDurationMs: rebuildDurationMs,
          indexSignatures: nextSignatures,
          indexChunkCounts: nextChunkCounts,
          cachedTotalChunks: actualTotalChunks,
        },
      });

      statusCache.value = {
        timestamp: Date.now(),
        isInitialized: Boolean(actualStatus.isInitialized),
        totalChunks: actualTotalChunks,
        tableName: actualStatus.tableName,
      };

      indexStatus.value.lastRebuildResult = failCounter.value === 0
        ? 'success'
        : (successCounter.value > 0 || indexStatus.value.skippedNotes > 0 ? 'partial-failure' : 'failure');

      knowledgeCopilotLogger.info(
        `${effectiveFullRebuild ? 'Full' : 'Incremental'} index sync finished: changed=${totalWork}, success=${successCounter.value}, failed=${failCounter.value}, skipped=${notes.length - totalWork}, concurrency=${rebuildConcurrency}`,
      );
    } catch (error) {
      const rebuildDurationMs = Math.max(0, Date.now() - rebuildStartedAt);
      indexStatus.value.error = getErrorMessage(error);
      indexStatus.value.lastRebuildDurationMs = rebuildDurationMs;
      indexStatus.value.lastRebuildResult = 'failure';
      statusCache.value = null;
      try {
        await settingsStore.persistence.save({
          knowledgeCopilot: {
            ...settingsStore.config.knowledgeCopilot,
            lastRebuildDurationMs: rebuildDurationMs,
          },
        });
      } catch (durationPersistenceError) {
        knowledgeCopilotLogger.error(
          `Failed to persist rebuild duration: ${getErrorMessage(durationPersistenceError)}`,
        );
      }
      knowledgeCopilotLogger.error(`Failed to rebuild index: ${getErrorMessage(error)}`);
      throw error;
    } finally {
      indexStatus.value.isIndexing = false;
      indexStatus.value.rebuildStartedAt = null;
      if (indexStatus.value.error) {
        indexStatus.value.rebuildReason = null;
      }
    }
  };

  const getStatus = async () => {
    try {
      const settingsStore = useSettingsStore();
      const cachedChunks = Number(settingsStore.config.knowledgeCopilot.cachedTotalChunks || 0);
      if (cachedChunks >= 0) {
        indexStatus.value.totalChunks = cachedChunks;
      }

      const now = Date.now();
      if (statusCache.value && now - statusCache.value.timestamp < STATUS_CACHE_TTL_MS) {
        return {
          success: true,
          isInitialized: statusCache.value.isInitialized,
          totalChunks: statusCache.value.totalChunks,
          tableName: statusCache.value.tableName,
          error: statusCache.value.error,
        };
      }

      const response = await knowledgeCopilotService.getStatus();

      if (response.success) {
        const actualTotalChunks = Number(response.totalChunks || 0);
        indexStatus.value.totalChunks = actualTotalChunks;
        const currentCached = Number(settingsStore.config.knowledgeCopilot.cachedTotalChunks || 0);
        if (actualTotalChunks !== currentCached) {
          await settingsStore.knowledgeCopilot.update('cachedTotalChunks', actualTotalChunks);
        }
        statusCache.value = {
          timestamp: now,
          isInitialized: Boolean(response.isInitialized),
          totalChunks: actualTotalChunks,
          tableName: response.tableName,
          error: response.error,
        };
        knowledgeCopilotLogger.info(`Status: ${response.totalChunks} chunks indexed`);
      }

      return response;
    } catch (error) {
      knowledgeCopilotLogger.error(`Failed to get status: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  const deleteNoteIndex = async (noteId: string) => {
    try {
      const result = await knowledgeCopilotService.deleteNoteIndex(noteId);

      if (!result.success) {
        throw new Error(result.error || 'Failed to delete note index');
      }

      const settingsStore = useSettingsStore();
      const knowledgeCopilotConfig = settingsStore.config.knowledgeCopilot;
      const nextSignatures = { ...(knowledgeCopilotConfig.indexSignatures || {}) };
      const nextChunkCounts = { ...(knowledgeCopilotConfig.indexChunkCounts || {}) };
      const removedChunks = Number(nextChunkCounts[noteId] || 0);
      delete nextSignatures[noteId];
      delete nextChunkCounts[noteId];
      const nextTotalChunks = Math.max(0, Number(knowledgeCopilotConfig.cachedTotalChunks || 0) - removedChunks);

      await settingsStore.persistence.save({
        knowledgeCopilot: {
          ...knowledgeCopilotConfig,
          indexSignatures: nextSignatures,
          indexChunkCounts: nextChunkCounts,
          cachedTotalChunks: nextTotalChunks,
        },
      });

      indexStatus.value.totalChunks = nextTotalChunks;
      statusCache.value = {
        timestamp: Date.now(),
        isInitialized: true,
        totalChunks: nextTotalChunks,
      };

      knowledgeCopilotLogger.info(`Deleted index for note: ${noteId}`);
    } catch (error) {
      knowledgeCopilotLogger.error(`Failed to delete note index ${noteId}: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  const clearIndex = async () => {
    try {
      const result = await knowledgeCopilotService.clearIndex();

      if (!result.success) {
        throw new Error(result.error || 'Failed to clear index');
      }

      indexStatus.value.totalChunks = 0;
      indexStatus.value.indexedNotes = 0;
      indexStatus.value.lastIndexedAt = null;
      indexStatus.value.rebuildStartedAt = null;
      indexStatus.value.lastRebuildDurationMs = null;
      indexStatus.value.progress = 0;
      indexStatus.value.lastRebuildResult = null;
      indexStatus.value.skippedNotes = 0;

      const settingsStore = useSettingsStore();
      await settingsStore.persistence.save({
        knowledgeCopilot: {
          ...settingsStore.config.knowledgeCopilot,
          lastIndexedAt: indexStatus.value.lastIndexedAt,
          lastRebuildDurationMs: null,
          indexSignatures: {},
          indexChunkCounts: {},
          cachedTotalChunks: 0,
        },
      });

      statusCache.value = {
        timestamp: Date.now(),
        isInitialized: true,
        totalChunks: 0,
      };

      knowledgeCopilotLogger.info('Cleared all index data');
    } catch (error) {
      knowledgeCopilotLogger.error(`Failed to clear index: ${getErrorMessage(error)}`);
      throw error;
    }
  };

  return {
    indexStatus,
    indexNote,
    rebuildIndex,
    getStatus,
    deleteNoteIndex,
    clearIndex,
  };
});

