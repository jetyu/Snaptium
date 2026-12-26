## Context
问答和索引共享 LanceDB。
## Goals / Non-Goals
保证单篇更新一致性。全量重建切表留待后续。
## Decisions
使用按工作区绑定的存储及 LanceDB mergeInsert。签名包含来源标识和服务地址摘要，不保存密钥。清理失败时中止元数据提交。
## Risks / Trade-offs
旧签名首次失效会增加向量请求。
