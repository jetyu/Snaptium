import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { knowledgeCopilotIndexService as index } from '../../electron/main/services/knowledge-copilot/knowledge-copilot-index.service.js';
import { VectorStoreService } from '../../electron/main/services/knowledge-copilot/knowledge-copilot-vector-store.service.js';

vi.mock('../../electron/main/services/log/logger.service.js', () => ({
  loggerService: { createLogger: () => console },
}));
vi.mock('../../electron/main/services/error.service.js', () => ({ getErrorMessage: String }));
vi.mock('../../electron/main/services/ai-provider.service.js', () => ({
  createProviderEmbeddings: ({ apiKey }: { apiKey: string }) => ({
    embedDocuments: async (texts: string[]) => {
      if (apiKey === 'expired') throw new Error('expired');
      return texts.map(() => [1, 0]);
    },
  }),
}));

it('refreshes credentials, retains the previous index on embedding failure and switches roots', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'snaptium-config-'));
  const config = {
    provider: 'openai', baseUrl: 'https://example.invalid', endpoint: '/embeddings', model: 'test', apiKey: 'valid',
  } as const;
  const note = { noteId: 'id', noteTitle: 'title', content: 'original' };
  try {
    await index.initialize(root, config);
    await index.indexNote(note);
    await index.initialize(root, { ...config, apiKey: 'expired' });
    await expect(index.indexNote({ ...note, content: 'changed' })).rejects.toThrow('expired');
    expect((await index.getStatus()).totalChunks).toBe(1);
    await index.initialize(path.join(root, 'other'), config);
    expect((await index.getStatus()).totalChunks).toBe(0);
    await index.initialize(root, config);
    expect((await index.getStatus()).totalChunks).toBe(1);
  } finally {
    await index.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps the active table searchable, resumes after restart and publishes only complete rebuilds', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'snaptium-rebuild-'));
  const config = {
    provider: 'openai', baseUrl: 'https://example.invalid', endpoint: '/embeddings', model: 'test', apiKey: 'valid',
  } as const;
  const query = { queryEmbedding: [1, 0], topK: 20, similarityThreshold: 0 };
  const manifest = { a: 'v1', b: 'v2' };
  const content = '第一段很短。\n\n第二段包含更多文本，检查位置。\n\n尾段';
  try {
    await index.initialize(root, config);
    await index.indexNote({ noteId: 'old', noteTitle: 'old', content: 'old' });
    const first = await index.beginRebuild(manifest);
    const a = await index.indexNote({
      noteId: 'a', noteTitle: 'a', content, chunkSize: 10, chunkOverlap: 0, rebuildId: first.id,
    });
    expect(a.chunksIndexed).toBeGreaterThan(1);
    await expect(index.commitRebuild(first.id, a.chunksIndexed)).rejects.toThrow('Incomplete');
    expect((await index.searchByVector(query))[0].chunk.noteId).toBe('old');
    await index.shutdown();
    await index.initialize(root, config);
    expect((await index.getStatus()).pendingRebuild).toBe(true);
    const resumed = await index.beginRebuild(manifest);
    expect(resumed.counts).toEqual({ a: a.chunksIndexed });
    await expect(index.commitRebuild(first.id, 0)).rejects.toThrow('Outdated');
    await index.indexNote({ noteId: 'b', noteTitle: 'b', content: 'b', rebuildId: resumed.id });
    await index.commitRebuild(resumed.id, a.chunksIndexed + 1);
    await index.shutdown();
    await index.initialize(root, config);
    const results = await index.searchByVector(query);
    expect(results).toHaveLength(a.chunksIndexed + 1);
    for (const { chunk } of results) {
      expect(chunk.noteId).not.toBe('old');
      if (chunk.noteId === 'a') expect(content.slice(chunk.startPos, chunk.endPos)).toBe(chunk.content);
    }
    await index.clear();
    expect((await index.getStatus()).totalChunks).toBe(0);
  } finally {
    await index.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

it('recalls exact titles and body phrases beyond vector top K without inflating evidence', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'snaptium-ranking-'));
  const store = new VectorStoreService();
  try {
    await store.initialize(root);
    const rows = [
      ['one', 'other', 'unrelated', 0],
      ['two', 'other', 'unrelated', 0.1],
      ['three', 'other', 'unrelated', 0.2],
      ['target', "Jet's 笔记", '关于云同步的说明', 0.4],
    ] as const;
    for (const [id, noteTitle, content, distance] of rows) {
      await store.addChunks([{ id, noteId: id, noteTitle, content, vector: [1, distance] }]);
    }
    const search = (phrase: string, k = 1, threshold = 0) => store.search([1, 0], k, threshold, phrase);
    expect((await search(''))[0].id).toBe('one');
    for (const phrase of ["JET'S 笔记", '云同步', '笔记']) {
      const [hit] = await search(phrase);
      expect(hit.id).toBe('target');
      expect(hit.score).toBeCloseTo(1 / 1.16);
    }
    expect((await search('云同步', 1, 0.95))[0].id).toBe('one');
    expect((await search('云同步', 5)).filter(hit => hit.id === 'target')).toHaveLength(1);
    expect((await search('missing'))[0].id).toBe('one');
    await store.addChunks([{ id: 'sync', noteId: 'sync', noteTitle: '同步设置', content: '步骤', vector: [1, 0.15] }]);
    expect((await search('云同步怎么用？'))[0].id).toBe('sync');
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('replaces only the selected note and preserves existing rows on failure', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'snaptium-index-'));
  const store = new VectorStoreService();
  const other = new VectorStoreService();
  const chunk = (noteId: string, index: number) => ({
    id: noteId + '_chunk' + index, noteId, vector: [1, 0], content: 'old',
  });
  try {
    await store.initialize(root);
    await other.initialize(path.join(root, 'other'));
    await store.addChunks([chunk('a', 0), chunk('a', 1)]);
    await store.addChunks([chunk('b', 0)]);
    await store.addChunks([{ ...chunk('a', 0), content: 'new' }]);
    await expect(store.addChunks([{ ...chunk('a', 0), vector: [] }])).rejects.toThrow();
    const rows = await store.search([1, 0], 10, 0);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(expect.objectContaining({ id: 'a_chunk0', content: 'new' }));
    expect(rows).toContainEqual(expect.objectContaining({ id: 'b_chunk0', content: 'old' }));
    expect((await other.getStats()).totalChunks).toBe(0);
  } finally {
    await Promise.all([store.close(), other.close()]);
    await rm(root, { recursive: true, force: true });
  }
});
