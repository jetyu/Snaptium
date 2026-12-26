<template>
  <section class="settings-panel">
    <aside class="settings-panel__sidebar">
      <header class="settings-panel__sidebar-header">
        <h2>{{ t('pref.pane.title') }}</h2>
        <div class="settings-search">
          <IconSearch :size="16" aria-hidden="true" />
          <input ref="input" v-model="query" role="combobox" autocomplete="off" aria-autocomplete="list"
            :placeholder="t('pref.search.placeholder')" :aria-label="t('pref.search.placeholder')"
            :aria-expanded="!!query.trim()" :aria-controls="listId"
            :aria-activedescendant="results[selected] ? listId + selected : undefined"
            @keydown="onSearchKey" />
          <button v-if="query" type="button" :aria-label="t('pref.search.clear')" @click="clearQuery">
            <IconX :size="15" aria-hidden="true" />
          </button>
        </div>
      </header>

      <div v-show="query.trim()" class="settings-panel__nav">
        <ul :id="listId" role="listbox" :aria-label="t('pref.search.placeholder')">
          <li v-for="(result, index) in results" :id="listId + index" :key="result.key"
            role="option" :aria-selected="selected === index" class="settings-panel__tab search-result"
            :class="{ 'is-active': selected === index }" @click="choose(result)">
            <span>{{ result.title }}</span>
            <small>{{ result.category }}</small>
            <small v-if="result.requirement">{{ t(result.requirement) }}</small>
          </li>
        </ul>
        <p v-if="!results.length" role="status">{{ t('pref.search.empty') }}</p>
      </div>
      <nav v-show="!query.trim()" class="settings-panel__nav" :aria-label="t('pref.pane.title')">
        <ul>
          <template v-for="tab in tabs" :key="tab.id">
            <li v-if="tab.type === 'group'" class="settings-panel__group-header">
              {{ t(tab.labelKey) }}
            </li>
            <li v-else>
              <button type="button" class="settings-panel__tab" :class="{ 'is-active': activeTab === tab.id }"
                @click="setActiveTab(tab.id)">
                <span class="settings-panel__tab-icon" aria-hidden="true">
                  <component :is="tab.icon" :size="17" />
                </span>
                <span class="settings-panel__tab-label">
                  <span v-if="tab.label">{{ tab.label }}</span>
                  <span v-else>{{ t(tab.labelKey ?? '') }}</span>
                </span>
              </button>
            </li>
          </template>
        </ul>
      </nav>
    </aside>

    <main class="settings-panel__content">
      <div ref="content" class="settings-panel__content-inner">
        <Transition name="settings-panel-slide" mode="out-in" @after-enter="locate">
          <component :is="currentComponent" :key="activeTab" ref="page" />
        </Transition>
      </div>
    </main>
  </section>
</template>

<script setup lang="ts">
import { computed, type Component, nextTick, ref, useId, watch, watchEffect } from 'vue';
import { searchSettings, type SettingResult } from '../config/settings-search';
import { useI18n } from 'vue-i18n';
import {
  IconAdjustments,
  IconSearch,
  IconX,
  IconBrowser,
  IconEdit,
  IconShield,
  IconUserKey,
  IconRefresh,
  IconAdjustmentsSpark,
  IconImageGeneration,
  IconSubtitlesAi,
  IconDatabaseExport ,
  IconKeyboard,
  IconFileAnalytics,
  IconRefreshDot,
} from '@tabler/icons-vue';
import { useUpdaterStore } from '@renderer/features/updater';
import { useSettingsPanel } from '../composables/useSettingsPanel';
import GeneralSettings from './tabs/GeneralSettings.vue';
import SoftwareUpdateSettings from './tabs/SoftwareUpdateSettings.vue';
import PreviewSettings from './tabs/PreviewSettings.vue';
import EditorSettings from './tabs/EditorSettings.vue';
import AISourceSettings from './tabs/AISourceSettings.vue';
import AIAssistantSettings from './tabs/AIAssistantSettings.vue';
import KnowledgeCopilotSettings from './tabs/KnowledgeCopilotSettings.vue';
import LogSettings from './tabs/LogSettings.vue';
import ShortcutSettings from './tabs/ShortcutSettings.vue';
import NoteStorageSettings from './tabs/NoteStorageSettings.vue';
import SyncSettings from './tabs/SyncSettings.vue';
import SecuritySettings from './tabs/SecuritySettings.vue';
import AccessControlSettings from './tabs/AccessControlSettings.vue';

const { t } = useI18n();
const updaterStore = useUpdaterStore();
const { activeTab, setActiveTab } = useSettingsPanel();

