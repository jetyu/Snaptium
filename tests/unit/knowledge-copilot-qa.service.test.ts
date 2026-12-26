import { answerKnowledgeQuestionStream } from '../../electron/main/services/knowledge-copilot/knowledge-copilot-qa.service';

const model = vi.hoisted(() => ({
  invoke: vi.fn(),
  stream: vi.fn(async () => [{ text: 'answer' }]),
  search: vi.fn(async () => [{ score: 0.9, chunk: { content: 'source' } }]),
}));
vi.mock('../../electron/main/services/ai-config.service.js', () => ({
  aiConfigService: { resolveKnowledgeCopilotConfig: async () => ({
    askChatConfig: {}, knowledgeCopilot: { topK: 5, similarityThreshold: 0.4 },
  }) },
}));
vi.mock('../../electron/main/services/ai-provider.service.js', () => ({ createProviderChatModel: () => model }));
vi.mock('../../electron/main/services/knowledge-copilot/knowledge-copilot-index.service.js', () => ({
  knowledgeCopilotIndexService: { initialize: vi.fn(), searchKnowledgeBase: model.search },
}));
vi.mock('../../electron/main/services/log/logger.service.js', () => ({ loggerService: { createLogger: () => console } }));
vi.mock('../../electron/main/utils/i18n.js', () => ({ $t: (key: string) => key }));
vi.mock('../../electron/main/prompts/index.js', () => ({
  buildKnowledgeConversationSummaryPrompt: () => 'summarize',
  buildKnowledgeFollowupRewritePrompt: () => 'rewrite',
  buildKnowledgeAnswerPrompt: () => 'answer',
}));

const turns = Array.from({ length: 12 }, (_, i) => ({
  id: String(i), mode: 'ask' as const, query: 'question-' + i, answer: 'answer-' + i,
}));

it('summarizes only uncovered turns, then searches with the rewritten follow-up', async () => {
  model.invoke.mockResolvedValueOnce({ text: 'new summary' }).mockResolvedValueOnce({ text: 'resolved query' });
  const result = await answerKnowledgeQuestionStream('follow-up', {
    summary: 'previous', summaryUpToQuestionId: '1', turns,
  }, vi.fn());
  const summaryInput = model.invoke.mock.calls[0][0][1].content;
  expect(summaryInput).toContain('previous');
  expect(summaryInput).toContain('question-2');
  expect(summaryInput).toContain('question-5');
  expect(summaryInput).not.toContain('question-1');
  expect(summaryInput).not.toContain('question-6');
  expect(model.invoke.mock.calls[1][0][1].content).toContain('question-11');
  expect(model.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'resolved query' }));
  expect(result).toMatchObject({ answer: 'answer', conversationSummary: 'new summary', conversationSummaryUpToQuestionId: '5' });
});

it('resolves a follow-up from a summary even when no recent turns remain', async () => {
  model.invoke.mockResolvedValueOnce({ text: 'sync settings' });
  await answerKnowledgeQuestionStream('where?', { summary: 'sync', turns: [] }, vi.fn());
  expect(model.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'sync settings' }));
});

it('keeps the previous summary boundary on blank output and falls back to the original question', async () => {
  model.invoke.mockResolvedValueOnce({ text: ' ' }).mockRejectedValueOnce(new Error('unavailable'));
  const result = await answerKnowledgeQuestionStream('original', {
    summary: 'previous', summaryUpToQuestionId: '1', turns,
  }, vi.fn());
  expect(model.search).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'original' }));
  expect(result).toMatchObject({ conversationSummary: 'previous', conversationSummaryUpToQuestionId: '1' });
});
