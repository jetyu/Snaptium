import * as lancedb from '@lancedb/lancedb';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { loggerService } from '../log/logger.service.js';
import { getErrorMessage } from '../error.service.js';

const logger = loggerService.createLogger('Electron:Vector Store Service');

type LanceDbConnection = Awaited<ReturnType<typeof lancedb.connect>>;
type LanceDbTable = Awaited<ReturnType<LanceDbConnection['openTable']>>;

interface VectorChunk {
  id: string;
  noteId: string;
  vector: number[];
  [key: string]: unknown;
}

interface SearchChunkResult extends Record<string, unknown> {
  id: string;
  score: number;
}

interface VectorStoreStats {
  pendingRebuild?: boolean;
  totalChunks: number;
  isInitialized: boolean;
  tableName?: string;
  error?: string;
}

interface LanceSearchRow extends Record<string, unknown> {
  id?: string;
  _distance?: number;
}

interface ExecutableQuery {
  limit(value: number): ExecutableQuery;
  execute(): Promise<unknown>;
}

function hasAsyncIterator(value: unknown): value is AsyncIterable<unknown> {
  return typeof value === 'object' && value !== null && Symbol.asyncIterator in value;
}

function hasToArray(value: unknown): value is { toArray(): unknown[] } {
  return typeof value === 'object' && value !== null && 'toArray' in value && typeof value.toArray === 'function';
}

const wordSegmenter = new Intl.Segmenter('zh', { granularity: 'word' });

function queryTerms(phrase: string): string[] {
  if (!phrase || phrase.length > 256) return [];
  const terms = new Set<string>();
  for (const token of phrase.match(/[\p{L}\p{N}_-]+/gu) ?? []) {
    if (token.length > 1) terms.add(token);
    if (/\p{Script=Han}/u.test(token) && token.length > 3) {
      for (const { segment, isWordLike } of wordSegmenter.segment(token)) {
        if (isWordLike && segment.length > 1) terms.add(segment);
      }
    }
    if (terms.size >= 5) break;
  }
  return [...terms].slice(0, 5);
}

function keywordRank(row: SearchChunkResult, phrase: string, terms: string[]): number {
  const title = String(row.noteTitle ?? '').trim().toLowerCase();
  const body = String(row.content ?? '').toLowerCase();
  if (title === phrase) return 1;
  if (title.includes(phrase)) return 0.3;
  if (body.includes(phrase)) return 0.2;
  return terms.reduce((sum, term) => sum + (title.includes(term) ? 0.2 : body.includes(term) ? 0.1 : 0), 0)
    / Math.max(1, terms.length);
}

const primary = 'knowledge_copilot_chunks';
const alternate = 'knowledge_copilot_chunks_next';
const stateSchema = z.object({
  active: z.enum([primary, alternate]),
  pending: z.string().optional(),
});

export class VectorStoreService {
  private statePath = '';
  private pending?: string;
  private rebuild?: { id: string; table: LanceDbTable | null; ids: Set<string> };
  private db: LanceDbConnection | null;
  private table: LanceDbTable | null;
  private tableName: string;
  private isInitialized: boolean;
  private mutationQueue: Promise<void>;

  constructor() {
    this.db = null;
    this.table = null;
    this.tableName = primary;
    this.isInitialized = false;
    this.mutationQueue = Promise.resolve();
  }

