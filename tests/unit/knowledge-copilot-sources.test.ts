import { hashText } from '../../src/renderer/core/utils/text.utils';
import { normalizeQuestionSource, resolveQuestionLocation } from '../../src/renderer/features/workbench/constants/workbench.constants';

it('selects the cited occurrence after CRLF normalization and skips stale text', () => {
  const text = '前言\r\n重复\r\n重复';
  const source = normalizeQuestionSource({
    noteId: 'id', noteTitle: 'title',
    location: { startPos: text.lastIndexOf('重复'), endPos: text.length, contentHash: hashText('重复') },
  });
  expect(resolveQuestionLocation(source, text)).toEqual({ from: 6, to: 8, line: 3 });
  expect(resolveQuestionLocation(source, text + '。')).toBeDefined();
  expect(resolveQuestionLocation(source, '改' + text)).toBeUndefined();
  expect(resolveQuestionLocation({ ...source, location: undefined }, text)).toBeUndefined();
});
