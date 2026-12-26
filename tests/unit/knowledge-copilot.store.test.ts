import { createPinia, setActivePinia } from 'pinia';
import { useKnowledgeCopilotStore } from '../../src/renderer/features/knowledge-copilot/store/knowledge-copilot.store';

const service = vi.hoisted(() => ({
  initialize: vi.fn().mockResolvedValue({ success: true }),
  getStatus: vi.fn().mockResolvedValue({ success: true, totalChunks: 2 }),
  indexNote: vi.fn(),
  beginRebuild: vi.fn(),
  commitRebuild: vi.fn().mockResolvedValue({ success: true }),
}));
const settings = vi.hoisted(() => {
  const config = {
    knowledgeCopilot: { chunkSize: 500, chunkOverlap: 0, indexSignatures: {}, indexChunkCounts: {} },
    aiSources: { sources: [] },
  };
  return { config, persistence: { save: vi.fn(async (patch: Partial<typeof config>) => Object.assign(config, patch)) } };
});
vi.mock('@renderer/features/logger', () => ({ createLogger: () => console }));
vi.mock('@renderer/features/settings/store/settings.store', () => ({ useSettingsStore: () => settings }));
vi.mock('@renderer/features/knowledge-copilot/services/knowledge-copilot.service', () => ({
  knowledgeCopilotService: service,
}));

it('resumes a failed rebuild and retries only failed incremental updates', async () => {
  setActivePinia(createPinia());
  const store = useKnowledgeCopilotStore();
  const notes = ['a', 'b'].map(id => ({ id, title: id, content: id }));
  const ok = { success: true, chunksIndexed: 1 };
  service.beginRebuild.mockResolvedValueOnce({ success: true, id: 'first', counts: {} })
    .mockResolvedValueOnce({ success: true, id: 'second', counts: { a: 1 } });
  service.indexNote.mockResolvedValueOnce(ok).mockResolvedValueOnce({ success: false }).mockResolvedValue(ok);
  await store.rebuildIndex(notes, 500, 0, 'manual', true);
  expect(service.commitRebuild).not.toHaveBeenCalled();
  expect(settings.persistence.save).not.toHaveBeenCalled();
  service.getStatus.mockResolvedValueOnce({ success: true, pendingRebuild: true, totalChunks: 0 });
  await store.rebuildIndex(notes, 500, 0);
  expect(service.indexNote).toHaveBeenCalledTimes(3);
  expect(service.commitRebuild).toHaveBeenCalledWith('second', 2);
  notes[0].content = 'updated';
  service.indexNote.mockResolvedValueOnce({ success: false });
  await store.rebuildIndex(notes, 500, 0);
  expect(store.indexStatus.lastRebuildResult).toBe('partial-failure');
  expect(store.indexStatus.totalChunks).toBe(2);
  await store.rebuildIndex(notes, 500, 0);
  expect(service.indexNote).toHaveBeenCalledTimes(5);
  expect(service.indexNote).toHaveBeenLastCalledWith(expect.objectContaining({ noteId: 'a', chunkOverlap: 0 }));
  expect(store.indexStatus.lastRebuildResult).toBe('success');
});