type TabItem =
  | { id: string; type: 'group'; labelKey: string }
  | { id: string; type?: never; labelKey?: string; label?: string; icon: Component; component: unknown };

const baseTabs: TabItem[] = [
  { id: 'group-basic', type: 'group', labelKey: 'pref.pane.group.basic' },
  { id: 'general', labelKey: 'pref.pane.general', icon: IconAdjustments, component: GeneralSettings },
  { id: 'preview', labelKey: 'pref.pane.preview', icon: IconBrowser, component: PreviewSettings },
  { id: 'editor', labelKey: 'pref.pane.editor', icon: IconEdit, component: EditorSettings },
  { id: 'noteStorage', labelKey: 'pref.pane.noteStorage', icon: IconDatabaseExport , component: NoteStorageSettings },
  { id: 'group-security-sync', type: 'group', labelKey: 'pref.pane.group.securitySync' },
  { id: 'security', labelKey: 'pref.pane.security', icon: IconShield, component: SecuritySettings },
  { id: 'access-control', labelKey: 'pref.pane.accessControl', icon: IconUserKey, component: AccessControlSettings },
  { id: 'sync', labelKey: 'pref.pane.sync', icon: IconRefresh, component: SyncSettings },
  { id: 'group-ai', type: 'group', labelKey: 'pref.pane.group.ai' },
  { id: 'ai-sources', labelKey: 'pref.pane.aiSources', icon: IconAdjustmentsSpark, component: AISourceSettings },
  { id: 'ai-assistant', labelKey: 'pref.pane.aiAssistant', icon: IconImageGeneration, component: AIAssistantSettings },
  { id: 'knowledge-copilot', labelKey: 'pref.pane.knowledgeCopilot', icon: IconSubtitlesAi, component: KnowledgeCopilotSettings },
  { id: 'group-advanced', type: 'group', labelKey: 'pref.pane.group.advanced' },
  { id: 'shortcuts', labelKey: 'pref.pane.shortcuts', icon: IconKeyboard, component: ShortcutSettings },
  { id: 'privacyLog', labelKey: 'pref.pane.privacyLog', icon: IconFileAnalytics, component: LogSettings },
  { id: 'software-update', labelKey: 'label.softwareAutoUpdate', icon: IconRefreshDot, component: SoftwareUpdateSettings }
];

const tabs = computed(() => baseTabs.filter((tab) =>
  tab.id !== 'software-update' || !updaterStore.isStoreDistribution
));

watchEffect(() => {
  if (updaterStore.isStoreDistribution && activeTab.value === 'software-update') {
    setActiveTab('general');
  }
});

const currentComponent = computed(() => {
  const tab = tabs.value.find((item) => item.id === activeTab.value);
  return tab && tab.type !== 'group' ? tab.component : null;
});

const query = ref('');
const selected = ref(0);
const listId = useId();
const input = ref<HTMLInputElement>();
const content = ref<HTMLElement>();
const page = ref<{ openSearchTarget?: (nested: boolean) => void | Promise<void> }>();
const results = computed(() => searchSettings(query.value, tabs.value.flatMap(tab =>
  tab.type === 'group' ? [] : [{ id: tab.id, title: tab.label ?? t(tab.labelKey ?? '') }]
), key => t(key)));

watch(results, () => {
  selected.value = 0;
  if (results.value.length) void nextTick(scrollSelection);
});

function scrollSelection(): void {
  document.getElementById(listId + selected.value)?.scrollIntoView({ block: 'nearest' });
}

function clearQuery(): void {
  query.value = '';
  input.value?.focus();
}

