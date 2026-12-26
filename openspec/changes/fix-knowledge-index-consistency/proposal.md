## Why
索引更新失败会丢失旧分块，配置变化可能复用错误的客户端。
## What Changes
单篇原子替换，隔离工作区，刷新配置并检查清理结果。
## Capabilities
### New Capabilities
- knowledge-index-consistency
### Modified Capabilities
无
## Impact
主进程向量存储、问答和渲染层增量索引。
