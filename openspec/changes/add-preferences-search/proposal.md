## Why

首选项按页面组织。用户知道功能名称时，仍需猜测所属分类并逐页查找。

## What Changes

- 在侧栏标题下增加搜索框。输入时在左侧列出匹配的设置和所属页面，右侧保持原状。
- 选择结果后恢复导航，打开对应页面并短暂高亮目标。搜索本身不修改配置。

## Capabilities

### New Capabilities

- `preferences-search` 支持跨页搜索并定位可用的功能设置。

### Modified Capabilities

无。

## Impact

涉及 Renderer 的 SettingsPanel、设置页定位标记、简体中文语言包和相关测试。无新增依赖、IPC 或持久化字段。
