import { searchSettings, settingsIndex } from '@renderer/features/settings/config/settings-search';
import messages from '../../electron/assets/locales/zh-CN.json';

const strings: Record<string, string> = messages;
const translate = (key: string): string => strings[key];
const pages = Object.keys(settingsIndex).map(id => ({ id, title: id }));

describe('preferences search', () => {
  it('provides unique, translated targets and valid same-page fallbacks', () => {
    const keys = new Set<string>();
    for (const entries of Object.values(settingsIndex)) {
      for (const entry of entries) {
        expect(keys.has(entry.key)).toBe(false);
        keys.add(entry.key);
        for (const key of [entry.key, entry.alias, entry.requirement]) {
          if (key) expect(strings[key], key).toBeTruthy();
        }
        if (entry.fallback) expect(entries.some(item => item.key === entry.fallback)).toBe(true);
      }
    }
  });

  it('matches aliases, nested settings and mixed case without duplicates', () => {
    expect(searchSettings(' 夜间模式 ', pages, translate).map(item => item.key)).toEqual(['label.themeMode']);
    expect(searchSettings('wEbdAv', pages, translate)[0].key).toBe('label.syncTarget');
    expect(searchSettings('编辑器字体', [{ id: 'editor', title: '编辑器' }], translate)[0].key).toBe('label.editorFont');
    expect(searchSettings('备份目录', pages, translate)[0]).toMatchObject({ tab: 'noteStorage', nested: true });
    expect(searchSettings('   ', pages, translate)).toEqual([]);
    expect(searchSettings('no-such-setting', pages, translate)).toEqual([]);
  });

  it('ranks exact names before partial names, aliases and category matches', () => {
    const labels: Record<string, string> = {
      'label.language': 'test option', 'label.themeMode': 'Test', 'pref.search.autoStartUp': 'test',
    };
    const results = searchSettings('test', [{ id: 'general', title: 'Test' }], key => labels[key] ?? '');
    expect(results.slice(0, 4).map(item => item.key)).toEqual([
      'label.themeMode', 'label.language', 'label.autoStartUp', 'label.startupDefaultView',
    ]);
    expect(results).toHaveLength(settingsIndex.general.length);
  });

  it('only searches visible pages', () => {
    const query = translate('label.softwareAutoUpdate');
    expect(searchSettings(query, pages, translate)[0].tab).toBe('software-update');
    expect(searchSettings(query, pages.filter(page => page.id !== 'software-update'), translate)).toEqual([]);
  });
});
