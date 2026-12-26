import { loggerService } from '../log/logger.service.js';
import { getErrorMessage } from '../error.service.js';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Document } from '@langchain/core/documents';
import { createProviderEmbeddings, createProviderReranker } from '../ai-provider.service.js';
import type { DocumentInterface } from '@langchain/core/documents';
import type { EmbeddingsInterface } from '@langchain/core/embeddings';
import { VectorStore } from '@langchain/core/vectorstores';
import { VectorStoreService } from './knowledge-copilot-vector-store.service.js';
import type { AiProvider } from '../../../shared/ai-provider.constants.js';

const logger = loggerService.createLogger('Main:KnowledgeCopilotIndexService');

interface SnaptiumVectorFilter {
  keywords?: string;
  noteId?: string;
  threshold?: number;
}

function textMetadata(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numericMetadata(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Adapts LangChain documents and queries to the workspace vector storage service. */
class SnaptiumLanceVectorStore extends VectorStore {
  declare FilterType: SnaptiumVectorFilter;
  lc_namespace = ['snaptium', 'knowledge_copilot', 'vectorstores'];

  constructor(embeddings: EmbeddingsInterface, readonly storage = new VectorStoreService()) {
    super(embeddings, {});
  }

  _vectorstoreType(): string {
    return 'snaptium-lance';
  }

  async initialize(workspaceRoot: string): Promise<void> {
    await this.storage.initialize(workspaceRoot);
  }

  async addDocuments(documents: DocumentInterface[]): Promise<string[]> {
    const vectors = await this.embeddings.embedDocuments(documents.map((document) => document.pageContent));
    return await this.addVectors(vectors, documents);
  }

  async addVectors(vectors: number[][], documents: DocumentInterface[]): Promise<string[]> {
    const now = Date.now();
    const ids = documents.map((document, index) => document.id || textMetadata(document.metadata.id) || `chunk-${now}-${index}`);
    await this.storage.addChunks(documents.map((document, index) => ({
      id: ids[index],
      noteId: textMetadata(document.metadata.noteId),
      noteTitle: textMetadata(document.metadata.noteTitle),
      content: document.pageContent,
      startPos: numericMetadata(document.metadata.startPos),
      endPos: numericMetadata(document.metadata.endPos),
      vector: vectors[index],
      createdAt: now,
      updatedAt: now,
    })), textMetadata(documents[0]?.metadata.rebuildId) || undefined);
    return ids;
  }

  async delete(params: Record<string, unknown> = {}): Promise<void> {
    const noteId = textMetadata(params.noteId);
    if (noteId) {
      await this.storage.deleteByNoteId(noteId);
      return;
    }
    if (params.all === true) await this.storage.clear();
  }

  async similaritySearchVectorWithScore(
    query: number[],
    k: number,
    filter?: SnaptiumVectorFilter,
  ): Promise<Array<[DocumentInterface, number]>> {
    const results = await this.storage.search(query, k, filter?.threshold ?? 0, filter?.keywords);
    return results
      .filter((result) => !filter?.noteId || result.noteId === filter.noteId)
      .map((result) => [
        new Document({
          id: result.id,
          pageContent: textMetadata(result.content),
          metadata: {
            noteId: textMetadata(result.noteId),
            noteTitle: textMetadata(result.noteTitle),
            startPos: numericMetadata(result.startPos),
            endPos: numericMetadata(result.endPos),
          },
        }),
        Number(result.score),
      ]);
  }
}

interface EmbeddingConfig {
  provider: AiProvider;
  baseUrl: string;
  endpoint: string;
  apiKey: string;
  model: string;
}

interface IndexNoteParams {
  rebuildId?: string;
  noteId: string;
  noteTitle: string;
  content: string;
  chunkSize?: number;
  chunkOverlap?: number;
}

interface SearchByVectorParams {
  queryEmbedding: number[];
  topK: number;
  similarityThreshold: number;
}

interface RerankerConfig {
  provider: AiProvider;
  baseUrl: string;
  endpoint: string;
  apiKey: string;
  model: string;
}

interface SearchKnowledgeBaseParams {
  query: string;
  topK: number;
  similarityThreshold: number;
  rerankerConfig?: RerankerConfig | null;
}

interface SearchResultItem {
  chunk: {
    id: string;
    noteId: string;
    content: string;
    startPos: number;
    endPos: number;
  };
  score: number;
  noteTitle?: string;
}

const RERANK_CANDIDATE_MIN = 12;
const RERANK_CANDIDATE_MULTIPLIER = 3;
const RERANK_CANDIDATE_MAX = 20;

/**
 * Knowledge-agent index service - execution layer.
 * Provides atomic and batch-atomic capabilities for vector storage and retrieval.
 */
class KnowledgeCopilotIndexService {
  private isInitialized: boolean;
  private workspaceRoot: string | null;
  private embeddingConfig: EmbeddingConfig | null;
  private vectorStore: SnaptiumLanceVectorStore | null;

  constructor() {
    this.isInitialized = false;
    this.workspaceRoot = null;
    this.embeddingConfig = null;
    this.vectorStore = null;
  }

  isReady(): boolean {
    return this.isInitialized;
  }

  /**
   * Initialize knowledge-copilot index service (Atomic)
   * @param {string} workspaceRoot - Workspace root directory
   * @param {Object} embeddingConfig - Embedding API configuration
   */
  private initialization = Promise.resolve();

  initialize(workspaceRoot: string, embeddingConfig: EmbeddingConfig): Promise<{ success: boolean }> {
    const pending = this.initialization.then(() => this.configure(workspaceRoot, embeddingConfig));
    this.initialization = pending.then(() => undefined, () => undefined);
    return pending;
  }

  private async configure(workspaceRoot: string, embeddingConfig: EmbeddingConfig): Promise<{ success: boolean }> {
    if (this.isInitialized && this.workspaceRoot === workspaceRoot) {
      this.updateEmbeddingConfig(embeddingConfig);
      return { success: true };
    }
    try {
      logger.info(`Initializing with workspace root: ${workspaceRoot}`);

      if (!embeddingConfig?.endpoint || !embeddingConfig?.model) {
        throw new Error('Invalid embedding configuration: Missing endpoint or model');
      }

      const store = new SnaptiumLanceVectorStore(createProviderEmbeddings({
        provider: embeddingConfig.provider,
        baseUrl: embeddingConfig.baseUrl,
        apiKey: embeddingConfig.apiKey,
        model: embeddingConfig.model,
      }));
      await store.initialize(workspaceRoot);
      this.workspaceRoot = workspaceRoot;
      this.embeddingConfig = { ...embeddingConfig };
      this.vectorStore = store;

      this.isInitialized = true;
      logger.info('Initialization complete');
      return { success: true };
    } catch (error) {
      logger.error(`Initialization failed: ${getErrorMessage(error)}`);
      this.isInitialized = false;
      throw error;
    }
  }

  beginRebuild(signatures: Record<string, string>): Promise<{ id: string; counts: Record<string, number> }> {
    return this.storage.beginRebuild(signatures);
  }

  commitRebuild(id: string, expected: number): Promise<void> {
    return this.storage.commitRebuild(id, expected);
  }

  /**
   * Index a single note (Batch-Atomic for performance)
   * Chunks content, generates embeddings, and stores in vector DB in one turn.
   * @param {Object} params - Indexing parameters
   */
  async indexNote(params: IndexNoteParams): Promise<{ success: boolean; chunksIndexed: number }> {
    if (!this.isInitialized) {
      throw new Error('Knowledge agent index service not initialized');
    }

    const { noteId, noteTitle, content, chunkSize, chunkOverlap } = params;

    try {
      if (!content || content.trim().length === 0) {
        if (!params.rebuildId) await this.storage.deleteByNoteId(noteId);
        return { success: true, chunksIndexed: 0 };
      }

      if (!this.vectorStore) throw new Error('Knowledge Copilot vector store is unavailable');
      const store = this.vectorStore;

      const splitter = new RecursiveCharacterTextSplitter({
        chunkSize: chunkSize ?? 500,
        chunkOverlap: chunkOverlap ?? 50,
      });
      const textChunks = (await splitter.splitDocuments([
        new Document({ pageContent: content, metadata: { noteId, noteTitle } }),
      ])).filter((chunk) => chunk.pageContent.trim().length > 0);

      if (textChunks.length === 0) {
        return { success: true, chunksIndexed: 0 };
      }

      let previousStart = -1;
      let previousEnd = 0;
      const chunks = textChunks.map((chunk, index) => {
        const from = Math.max(previousStart + 1, previousEnd - (chunkOverlap ?? 50));
        const startPos = content.indexOf(chunk.pageContent, from);
        if (startPos < 0) throw new Error('Cannot locate chunk in note');
        const endPos = startPos + chunk.pageContent.length;
        previousStart = startPos;
        previousEnd = endPos;
        const id = `${noteId}_chunk${index}`;
        return new Document({
          id,
          pageContent: chunk.pageContent,
          metadata: { ...chunk.metadata, id, noteId, noteTitle, startPos, endPos, rebuildId: params.rebuildId },
        });
      });

      await store.addDocuments(chunks);

      return {
        success: true,
        chunksIndexed: chunks.length,
      };
    } catch (error) {
      logger.error(`Error indexing note ${noteId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Search for relevant chunks by vector (Atomic)
   * @param {Object} params - Search parameters
   */
  async searchByVector(params: SearchByVectorParams): Promise<SearchResultItem[]> {
    if (!this.isInitialized) {
      throw new Error('Knowledge agent index service not initialized');
    }

    const { queryEmbedding, topK, similarityThreshold } = params;

    try {
      const results = await this.storage.search(
        queryEmbedding,
        topK,
        similarityThreshold
      );

      const mappedResults: SearchResultItem[] = [];
      for (const result of results) {
        const noteId = typeof result.noteId === 'string' ? result.noteId : '';
        const content = typeof result.content === 'string' ? result.content : '';
        if (!noteId || !content) {
          continue;
        }

        const startPos = Number(result.startPos ?? 0);
        const endPos = Number(result.endPos ?? startPos);
        const score = Number(result.score);
        mappedResults.push({
          chunk: {
            id: result.id,
            noteId,
            content,
            startPos: Number.isFinite(startPos) ? startPos : 0,
            endPos: Number.isFinite(endPos) ? endPos : 0,
          },
          score: Number.isFinite(score) ? score : 0,
          noteTitle: typeof result.noteTitle === 'string' ? result.noteTitle : undefined,
        });
      }

      return mappedResults;
    } catch (error) {
      logger.error(`Search error: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  async searchKnowledgeBase(params: SearchKnowledgeBaseParams): Promise<SearchResultItem[]> {
    if (!this.isInitialized) {
      throw new Error('Knowledge agent index service not initialized');
    }

    if (!this.embeddingConfig) {
      throw new Error('Embedding configuration is unavailable');
    }

    const { query, topK, similarityThreshold, rerankerConfig } = params;
    const candidateTopK = rerankerConfig
      ? Math.min(Math.max(topK * RERANK_CANDIDATE_MULTIPLIER, RERANK_CANDIDATE_MIN), RERANK_CANDIDATE_MAX)
      : topK;

    if (!this.vectorStore) throw new Error('Knowledge Copilot vector store is unavailable');
    const matches = await this.vectorStore.similaritySearchWithScore(
      query,
      candidateTopK,
      { threshold: similarityThreshold, keywords: query },
    );
    const candidates: SearchResultItem[] = matches.map(([document, score]) => ({
      chunk: {
        id: document.id ?? String(document.metadata.id ?? ''),
        noteId: String(document.metadata.noteId ?? ''),
        content: document.pageContent,
        startPos: Number(document.metadata.startPos ?? 0),
        endPos: Number(document.metadata.endPos ?? document.pageContent.length),
      },
      score,
      noteTitle: typeof document.metadata.noteTitle === 'string' ? document.metadata.noteTitle : undefined,
    }));

    if (!rerankerConfig || candidates.length < 2) {
      return candidates.slice(0, topK);
    }

    try {
      const reranker = createProviderReranker({
        provider: rerankerConfig.provider,
        baseUrl: rerankerConfig.baseUrl,
        apiKey: rerankerConfig.apiKey,
        model: rerankerConfig.model,
      });
      const rerankedDocuments = await reranker.compressDocuments(
        candidates.map((candidate, index) => new Document({
          pageContent: [candidate.noteTitle, candidate.chunk.content].filter(Boolean).join('\n'),
          metadata: { candidateIndex: index },
        })),
        query,
      );

      if (!rerankedDocuments.length) {
        return candidates.slice(0, topK);
      }

      const orderedResults: SearchResultItem[] = [];
      const consumedIndexes = new Set<number>();
      for (const document of rerankedDocuments) {
        const candidateIndex = Number(document.metadata.candidateIndex);
        const candidate = candidates[candidateIndex];
        if (!candidate || consumedIndexes.has(candidateIndex)) {
          continue;
        }

        orderedResults.push({
          ...candidate,
          score: Number(document.metadata.relevanceScore ?? candidate.score),
        });
        consumedIndexes.add(candidateIndex);
      }

      for (let index = 0; index < candidates.length; index += 1) {
        if (consumedIndexes.has(index)) {
          continue;
        }

        orderedResults.push(candidates[index]);
      }

      return orderedResults.slice(0, topK);
    } catch (error) {
      logger.warn(`Rerank fallback triggered: ${getErrorMessage(error)}`);
      return candidates.slice(0, topK);
    }
  }

  /**
   * Delete index for a note (Atomic)
   * @param {string} noteId - Note ID
   */
  async deleteNoteIndex(noteId: string): Promise<{ success: boolean }> {
    if (!this.isInitialized) {
      throw new Error('Knowledge agent index service not initialized');
    }

    try {
      await this.storage.deleteByNoteId(noteId);
      return { success: true };
    } catch (error) {
      logger.error(`Error deleting note index ${noteId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Get knowledge-copilot index service status (Atomic)
   * @returns {Promise<Object>} Status object
   */
  async getStatus(): Promise<Record<string, unknown>> {
    if (!this.isInitialized) {
      return {
        isInitialized: false,
        message: 'Knowledge agent index service not initialized',
      };
    }

    try {
      const stats = await this.storage.getStats();
      const { isInitialized: _ignored, ...restStats } = stats;
      return {
        isInitialized: true,
        ...restStats,
      };
    } catch (error) {
      logger.error(`Error getting status: ${getErrorMessage(error)}`);
      return {
        isInitialized: true,
        error: getErrorMessage(error),
      };
    }
  }

  /**
   * Clear all data from the vector store (Atomic)
   */
  async clear(): Promise<void> {
    if (!this.isInitialized) return;
    await this.storage.clear();
  }

  private get storage() {
    if (!this.vectorStore) throw new Error('Knowledge Copilot vector store is unavailable');
    return this.vectorStore.storage;
  }

  /**
   * Update embedding configuration (Atomic)
   * @param {Object} embeddingConfig - New embedding configuration
   */
  private updateEmbeddingConfig(embeddingConfig: EmbeddingConfig): void {
    const changed = !this.embeddingConfig
      || this.embeddingConfig.provider !== embeddingConfig.provider
      || this.embeddingConfig.baseUrl !== embeddingConfig.baseUrl
      || this.embeddingConfig.apiKey !== embeddingConfig.apiKey
      || this.embeddingConfig.model !== embeddingConfig.model;
    if (!changed || !this.workspaceRoot) return;
    this.vectorStore = new SnaptiumLanceVectorStore(createProviderEmbeddings({
      provider: embeddingConfig.provider,
      baseUrl: embeddingConfig.baseUrl,
      apiKey: embeddingConfig.apiKey,
      model: embeddingConfig.model,
    }), this.storage);
    this.embeddingConfig = { ...embeddingConfig };
    logger.info('Embedding config updated');
  }

  /**
   * Shutdown knowledge-copilot index service (Atomic)
   */
  async shutdown(): Promise<void> {
    if (this.isInitialized) {
      await this.storage.close();
      this.isInitialized = false;
      logger.info('Shutdown complete');
    }
  }
}

export const knowledgeCopilotIndexService = new KnowledgeCopilotIndexService();