  private async enqueueMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.mutationQueue.then(operation);
    this.mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return await result;
  }

  /**
   * Initialize LanceDB connection
   * @param {string} workspaceRoot - Workspace root directory
   */
  async initialize(workspaceRoot: string): Promise<void> {
    try {
      const dbPath = path.join(workspaceRoot, '.lancedb');

      await fs.mkdir(dbPath, { recursive: true });

      logger.debug(`Initializing LanceDB at: ${dbPath}`);

      this.db = await lancedb.connect(dbPath);
      this.statePath = path.join(dbPath, 'knowledge-index.json');
      if ((await fs.readdir(dbPath)).includes('knowledge-index.json')) {
        const state = stateSchema.parse(JSON.parse(await fs.readFile(this.statePath, 'utf8')));
        this.tableName = state.active;
        this.pending = state.pending;
      }

      const tables = await this.db.tableNames();
      this.table = tables.includes(this.tableName) ? await this.db.openTable(this.tableName) : null;

      this.isInitialized = true;
      logger.debug('Initialization complete');
    } catch (error) {
      logger.error(`Initialization failed: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  private get stagingName(): string {
    return this.tableName === primary ? alternate : primary;
  }

  private async saveState(active: string, pending?: string): Promise<void> {
    const temp = this.statePath + '.tmp';
    await fs.writeFile(temp, JSON.stringify({ active, pending }), 'utf8');
    await fs.rename(temp, this.statePath);
    this.pending = pending;
  }

  async beginRebuild(signatures: Record<string, string>): Promise<{ id: string; counts: Record<string, number> }> {
    return this.enqueueMutation(async () => {
      if (!this.db) throw new Error('Vector store not initialized');
      const entries = Object.keys(signatures).sort().map(key => [key, signatures[key]]);
      const key = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
      const exists = (await this.db.tableNames()).includes(this.stagingName);
      const resume = exists && this.pending === key;
      this.rebuild = undefined;
      if (this.pending !== key) {
        if (exists) await this.db.dropTable(this.stagingName);
        await this.saveState(this.tableName, key);
      }
      const table = resume ? await this.db.openTable(this.stagingName) : null;
      const counts: Record<string, number> = Object.create(null);
      if (table) {
        for (const row of await table.query().select(['noteId']).toArray()) {
          const id = String(row.noteId);
          counts[id] = (counts[id] ?? 0) + 1;
        }
      }
      const id = randomUUID();
      this.rebuild = { id, table, ids: new Set(Object.keys(signatures)) };
      return { id, counts };
    });
  }

  async commitRebuild(id: string, expected: number): Promise<void> {
    await this.enqueueMutation(async () => {
      const stage = this.rebuild;
      if (!stage || stage.id !== id || !this.db) throw new Error('Outdated rebuild');
      const rows = stage.table ? await stage.table.query().select(['noteId']).toArray() : [];
      const ids = new Set(rows.map(row => String(row.noteId)));
      if (rows.length !== expected || ids.size !== stage.ids.size || [...ids].some(key => !stage.ids.has(key))) {
        throw new Error('Incomplete index rebuild');
      }
      const previous = this.table ? this.tableName : null;
      const target = this.stagingName;
      await this.saveState(target);
      this.tableName = target;
      this.table = stage.table;
      this.rebuild = undefined;
      if (previous) {
        try {
          await this.db.dropTable(previous);
        } catch (error) {
          logger.warn(`Failed to remove previous index: ${getErrorMessage(error)}`);
        }
      }
    });
  }

  /**
   * Add or update chunks for a note
   * @param {Array<Object>} chunks - Array of chunk objects
   * @returns {Promise<void>}
   */
  async addChunks(chunks: VectorChunk[], rebuildId?: string): Promise<void> {
    if (!chunks || chunks.length === 0) {
      return;
    }
    const noteId = chunks[0].noteId;
    if (!noteId || chunks.some(chunk => chunk.noteId !== noteId || !chunk.vector?.length)) {
      throw new Error('Expected vectors for a single note');
    }

    await this.enqueueMutation(async () => {
      if (!this.isInitialized) {
        throw new Error('Vector store not initialized');
      }

      try {
        logger.debug(`Adding ${chunks.length} chunks`);

        if (!this.db) {
          throw new Error('Vector store database is not available');
        }

        if (rebuildId) {
          const stage = this.rebuild;
          if (!stage || stage.id !== rebuildId || !stage.ids.has(noteId)) throw new Error('Outdated rebuild');
          if (stage.table) await stage.table.add(chunks);
          else stage.table = await this.db.createTable(this.stagingName, chunks);
          return;
        }
        this.rebuild = undefined;
        if (!this.table) {
          this.table = await this.db.createTable(this.tableName, chunks);
          logger.debug(`Created new table: ${this.tableName}`);
        } else {
          await this.table.mergeInsert('id')
            .whenMatchedUpdateAll()
            .whenNotMatchedInsertAll()
            .whenNotMatchedBySourceDelete({ where: `noteId = '${noteId.replace(/'/g, "''")}'` })
            .execute(chunks);
        }

        logger.debug(`Successfully added ${chunks.length} chunks`);
      } catch (error) {
        logger.error(`Error adding chunks: ${getErrorMessage(error)}`);
        throw error;
      }
    });
  }

  /**
   * Search for similar chunks
   * @param {Array<number>} queryEmbedding - Query embedding vector
   * @param {number} topK - Number of results to return
   * @param {number} threshold - Similarity threshold (0-1)
   * @returns {Promise<Array<Object>>} Array of search results
   */
  async search(queryEmbedding: number[], topK = 5, threshold = 0.0, keywords = ''): Promise<SearchChunkResult[]> {
    if (!this.isInitialized || !this.table) {
      logger.warn('No table available for search');
      return [];
    }

    try {
      logger.debug(`Searching with topK=${topK}, threshold=${threshold}`);

      // LanceDB's shipped type definitions lag behind runtime API here.
      const table = this.table;
      const query = table.search(queryEmbedding) as unknown as ExecutableQuery;
      const results = await query.limit(topK * 2).execute();

      logger.debug(
        `Raw results type=${typeof results}, asyncIterator=${hasAsyncIterator(results)}`
      );

      let resultsArray: LanceSearchRow[] = [];
      if (hasAsyncIterator(results)) {
        for await (const batch of results) {
          if (hasToArray(batch)) {
            resultsArray.push(...(batch.toArray() as LanceSearchRow[]));
          } else if (batch && typeof batch === 'object') {
            resultsArray.push(batch as unknown as LanceSearchRow);
          }
        }
      } else if (Array.isArray(results)) {
        resultsArray = results as LanceSearchRow[];
      }

      const phrase = keywords.trim().toLowerCase();
      const terms = queryTerms(phrase);
      if (phrase && phrase.length <= 256) {
        const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;
        const exactTitle = `lower(noteTitle) = ${literal(phrase)}`;
        const clauses: string[] = [];
        for (const term of terms) {
          clauses.push(`strpos(lower(noteTitle), ${literal(term)}) > 0`,
            `strpos(lower(content), ${literal(term)}) > 0`);
        }
        try {
          const filters = clauses.length ? [exactTitle, clauses.join(' OR ')] : [exactTitle];
          const matches = (await Promise.all(filters.map(filter =>
            table.vectorSearch(queryEmbedding).where(filter).limit(topK * 2).toArray(),
          ))).flat();
          for (const row of matches) resultsArray.push({ ...row, id: String(row.id), _distance: Number(row._distance) });
        } catch (error) {
          logger.warn(`Keyword search failed: ${getErrorMessage(error)}`);
        }
      }

      const withScores: SearchChunkResult[] = resultsArray.map((result) => ({
        ...result,
        id: String(result.id ?? ''),
        score: 1 / (1 + Number(result._distance ?? 0)),
      }));

      logger.debug(`Computed scores for ${withScores.length} results`);

      const uniqueResults: SearchChunkResult[] = [];
      const seenIds = new Set<string>();
      for (const result of withScores) {
        if (!result.id || seenIds.has(result.id)) {
          continue;
        }
        seenIds.add(result.id);
        uniqueResults.push(result);
      }

      logger.debug(
        `After deduplication: ${uniqueResults.length} results (removed ${withScores.length - uniqueResults.length} duplicates)`
      );

      const effectiveThreshold = Math.max(0, Math.min(1, threshold));

      const ranked = uniqueResults.filter(result => result.score >= effectiveThreshold);
      if (phrase) {
        // Keep lexical boosts out of the evidence scores used by Agent write checks.
        const ranks = new Map(ranked.map(row => [row.id, row.score + keywordRank(row, phrase, terms)]));
        ranked.sort((a, b) => (ranks.get(b.id) ?? 0) - (ranks.get(a.id) ?? 0));
      }
      const filtered = ranked.slice(0, topK);

      logger.debug(
        `After threshold filter (requested=${threshold}, effective=${effectiveThreshold}): ${filtered.length} results`
      );
      logger.debug(`After topK limit (${topK}): ${filtered.length} results`);

      return filtered;
    } catch (error) {
      logger.error(`Search error: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Delete all chunks for a note
   * @param {string} noteId - Note ID
   * @returns {Promise<void>}
   */
  async deleteByNoteId(noteId: string): Promise<void> {
    await this.enqueueMutation(async () => {
      this.rebuild = undefined;
      if (!this.isInitialized || !this.table) {
        logger.warn('No table available for deletion');
        return;
      }

      try {
        await this.table.delete(`noteId = '${noteId.replace(/'/g, "''")}'`);
        logger.debug(`Deleted chunks for note ${noteId}`);
      } catch (error) {
        logger.error(`Error deleting chunks: ${getErrorMessage(error)}`);
        throw error;
      }
    });
  }

  /**
   * Get statistics about the vector store
   * @returns {Promise<Object>} Statistics object
   */
  async getStats(): Promise<VectorStoreStats> {
    if (!this.isInitialized || !this.table) {
      return {
        pendingRebuild: Boolean(this.pending),
        totalChunks: 0,
        isInitialized: false,
      };
    }

    try {
      const count = await this.table.countRows();

      return {
        totalChunks: count,
        pendingRebuild: Boolean(this.pending),
        isInitialized: true,
        tableName: this.tableName,
      };
    } catch (error) {
      logger.error(`Error getting stats: ${getErrorMessage(error)}`);
      return {
        totalChunks: 0,
        isInitialized: true,
        error: getErrorMessage(error),
      };
    }
  }

  /**
   * Clear all data from the vector store
   * @returns {Promise<void>}
   */
  async clear(): Promise<void> {
    await this.enqueueMutation(async () => {
      if (!this.isInitialized || !this.db) {
        return;
      }

      try {
        const tableNames = await this.db.tableNames();
        this.rebuild = undefined;
        await this.saveState(this.tableName);
        for (const name of [this.stagingName, this.tableName]) {
          if (tableNames.includes(name)) await this.db.dropTable(name);
        }
        this.table = null;
        logger.debug('Data cleared');
      } catch (error) {
        logger.error(`Error clearing data: ${getErrorMessage(error)}`);
        throw error;
      }
    });
  }

   /**
    * Close the database connection
    */
  async close(): Promise<void> {
    if (this.db) {
      this.db = null;
      this.table = null;
      this.isInitialized = false;
      logger.debug('Vector DB Connection closed');
    }
  }
}
