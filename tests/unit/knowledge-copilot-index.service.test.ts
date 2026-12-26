import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { knowledgeCopilotIndexService as index } from '../../electron/main/services/knowledge-copilot/knowledge-copilot-index.service.js';
import { VectorStoreService } from '../../electron/main/services/knowledge-copilot/vector-store.service.js';

vi.mock('../../electron/main/services/log/logger.service.js', () => ({
  loggerService: { createLogger: () => console },
}));
vi.mock('../../electron/main/services/error.service.js', () => ({ getErrorMessage: String }));
vi.mock('../../electron/main/services/ai-provider.service.js', () => ({
  createProviderEmbeddings: ({ apiKey }: { apiKey: string }) => ({
    embedDocuments: async () => {
      if (apiKey === 'expired') throw new Error('expired');
      return [[1, 0]];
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
