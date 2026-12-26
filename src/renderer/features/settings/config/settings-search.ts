interface SearchEntry {
  key: string;
  alias?: string;
  nested?: boolean;
  fallback?: string;
  requirement?: string;
}

export interface SettingResult extends SearchEntry {
  tab: string;
  category: string;
  title: string;
}

export const settingsIndex: Record<string, SearchEntry[]> = {
  'general': [
    { key: 'label.autoStartUp', alias: 'pref.search.autoStartUp' },
    { key: 'label.language' },
    { key: 'label.startupDefaultView' },
    { key: 'label.themeMode', alias: 'pref.search.themeMode' },
    { key: 'label.themeAccent' },
    { key: 'label.appUIFont' },
    { key: 'label.windowCloseAction' },
  ],
  'preview': [
    { key: 'label.previewFontSize', alias: 'pref.search.previewFontSize' },
    { key: 'label.previewFont' },
    { key: 'label.previewAllowHtml' },
    { key: 'label.previewAllowInlineSvg' },
    { key: 'label.previewRemoteImages' },
    { key: 'label.previewTrustedSources', nested: true, fallback: 'label.previewRemoteImages', requirement: 'pref.search.requiresTrusted' },
  ],
  'editor': [
    { key: 'label.editorFontSize', alias: 'pref.search.editorFontSize' },
    { key: 'label.editorFont' },
    { key: 'label.showLineNumbers' },
    { key: 'label.wordWrap' },
    { key: 'label.codeFolding' },
    { key: 'text.highlightActiveLine' },
    { key: 'label.bracketMatching' },
    { key: 'label.autoCloseBrackets' },
    { key: 'label.autoIndent' },
    { key: 'label.showStatusBar' },
  ],
  'noteStorage': [
    { key: 'label.noteStorageLocation' },
    { key: 'label.scheduledBackup' },
    { key: 'label.maxHistoryVersions' },
    { key: 'label.snapshotInterval' },
    { key: 'label.trashAutoClear' },
    { key: 'label.importExportSettings' },
    { key: 'dataTransfer.sppx.sectionTitle' },
    { key: 'dataTransfer.markdown.sectionTitle' },
    { key: 'scheduledBackup.location', alias: 'pref.search.location', nested: true },
    { key: 'scheduledBackup.frequency', nested: true },
    { key: 'scheduledBackup.retention', alias: 'pref.search.retention', nested: true },
  ],
  'security': [
    { key: 'e2ee.securityTitle', alias: 'pref.search.securityTitle' },
    { key: 'e2ee.changePassword', fallback: 'e2ee.securityTitle', requirement: 'pref.search.requiresPassword' },
    { key: 'e2ee.recoveryKey.title', fallback: 'e2ee.securityTitle', requirement: 'pref.search.requiresPassword' },
  ],
  'access-control': [
    { key: 'e2ee.accessControl.title' },
    { key: 'e2ee.accessControl.lockOnStartup' },
    { key: 'e2ee.accessControl.autoLockTimeout' },
  ],
  'sync': [
    { key: 'label.syncRemoteData' },
    { key: 'label.syncAutoOnSave' },
    { key: 'label.syncInterval' },
    { key: 'label.syncTarget', alias: 'pref.search.syncTarget' },
  ],
  'ai-sources': [
    { key: 'pref.pane.aiSources', alias: 'pref.search.aiSources' },
  ],
  'ai-assistant': [
    { key: 'label.aiAssistant', alias: 'pref.search.aiAssistant' },
    { key: 'label.selectAIAssistantSourceName' },
    { key: 'label.aiWritingStyle' },
    { key: 'label.aiWritingScenario' },
    { key: 'label.aiAutoContinue', alias: 'pref.search.aiAutoContinue' },
    { key: 'label.aiWritingMode' },
    { key: 'label.aiQuickTranslation' },
  ],
  'knowledge-copilot': [
    { key: 'label.knowledgeCopilot' },
    { key: 'label.knowledgeCopilotEmbeddingModel' },
    { key: 'label.knowledgeCopilotRerankerSource' },
    { key: 'label.knowledgeCopilotTopK' },
    { key: 'label.knowledgeCopilotSimilarityThreshold' },
    { key: 'label.knowledgeCopilotAutoIndex', nested: true },
    { key: 'label.knowledgeCopilotIndexOnSave', nested: true },
    { key: 'label.knowledgeCopilotRebuildConcurrency', nested: true },
    { key: 'label.knowledgeCopilotChunkSize', nested: true },
    { key: 'label.knowledgeCopilotChunkOverlap', nested: true },
  ],
  'shortcuts': [
    { key: 'pref.pane.shortcuts', alias: 'pref.search.shortcuts' },
  ],
  'privacyLog': [
    { key: 'label.localLogs' },
    { key: 'label.logLevel' },
    { key: 'label.logAutoClear' },
    { key: 'label.logFilePath' },
    { key: 'label.diagnosticLog' },
  ],
  'software-update': [
    { key: 'label.softwareAutoUpdate' },
    { key: 'label.updateCheckInterval' },
    { key: 'label.updateChannel' },
  ],
};

export function searchSettings(
  query: string,
  pages: { id: string; title: string }[],
  translate: (key: string) => string,
): SettingResult[] {
  const term = query.trim().toLowerCase();
  if (!term) return [];

  const matches: (SettingResult & { rank: number })[] = [];
  for (const page of pages) {
    for (const entry of settingsIndex[page.id] ?? []) {
      const title = translate(entry.key);
      const name = title.toLowerCase();
      let rank: number;
      if (name === term) rank = 0;
      else if (name.includes(term) || (name && page.title.toLowerCase() + name === term)) rank = 1;
      else if (entry.alias && translate(entry.alias).toLowerCase().includes(term)) rank = 2;
      else if (page.title.toLowerCase().includes(term)) rank = 3;
      else continue;
      matches.push({ ...entry, tab: page.id, category: page.title, title, rank });
    }
  }
  return matches.sort((a, b) => a.rank - b.rank);
}
