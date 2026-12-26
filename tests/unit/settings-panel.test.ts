// @vitest-environment jsdom
import { createApp, h, nextTick, ref } from 'vue';
import { createI18n } from 'vue-i18n';
import SettingsPanel from '@renderer/features/settings/components/SettingsPanel.vue';
import messages from '../../electron/assets/locales/zh-CN.json';

const activeTab = ref('general');
vi.mock('@renderer/features/updater', () => ({ useUpdaterStore: () => ({ isStoreDistribution: true }) }));
vi.mock('@renderer/features/settings/composables/useSettingsPanel', () => ({
  useSettingsPanel: () => ({ activeTab, setActiveTab: (id: string) => { activeTab.value = id; } }),
}));

vi.mock('@renderer/features/settings/components/tabs/GeneralSettings.vue', () => ({ default: () => h('div', { 'data-setting': 'label.themeMode' }) }));
vi.mock('@renderer/features/settings/components/tabs/EditorSettings.vue', () => ({ default: () => h('div', { 'data-setting': 'label.editorFont' }) }));
vi.mock('@renderer/features/settings/components/tabs/PreviewSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/SoftwareUpdateSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/NoteStorageSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/AccessControlSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/SecuritySettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/SyncSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/AIAssistantSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/AISourceSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/KnowledgeCopilotSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/ShortcutSettings.vue', () => ({ default: {} }));
vi.mock('@renderer/features/settings/components/tabs/LogSettings.vue', () => ({ default: {} }));

it('preserves the page until confirmation and locates only the latest selection', async () => {
  const targets: string[] = [];
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.animate = function () {
    targets.push(this.dataset.setting ?? '');
    return { cancel: vi.fn() } as Animation;
  };
  const root = document.body.appendChild(document.createElement('div'));
  const app = createApp(SettingsPanel);
  app.use(createI18n({ legacy: false, locale: 'zh-CN', messages: { 'zh-CN': messages } }));
  app.mount(root);
  try {
    const input = root.querySelector('input')!;
    const search = async (value: string) => {
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await nextTick();
    };
    const press = (key: string, isComposing = false) =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing }));
    await search(messages['label.softwareAutoUpdate']);
    expect(root.querySelector('[role=option]')).toBeNull();
    await search('字体');
    press('ArrowDown');
    await nextTick();
    expect(input.getAttribute('aria-activedescendant')).toBe(root.querySelectorAll('[role=option]')[1].id);
    press('Enter', true);
    expect(input.value).toBe('字体');
    press('Escape');
    await nextTick();
    expect(input.value).toBe('');
    expect(activeTab.value).toBe('general');
    await search('夜间模式');
    press('Enter');
    await vi.waitFor(() => expect(targets).toEqual(['label.themeMode']));
    await search(messages['label.showLineNumbers']);
    press('Enter');
    await search(messages['label.editorFont']);
    const options = Array.from(root.querySelectorAll<HTMLElement>('[role=option]'));
    options.find(option => option.querySelector('small')?.textContent === messages['pref.pane.editor'])!.click();
    await vi.waitFor(() => expect(targets).toEqual(['label.themeMode', 'label.editorFont']));
    expect(activeTab.value).toBe('editor');
  } finally {
    app.unmount();
    root.remove();
  }
});
