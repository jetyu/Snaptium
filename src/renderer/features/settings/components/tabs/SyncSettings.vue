<template>
  <div class="settings-subview">
    <h3 class="panel-title">{{ pageTitle }}</h3>
    <div class="settings-subview-content scrollable">
      <component :is="currentViewComponent" :key="activeView" @edit-provider="handleEditProvider" @back="handleBack">
        <template #actions>
          <div class="settings-form-actions">
            <button type="button" class="action-button secondary" @click="handleTestConnection"
              :disabled="syncStore.isTestingConnection">
              <span v-if="syncStore.isTestingConnection" class="spinner small"></span>
              {{ syncStore.isTestingConnection ? t('button.testing') : t('button.testConnection') }}
            </button>
            <button type="button" class="action-button secondary" @click="handleBack">
              {{ t('button.cancel') }}
            </button>
            <button type="button" class="action-button primary" @click="handleBack">
              {{ t('button.confirm') }}
            </button>
          </div>
        </template>
      </component>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useSettingsStore } from '../../store/settings.store';
import { useSyncStore } from '@renderer/features/sync';
import { systemDialog } from '../../services/system-dialog.service';
import SyncDashboard from './sync/SyncDashboard.vue';
import WebDavConfig from './sync/WebDavConfig.vue';
import OssConfig from './sync/OssConfig.vue';

const { t } = useI18n();
const settingsStore = useSettingsStore();
const syncStore = useSyncStore();

const activeView = ref<'dashboard' | 'webdav' | 'oss-s3'>('dashboard');

defineExpose({
  openSearchTarget: () => handleBack(),
});

const pageTitle = computed(() => {
  switch (activeView.value) {
    case 'webdav': return t('option.sync.webdav') + ' ' + t('common.setting');
    case 'oss-s3': return t('option.sync.oss') + ' ' + t('common.setting');
    default: return t('pref.pane.sync');
  }
});

const currentViewComponent = computed(() => {
  switch (activeView.value) {
    case 'webdav': return WebDavConfig;
    case 'oss-s3': return OssConfig;
    default: return SyncDashboard;
  }
});

const handleEditProvider = (provider: 'webdav' | 'oss-s3') => {
  activeView.value = provider;
};

const handleBack = () => {
  activeView.value = 'dashboard';
};

const handleTestConnection = async () => {
  try {
    const result = await syncStore.testConnection(settingsStore.config.sync);
    if (result.success) {
      await systemDialog.info({
        title: t('pref.pane.sync'),
        message: t('option.sync.testSuccess'),
      });
      return;
    }
    await systemDialog.error({
      title: t('pref.pane.sync'),
      message: result.message || t('option.sync.testFailed'),
    });
  } catch {
    await systemDialog.error({
      title: t('pref.pane.sync'),
      message: t('option.sync.testFailed'),
    });
  }
};
</script>

