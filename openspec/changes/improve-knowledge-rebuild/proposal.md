## Why
重建先清库会使检索不可用，失败后重复消耗向量配额。
## What Changes
暂存并校验全量结果，重用已完成笔记，修复增量失败计数和引用位置。
## Capabilities
### New Capabilities
- knowledge-rebuild-recovery
### Modified Capabilities
无
## Impact
知识助手存储、现有 IPC、渲染层编排和测试。