function onSearchKey(event: KeyboardEvent): void {
  if (event.isComposing || !query.value) return;
  const { key } = event;
  if (!['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(key)) return;
  event.preventDefault();
  event.stopPropagation();
  if (key === 'Escape') return clearQuery();
  const current = results.value[selected.value];
  if (!current) return;
  if (key === 'Enter') return choose(current);
  const count = results.value.length;
  selected.value = (selected.value + (key === 'ArrowDown' ? 1 : -1) + count) % count;
  scrollSelection();
}

let pending: SettingResult | undefined;
let highlight: Animation | undefined;
watch(activeTab, tab => {
  if (pending?.tab !== tab) pending = undefined;
});

function choose(result: SettingResult): void {
  clearQuery();
  highlight?.cancel();
  pending = result;
  if (activeTab.value === result.tab) void locate();
  else setActiveTab(result.tab);
}

async function locate(): Promise<void> {
  const target = pending;
  if (!target || !page.value || target.tab !== activeTab.value) return;
  await page.value.openSearchTarget?.(!!target.nested);
  await nextTick();
  if (pending !== target || target.tab !== activeTab.value) return;
  pending = undefined;
  const find = (key: string) => content.value?.querySelector<HTMLElement>(`[data-setting="${key}"]`);
  const label = find(target.key) ?? (target.fallback && find(target.fallback));
  if (!label) return;
  const row = label.closest('.setting-card') ?? label;
  row.scrollIntoView({ block: 'center' });
  highlight = row.animate([
    { backgroundColor: 'color-mix(in srgb, var(--accent) 22%, var(--surface-raised))', offset: 0 },
    { backgroundColor: 'color-mix(in srgb, var(--accent) 22%, var(--surface-raised))', offset: 0.55 },
  ], 1500);
}
</script>

<style scoped>
.settings-panel {
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  overflow: hidden;
  color: var(--text-primary);
  background: var(--surface-raised);
}

.settings-panel__sidebar {
  --settings-tab-bg-hover: color-mix(in srgb, var(--surface-soft) 76%, var(--surface-subtle));
  --settings-tab-border-hover: color-mix(in srgb, var(--border-color) 64%, transparent);
  --settings-tab-bg-active: color-mix(in srgb, var(--accent) 10%, var(--surface-raised));
  --settings-tab-bg-active-hover: color-mix(in srgb, var(--accent) 12%, var(--surface-soft));
  --settings-tab-border-active: color-mix(in srgb, var(--accent) 18%, var(--border-color));

  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface-subtle);
  border-right: 1px solid var(--border-color);
}

.settings-panel__sidebar-header {
  padding: 16px 18px 14px;
  border-bottom: 1px solid var(--border-color);
}

.settings-panel__sidebar-header h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 1rem;
  font-weight: 700;
}

.settings-search {
  margin-top: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-secondary);
}

.settings-search:focus-within {
  border-color: var(--accent);
}

.settings-search input,
.settings-search button {
  border: none;
  padding: 0;
  background: transparent;
  color: inherit;
}

.settings-search input {
  flex: 1;
  min-width: 0;
  outline: none;
  font: inherit;
  font-size: 0.86rem;
  color: var(--text-primary);
}

.settings-search button {
  display: flex;
  cursor: pointer;
}

.settings-panel__tab.search-result {
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  overflow-wrap: anywhere;
}

.search-result small,
.settings-panel__nav p {
  color: var(--text-secondary);
  font-size: 0.78rem;
}

.settings-panel__nav {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
}

.settings-panel__nav ul {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.settings-panel__group-header {
  min-height: 28px;
  margin-top: 10px;
  padding: 8px 16px 4px;
  color: var(--text-secondary);
  font-size: 0.75rem;
  font-weight: 600;
  line-height: 1.2;
  cursor: default;
  user-select: none;
}

.settings-panel__group-header:first-child {
  margin-top: 0;
}

.settings-panel__tab {
  width: 100%;
  min-height: 36px;
  padding: 7px 10px 7px 16px;
  display: flex;
  align-items: center;
  gap: 9px;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
  font: inherit;
  font-size: 0.86rem;
  text-align: left;
  transition: background-color 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
}

.settings-panel__tab-icon {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: inherit;
  flex-shrink: 0;
}

.settings-panel__tab-label {
  min-width: 0;
  flex: 1;
  display: inline-flex;
  align-items: center;
}

.settings-panel__tab:hover {
  background-color: var(--settings-tab-bg-hover);
  border-color: var(--settings-tab-border-hover);
  color: var(--text-primary);
  box-shadow: var(--shadow-soft);
}

.settings-panel__tab.is-active {
  background: var(--settings-tab-bg-active);
  border-color: var(--settings-tab-border-active);
  color: var(--accent-hover);
  font-weight: 650;
  box-shadow: var(--shadow-soft);
}

.settings-panel__tab.is-active:hover {
  background-color: var(--settings-tab-bg-active-hover);
}

.settings-panel__content {
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--surface-raised);
}

.settings-panel__content-inner {
  width: 100%;
  height: 100%;
  min-height: 0;
  overflow-y: auto;
  padding: 24px 28px;
}

.settings-panel-slide-enter-active,
.settings-panel-slide-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.settings-panel-slide-enter-from {
  opacity: 0;
  transform: translateY(8px);
}

.settings-panel-slide-leave-to {
  opacity: 0;
  transform: translateY(-8px);
}

@media (max-width: 900px) {
  .settings-panel {
    grid-template-columns: 200px minmax(0, 1fr);
  }

  .settings-panel__content-inner {
    padding: 22px;
  }
}
</style>

